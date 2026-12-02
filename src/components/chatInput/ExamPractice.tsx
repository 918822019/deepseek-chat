import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useTranslate, type TranslationMessage } from '../../i18n/index.js'
import type { StudyCommand } from '../../services/chat/study.js'
import {
  correctAnswers,
  compareAnswer,
  answerLetters,
  serializeBank,
} from '../../services/civilService/bankFiles.js'
import {
  useDownloads,
  startBankDownload,
  cancelBankDownload,
  importedBanks,
  removeImportedBank,
  removeDownloadedBank,
  selectionKey,
  watchBankLibrary,
} from '../../services/civilService/bankLibrary.js'
import { BankFileError } from '../../services/civilService/bankTransfer.js'
import {
  banks,
  cachedQuestions,
  dataLicense,
  letters,
  optionText,
  isBankUpgradeBlocked,
  watchBankUpgrade,
  type Bank,
  type BankCredit,
  type ExamQuestion,
  type ImportedBank,
} from '../../services/civilService/questions.js'
import { saveBankFile } from '../../services/civilService/saveBankFile.js'
import { addNotes } from '../../services/notebook/notes.js'
import {
  bankAttempts,
  matchesKey,
  newAttempt,
  questionStamp,
  reviewGroups,
  saveAttempt,
  type ExamAttempt,
  type PracticeBank,
} from '../../services/civilService/practiceHistory.js'
import { Button } from '../base/Button.js'
import { ExamBankImport, TransferProgress } from './ExamBankImport.js'
import { ExamCoach } from './ExamCoach.js'
import styles from './ExamResources.module.css'

type PracticeProps = { canSend: boolean; onSend: (command: StudyCommand) => boolean }
type Source = {
  id: string
  name: string
  credit: BankCredit
  builtin?: Bank
  imported?: ImportedBank
}
function stored(key: string) {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* The current session still works. */
  }
}

