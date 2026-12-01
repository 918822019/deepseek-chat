import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { StudyCommand } from '../../services/chat/study.js'
import {
  banks,
  cachedQuestions,
  cacheQuestions,
  dataLicense,
  downloadQuestions,
  letters,
  optionText,
  type Bank,
  type ExamQuestion,
} from '../../services/civilService/questions.js'
import { addNotes } from '../../services/notebook/notes.js'
import { Button } from '../base/Button.js'
import styles from './ExamResources.module.css'

type PracticeProps = { canSend: boolean; onSend: (command: StudyCommand) => boolean }

export function ExamPractice(props: PracticeProps) {
  const t = useTranslate()
  const [bank, setBank] = useState<Bank>('ceval')
  return (
    <>
      <label className={styles.field}>
        {t('examBank')}
        <select
          aria-label={t('examBank')}
          value={bank}
          onChange={(event) => setBank(event.target.value as Bank)}
        >
          {Object.entries(banks).map(([key, source]) => (
            <option key={key} value={key}>
              {t(source.label)}
            </option>
          ))}
        </select>
      </label>
      <PracticeBank key={bank} bank={bank} {...props} />
    </>
  )
}

function PracticeBank({ bank, canSend, onSend }: PracticeProps & { bank: Bank }) {
  const t = useTranslate()
  const [rows, setRows] = useState<ExamQuestion[]>([])
  const [index, setIndex] = useState(0)
  const [choice, setChoice] = useState<number>()
  const [load, setLoad] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed' | 'memory'>('loading')
  const [note, setNote] = useState<'saving' | 'saved' | 'failed' | null>(null)
  const source = banks[bank]
  const current = rows[index]

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const deadline = setTimeout(() => controller.abort(), 60000)
    async function read() {
      const data = load
        ? await downloadQuestions(bank, controller.signal)
        : await cachedQuestions(bank)
      if (!active) {
        return
      }
      const persisted = !load || !data || (await cacheQuestions(bank, data))
      if (active) {
        setRows(data ?? [])
        try {
          const last = localStorage.getItem('study:exam:cursor:' + bank)
          setIndex(Math.max(0, data?.findIndex((row) => row.id === last) ?? 0))
        } catch {
          /* Device storage can be unavailable in private mode. */
        }
        setStatus(persisted ? 'ready' : 'memory')
      }
    }
    void read()
      .catch(() => {
        if (active) {
          setStatus('failed')
        }
      })
      .finally(() => clearTimeout(deadline))
    return () => {
      active = false
      clearTimeout(deadline)
      controller.abort()
    }
  }, [bank, load])

  const fullQuestion =
    current &&
    [
      source.name + ' · ' + current.id,
      source.source,
      current.stem,
      ...letters.map((letter, i) => letter + '. ' + optionText(current, i)),
    ].join('\n')
  return (
    <>
      <p className={styles.source}>
        <a href={source.source} target="_blank" rel="noreferrer">
          {source.author}
        </a>
        {' · '}
        <a href={dataLicense} target="_blank" rel="noreferrer">
          {t('examLicense')}
        </a>
      </p>
      {status === 'loading' && <p role="status">{t('examLoading')}</p>}
      {status === 'failed' && <p role="alert">{t('examBankFailed')}</p>}
      {status === 'memory' && <p role="status">{t('examBankMemory')}</p>}
      {!current && status !== 'loading' && (
        <>
          <p>{t('examDownloadHint')}</p>
          <Button
            size="m"
            onClick={() => {
              setStatus('loading')
              setLoad(load + 1)
            }}
          >
            {t('examDownload')}
          </Button>
        </>
      )}
      {current && (
        <>
          <p className={styles.source}>
            {t('examPosition', { current: index + 1, count: rows.length })} · {current.id}
          </p>
          <p className={styles.stem}>{current.stem}</p>
          <div className={styles.options} role="group" aria-label={t('examOptions')}>
            {letters.map((letter, i) => (
              <button
                key={letter}
                type="button"
                disabled={choice !== undefined}
                aria-pressed={choice === i}
                data-mark={
                  choice === undefined
                    ? undefined
                    : i === current.answer
                      ? 'correct'
                      : i === choice
                        ? 'wrong'
                        : undefined
                }
                onClick={() => setChoice(i)}
              >
                <b>{letter}</b>
                <span>{optionText(current, i)}</span>
              </button>
            ))}
          </div>
          {choice !== undefined && (
            <div className={styles.feedback} role="status">
              <strong>
                {t(choice === current.answer ? 'examCorrect' : 'examIncorrect', {
                  answer: letters[current.answer],
                })}
              </strong>
              {current.explanation && <p className={styles.stem}>{current.explanation}</p>}
            </div>
          )}
          <div className={styles.actions}>
            {choice !== undefined && (
              <Button
                size="m"
                variant="outlined"
                disabled={!canSend}
                onClick={() =>
                  onSend({
                    track: 'civil-service',
                    action: 'explain',
                    text: [
                      fullQuestion,
                      t('examExplainPrompt', {
                        choice: letters[choice],
                        answer: letters[current.answer],
                      }),
                      current.explanation,
                    ]
                      .filter(Boolean)
                      .join('\n\n'),
                  })
                }
              >
                {t('examExplain')}
              </Button>
            )}
            {choice !== undefined && choice !== current.answer && (
              <Button
                size="m"
                variant="outlined"
                disabled={note === 'saving' || note === 'saved'}
                onClick={async () => {
                  setNote('saving')
                  try {
                    await addNotes([
                      {
                        id: 'civil-bank/' + bank + '/' + current.id,
                        track: 'civil-service',
                        kind: 'mistake',
                        title: current.stem.slice(0, 46),
                        cue: fullQuestion,
                        body: [
                          t('examAnswerRecord', {
                            choice: letters[choice],
                            answer: letters[current.answer],
                          }),
                          current.explanation,
                        ]
                          .filter(Boolean)
                          .join('\n'),
                      },
                    ])
                    setNote('saved')
                  } catch {
                    setNote('failed')
                  }
                }}
              >
                {t(note === 'saved' ? 'notesSaved' : 'examSaveMistake')}
              </Button>
            )}
            <Button
              size="m"
              disabled={rows.length < 2 || note === 'saving'}
              onClick={() => {
                const next = (index + 1) % rows.length
                try {
                  localStorage.setItem('study:exam:cursor:' + bank, rows[next].id)
                } catch {
                  /* Practice can continue. */
                }
                setIndex(next)
                setChoice(undefined)
                setNote(null)
              }}
            >
              {t(index + 1 === rows.length ? 'examRestart' : 'examNext')}
            </Button>
          </div>
          {note === 'failed' && <p role="alert">{t('notesWriteFailed')}</p>}
        </>
      )}
    </>
  )
}