export function ExamPractice(props: PracticeProps) {
  const t = useTranslate()
  const [selected, setSelected] = useState(() => stored(selectionKey) || 'ceval')
  const [catalog, setCatalog] = useState<ImportedBank[]>()
  const [catalogFailed, setCatalogFailed] = useState(false)
  const [opened, setOpened] = useState(false)
  const blocked = useSyncExternalStore(watchBankUpgrade, isBankUpgradeBlocked)
  const [message, setMessage] = useState<TranslationMessage>()
  useEffect(() => {
    let serial = 0
    const reload = () => {
      const request = ++serial
      void importedBanks().then(
        (list) => {
          if (request === serial) {
            setCatalog(list)
            setCatalogFailed(false)
          }
        },
        () => {
          if (request === serial) {
            setCatalog((current) => current ?? [])
            setCatalogFailed(true)
          }
        }
      )
    }
    reload()
    const stop = watchBankLibrary(reload)
    return () => {
      serial++
      stop()
    }
  }, [])
  const select = (id: string) => {
    remember(selectionKey, id)
    setSelected(id)
    setMessage(undefined)
  }
  const imported = catalog?.find((bank) => bank.id === selected)
  const builtin: Bank = selected === 'logiqa' ? 'logiqa' : 'ceval'
  const source: Source = imported
    ? { ...imported, imported }
    : {
        id: builtin,
        builtin,
        name: banks[builtin].name,
        credit: {
          author: banks[builtin].author,
          source: banks[builtin].source,
          license: 'CC BY-NC-SA 4.0',
          licenseUrl: dataLicense,
        },
      }
  return (
    <>
      <div className={styles.bankToolbar}>
        <label className={styles.field}>
          {t('examBank')}
          <select
            aria-label={t('examBank')}
            value={source.id}
            onChange={(e) => select(e.target.value)}
          >
            <optgroup label={t('examBuiltins')}>
              {Object.entries(banks).map(([id, b]) => (
                <option key={id} value={id}>
                  {t(b.label)}
                </option>
              ))}
            </optgroup>
            {Boolean(catalog?.length) && (
              <optgroup label={t('examMyBanks')}>
                {catalog?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <Button
          size="m"
          variant="outlined"
          aria-expanded={opened}
          onClick={() => {
            setOpened(!opened)
            setMessage(undefined)
          }}
        >
          {t('examImport')}
        </Button>
      </div>
      {blocked && <p role="status">{t('examUpgradeBlocked')}</p>}
      {catalogFailed && <p role="alert">{t('examCatalogFailed')}</p>}
      {opened && (
        <ExamBankImport
          imports={catalog ?? []}
          onClose={() => setOpened(false)}
          onDone={(bank) => {
            setCatalog((current) => [
              ...(current ?? []).filter((item) => item.id !== bank.id),
              bank,
            ])
            select(bank.id)
            setOpened(false)
            setMessage({ key: 'examImportDone', params: { name: bank.name, count: bank.count } })
          }}
        />
      )}
      {message && <p role="status">{t(message.key, message.params)}</p>}
      {selected.startsWith('local:') && !catalog ? (
        <p role="status">{t('examLoading')}</p>
      ) : (
        <BankPractice
          key={source.id + '/' + (imported?.revision ?? '')}
          source={source}
          {...props}
          onRemove={() => {
            if (imported) {
              setCatalog((current) => current?.filter((b) => b.id !== imported.id))
              select('ceval')
            }
            setMessage({ key: 'examRemoved', params: { name: source.name } })
          }}
        />
      )}
    </>
  )
}

function BankPractice({
  source,
  onRemove,
  ...practice
}: PracticeProps & { source: Source; onRemove: () => void }) {
  const t = useTranslate()
  const { id, builtin, credit, imported } = source
  const [cached, setCached] = useState<ExamQuestion[]>()
  const [reading, setReading] = useState(true)
  const [issue, setIssue] = useState<TranslationMessage>()
  const [confirm, setConfirm] = useState(false)
  const [working, setWorking] = useState(false)
  const job = useDownloads((s) => (builtin ? s[builtin] : undefined))
  useEffect(() => {
    let request = 0
    const load = () => {
      const serial = ++request
      void cachedQuestions(id)
        .then(
          (rows) => {
            if (serial === request) {
              setCached(rows)
            }
          },
          () => {
            if (serial === request) {
              setIssue({ key: 'examLocalReadError' })
            }
          }
        )
        .finally(() => {
          if (serial === request) {
            setReading(false)
          }
        })
    }
    load()
    const stop = watchBankLibrary(load)
    return () => {
      request++
      stop()
    }
  }, [id])
  const rows = job?.rows ?? cached
  const busy = job?.state === 'loading' || job?.state === 'saving'
  const start = () => {
    if (builtin) {
      setIssue(undefined)
      void startBankDownload(builtin)
    }
  }
  const remove = async () => {
    setWorking(true)
    try {
      if (imported) {
        await removeImportedBank(imported)
      } else if (builtin) {
        await removeDownloadedBank(builtin)
      }
      setCached(undefined)
      setConfirm(false)
      onRemove()
    } catch (error) {
      setIssue({ key: error instanceof BankFileError ? error.key : 'examFileStorage' })
    } finally {
      setWorking(false)
    }
  }
  return (
    <>
      <p className={styles.source}>
        {credit.source ? (
          <a href={credit.source} target="_blank" rel="noreferrer">
            {credit.author || t('examBankSource')}
          </a>
        ) : (
          credit.author || t('examImportedSource')
        )}
        {credit.license && (
          <>
            {' '}
            ·{' '}
            {credit.licenseUrl ? (
              <a href={credit.licenseUrl} target="_blank" rel="noreferrer">
                {builtin ? t('examLicense') : credit.license}
              </a>
            ) : (
              credit.license
            )}
          </>
        )}
      </p>
      {reading && !rows && <p role="status">{t('examLoading')}</p>}
      {builtin && !rows && !busy && !reading && (
        <>
          <p>{t('examDownloadHint')}</p>
          <Button size="m" onClick={start}>
            {t(job?.state === 'failed' ? 'examRetryDownload' : 'examDownload')}
          </Button>
        </>
      )}
      {busy && (
        <div className={styles.actions}>
          {job.state === 'saving' ? (
            <span role="status">{t('examSavingBank')}</span>
          ) : (
            <>
              <TransferProgress progress={job.progress} />
              <Button
                size="s"
                variant="outlined"
                onClick={() => builtin && cancelBankDownload(builtin)}
              >
                {t('examCancelDownload')}
              </Button>
            </>
          )}
        </div>
      )}
      {job?.state === 'failed' && (
        <p role="alert">{t(rows ? 'examUpdateFailed' : 'examBankFailed')}</p>
      )}
      {job?.state === 'cancelled' && <p role="status">{t('examDownloadCancelled')}</p>}
      {job?.state === 'memory' && <p role="status">{t('examBankMemory')}</p>}
      {issue && (
        <p role="alert" className={styles.issue}>
          {t(issue.key, issue.params)}
        </p>
      )}
      {rows && (
        <>
          <details className={styles.guide}>
            <summary>{t('examManageBank')}</summary>
            <div className={styles.actions}>
              {builtin && (
                <Button size="s" variant="outlined" disabled={busy || working} onClick={start}>
                  {t('examUpdateBank')}
                </Button>
              )}
              <Button
                size="s"
                variant="outlined"
                disabled={working}
                onClick={async () => {
                  setWorking(true)
                  try {
                    await saveBankFile(
                      source.name,
                      serializeBank(source.name, credit, rows),
                      'json'
                    )
                  } catch {
                    setIssue({ key: 'examExportError' })
                  } finally {
                    setWorking(false)
                  }
                }}
              >
                {t('examExportBank')}
              </Button>
              <Button
                size="s"
                variant="outlined"
                disabled={busy || working}
                onClick={() => setConfirm(true)}
              >
                {t('examRemoveBank')}
              </Button>
            </div>
            {confirm && (
              <div>
                <p>{t('examRemoveConfirm', { name: source.name })}</p>
                <div className={styles.actions}>
                  <Button
                    size="s"
                    variant="dangerOutlined"
                    disabled={working || busy}
                    onClick={() => void remove()}
                  >
                    {t('examConfirmRemove')}
                  </Button>
                  <Button
                    size="s"
                    variant="outlined"
                    disabled={working}
                    onClick={() => setConfirm(false)}
                  >
                    {t('cancel')}
                  </Button>
                </div>
              </div>
            )}
          </details>
          <Round source={source} rows={rows} {...practice} />
        </>
      )}
    </>
  )
}

function Round({
  source,
  rows,
  ...practice
}: PracticeProps & { source: Source; rows: ExamQuestion[] }) {
  const t = useTranslate()
  const cursor = 'study:exam:cursor:' + source.id
  const [id, setId] = useState(() => stored(cursor))
  const bank: PracticeBank = useMemo(
    () => ({
      id: source.id,
      name: source.name,
      source: source.credit.source,
      revision: source.imported?.revision,
    }),
    [source.id, source.name, source.credit.source, source.imported?.revision]
  )
  const [attempts, setAttempts] = useState(() => new Map<string, ExamAttempt>())
  const [historyIssue, setHistoryIssue] = useState(false)
  const [review, setReview] = useState(false)
  const [page, setPage] = useState(0)
  const [recall, setRecall] = useState<ExamAttempt>()
  const [auto, setAuto] = useState(() => stored('study:exam:auto-explain') === 'yes')
  const changeKey = 'study:exam:answered:' + bank.id
  useEffect(() => {
    let active = true
    const load = () =>
      void bankAttempts(bank.id)
        .then((records) => {
          if (!active) {
            return
          }
          setAttempts((previous) => {
            const merged = new Map(previous)
            for (const entry of records) {
              if ((merged.get(entry.id)?.time ?? -1) <= entry.time) {
                merged.set(entry.id, entry)
              }
            }
            return merged
          })
        })
        .catch(() => {
          if (active) {
            setHistoryIssue(true)
          }
        })
    const sync = (event: StorageEvent) => {
      if (event.key === changeKey) {
        load()
      }
    }
    load()
    window.addEventListener('storage', sync)
    return () => {
      active = false
      window.removeEventListener('storage', sync)
    }
  }, [bank.id, changeKey])
  const stats = useMemo(() => reviewGroups(rows, attempts), [rows, attempts])
  const groupIndex = Math.min(page, Math.max(0, stats.groups.length - 1))
  const group = stats.groups[groupIndex]
  function record(attempt: ExamAttempt) {
    setRecall(attempt)
    setAttempts((previous) => new Map(previous).set(attempt.id, attempt))
    void saveAttempt(bank, attempt)
      .then((saved) => {
        if (!saved) {
          setHistoryIssue(true)
          return
        }
        remember(changeKey, JSON.stringify([attempt.time, attempt.id, attempt.choice]))
      })
      .catch(() => setHistoryIssue(true))
  }
  function navigate(next: string, previous?: ExamAttempt) {
    setRecall(previous)
    remember(cursor, next)
    setId(next)
    setReview(false)
  }
  const index = Math.max(
    0,
    rows.findIndex((q) => q.id === id)
  )
  const current = rows[index]
  if (!current) {
    return null
  }
  return (
    <>
      <div className={styles.actions}>
        <Button
          size="s"
          variant="outlined"
          aria-expanded={review}
          onClick={() => {
            setPage(0)
            setReview(!review)
          }}
        >
          {t(review ? 'examCoachBack' : 'examCoachReview', { count: stats.wrong })}
        </Button>
        <label className={styles.autoCoach}>
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => {
              setAuto(e.target.checked)
              remember('study:exam:auto-explain', e.target.checked ? 'yes' : 'no')
            }}
          />{' '}
          {t('examCoachAuto')}
        </label>
      </div>
      {historyIssue && (
        <p role="status" className={styles.source}>
          {t('examCoachHistoryIssue')}
        </p>
      )}
      {review ? (
        <section aria-label={t('examCoachReviewTitle')} className={styles.bankBox}>
          <h3>{t('examCoachReviewTitle')}</h3>
          <p>{t('examCoachStats', { answered: stats.answered, wrong: stats.wrong })}</p>
          {group ? (
            <>
              <p className={styles.source}>
                {t('examCoachPage', {
                  page: groupIndex + 1,
                  pages: stats.groups.length,
                  count: group.length,
                })}
              </p>
              <ul className={styles.reviewList}>
                {group.map(({ number, question, attempt }) => (
                  <li key={question.id}>
                    <button type="button" onClick={() => navigate(question.id, attempt)}>
                      {t('examCoachNumber', { number })} · {question.stem}
                    </button>
                    <small>
                      {t('examAnswerRecord', {
                        choice: answerLetters(attempt.choice),
                        answer: answerLetters(correctAnswers(question)),
                      })}
                    </small>
                  </li>
                ))}
              </ul>
              {stats.groups.length > 1 && (
                <div className={styles.actions}>
                  <Button
                    size="s"
                    variant="outlined"
                    disabled={groupIndex === 0}
                    onClick={() => setPage(groupIndex - 1)}
                  >
                    {t('examCoachPrevGroup')}
                  </Button>
                  <Button
                    size="s"
                    variant="outlined"
                    disabled={groupIndex + 1 >= stats.groups.length}
                    onClick={() => setPage(groupIndex + 1)}
                  >
                    {t('examCoachNextGroup')}
                  </Button>
                </div>
              )}
              <ExamCoach bank={bank} items={group} mode="review" {...practice} />
            </>
          ) : (
            <p className={styles.source}>{t('examCoachNoMistakes')}</p>
          )}
        </section>
      ) : (
        <>
          <p className={styles.source}>
            {t('examPosition', { current: index + 1, count: rows.length })}
          </p>
          <QuestionCard
            key={JSON.stringify(current)}
            question={current}
            source={source}
            bank={bank}
            number={index + 1}
            previous={attempts.get(current.id)}
            recall={recall}
            onRecall={setRecall}
            auto={auto}
            record={record}
            {...practice}
            advance={
              rows.length > 1
                ? () => {
                    const next = rows[(index + 1) % rows.length].id
                    navigate(next)
                  }
                : undefined
            }
            last={index + 1 === rows.length}
          />
        </>
      )}
    </>
  )
}

function QuestionCard({
  question: q,
  source,
  bank,
  number,
  previous,
  recall,
  onRecall,
  auto,
  record,
  advance,
  last,
  canSend,
  onSend,
}: PracticeProps & {
  question: ExamQuestion
  source: Source
  bank: PracticeBank
  number: number
  previous?: ExamAttempt
  recall?: ExamAttempt
  onRecall: (attempt: ExamAttempt | undefined) => void
  auto: boolean
  record: (attempt: ExamAttempt) => void
  advance?: () => void
  last: boolean
}) {
  const t = useTranslate()
  const attempt = recall?.id === q.id && recall.stamp === questionStamp(q) ? recall : undefined
  const [pendingChoice, setChoice] = useState<number[]>([])
  const choice = attempt?.choice ?? pendingChoice
  const [autoStart, setAutoStart] = useState(false)
  const submitted = Boolean(attempt)
  const [note, setNote] = useState<'saving' | 'saved' | 'failed'>()
  const { key: answers, missed, extra } = compareAnswer(q, choice)
  const multi = answers.length > 1
  const right = !missed.length && !extra.length
  function submit(selected: number[]) {
    const answer = newAttempt(source.id, q, selected)
    setAutoStart(auto && !matchesKey(q, selected))
    record(answer)
  }
  const text = [
    source.name + ' · ' + q.id,
    source.credit.source,
    q.stem,
    ...q.options.map((_, i) => letters[i] + '. ' + optionText(q, i)),
  ]
    .filter(Boolean)
    .join('\n')
  const params = { choice: answerLetters(choice), answer: answerLetters(answers) }
  return (
    <>
      <p className={styles.stem}>{q.stem}</p>
      {multi && <p className={styles.source}>{t('examMultiHint')}</p>}
      <div className={styles.options} role="group" aria-label={t('examOptions')}>
        {q.options.map((_, i) => (
          <button
            key={i}
            type="button"
            disabled={submitted}
            aria-pressed={choice.includes(i)}
            data-mark={
              submitted
                ? answers.includes(i)
                  ? 'correct'
                  : choice.includes(i)
                    ? 'wrong'
                    : undefined
                : undefined
            }
            onClick={() => {
              if (multi) {
                setChoice((list) =>
                  list.includes(i)
                    ? list.filter((v) => v !== i)
                    : [...list, i].sort((a, b) => a - b)
                )
              } else {
                submit([i])
              }
            }}
          >
            <b>{letters[i]}</b>
            <span>{optionText(q, i)}</span>
          </button>
        ))}
      </div>
      {multi && !submitted && (
        <Button size="m" disabled={!choice.length} onClick={() => submit(choice)}>
          {t('examSubmitAnswers')}
        </Button>
      )}
      {submitted && (
        <div className={styles.feedback} role="status">
          <strong>{t(right ? 'examCorrect' : 'examIncorrect', params)}</strong>
          {multi && !right && (
            <p>
              {[
                missed.length ? t('examCoachMissed', { options: answerLetters(missed) }) : '',
                extra.length ? t('examCoachExtra', { options: answerLetters(extra) }) : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
          {q.explanation && (
            <>
              <h3>{t('examCoachSource')}</h3>
              <p className={styles.stem}>{q.explanation}</p>
            </>
          )}
        </div>
      )}
      {attempt && (
        <ExamCoach
          bank={bank}
          items={[{ question: q, number, attempt }]}
          mode="question"
          auto={autoStart}
          canSend={canSend}
          onSend={onSend}
        />
      )}
      <div className={styles.actions}>
        {!submitted && !choice.length && previous?.stamp === questionStamp(q) && (
          <Button
            size="s"
            variant="outlined"
            onClick={() => {
              onRecall(previous)
              setAutoStart(false)
            }}
          >
            {t('examCoachRecall')}
          </Button>
        )}
        {submitted && !right && (
          <Button
            size="m"
            variant="outlined"
            disabled={note === 'saving' || note === 'saved'}
            onClick={async () => {
              setNote('saving')
              try {
                await addNotes([
                  {
                    id: source.imported
                      ? JSON.stringify(['civil-bank', source.id, q.id])
                      : 'civil-bank/' + source.id + '/' + q.id,
                    track: 'civil-service',
                    kind: 'mistake',
                    title: q.stem.slice(0, 46),
                    cue: text,
                    body: [t('examAnswerRecord', params), q.explanation].filter(Boolean).join('\n'),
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
        {advance && (
          <Button size="m" disabled={note === 'saving'} onClick={advance}>
            {t(last ? 'examRestart' : 'examNext')}
          </Button>
        )}
        {submitted && (
          <Button
            size="m"
            variant={advance ? 'outlined' : 'primary'}
            disabled={note === 'saving'}
            onClick={() => {
              onRecall(undefined)
              setAutoStart(false)
              setChoice([])
              setNote(undefined)
            }}
          >
            {t(advance ? 'examCoachRetake' : 'examRestart')}
          </Button>
        )}
      </div>
      {note === 'failed' && <p role="alert">{t('notesWriteFailed')}</p>}
    </>
  )
}
