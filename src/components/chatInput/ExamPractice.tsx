import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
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
  readBankLibrary,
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
  isBank,
  optionText,
  isBankUpgradeBlocked,
  watchBankUpgrade,
  warmupId,
  type Bank,
  type BankCredit,
  type ExamQuestion,
  type ImportedBank,
} from '../../services/civilService/questions.js'
import { saveBankFile } from '../../services/civilService/saveBankFile.js'
import { warmupQuestions } from '../../services/civilService/warmup.js'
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
import { IconChevronRightOutline14 } from '../base/icons.js'
import { ExamBankChooser, ExamBankSources } from './ExamBankChooser.js'
import { ExamCoach } from './ExamCoach.js'
import styles from './ExamResources.module.css'

type PracticeProps = { canSend: boolean; onSend: (command: StudyCommand) => boolean }
type Source = {
  id: string
  name: string
  title: string
  credit: BankCredit
  builtin?: Bank
  imported?: ImportedBank
}
type Library = Awaited<ReturnType<typeof readBankLibrary>>
const emptyLibrary: Library = { ids: [], imports: [] }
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
  const [selected, setSelected] = useState(() => stored(selectionKey))
  const [library, setLibrary] = useState<Library>()
  const [failed, setFailed] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [fishKey, setFishKey] = useState('')
  const [auto, setAuto] = useState(() => stored('study:exam:auto-explain') === 'yes')
  const [message, setMessage] = useState<TranslationMessage>()
  const blocked = useSyncExternalStore(watchBankUpgrade, isBankUpgradeBlocked)
  useEffect(() => {
    let serial = 0
    const reload = () => {
      const request = ++serial
      void readBankLibrary().then(
        (list) => {
          if (request !== serial) {
            return
          }
          setLibrary(list)
          setFailed(false)
          setSelected((current) => {
            if (!current) {
              return list.ids.includes('ceval') ? 'ceval' : warmupId
            }
            const inMemory = isBank(current) && useDownloads.getState()[current]?.rows
            return inMemory || list.ids.includes(current) ? current : warmupId
          })
        },
        () => {
          if (request === serial) {
            setLibrary((previous) => previous ?? emptyLibrary)
            setFailed(true)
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
  const choose = useCallback((id: string) => {
    if (isBank(id) && useDownloads.getState()[id]?.state === 'saved') {
      setLibrary((old) => (old && !old.ids.includes(id) ? { ...old, ids: [...old.ids, id] } : old))
    }
    remember(selectionKey, id)
    setSelected(id)
    setChoosing(false)
    setMessage(undefined)
  }, [])
  useEffect(() => {
    if (selected && !stored(selectionKey)) {
      remember(selectionKey, selected)
    }
  }, [selected])
  const hasSessionCopy = useDownloads((state) => isBank(selected) && Boolean(state[selected]?.rows))
  const imported = library?.imports.find((bank) => bank.id === selected)
  const builtin = isBank(selected) ? selected : undefined
  const source: Source = imported
    ? { ...imported, title: imported.name, imported }
    : builtin && (library?.ids.includes(builtin) || hasSessionCopy)
      ? {
          id: builtin,
          builtin,
          name: banks[builtin].name,
          title: t(banks[builtin].label),
          credit: {
            author: banks[builtin].author,
            source: banks[builtin].source,
            license: 'CC BY-NC-SA 4.0',
            licenseUrl: dataLicense,
          },
        }
      : { id: warmupId, title: t('examWarmup'), name: '行测热身', credit: {} }
  if (!library && !blocked) {
    return <p role="status">{t('examLoading')}</p>
  }
  return (
    <>
      {choosing && (
        <>
          <ExamBankChooser
            active={source.id}
            ids={library?.ids ?? []}
            imports={library?.imports ?? []}
            apiKey={fishKey}
            onKey={setFishKey}
            onChoose={choose}
            onBack={() => setChoosing(false)}
            onImport={(bank, batch) => {
              if (batch) {
                remember('study:exam:cursor:' + bank.id, batch.first)
              }
              setLibrary((old) => ({
                ids: [...new Set([...(old?.ids ?? []), bank.id])],
                imports: [...(old?.imports ?? []).filter((b) => b.id !== bank.id), bank],
              }))
              choose(bank.id)
              setMessage(
                batch
                  ? {
                      key: batch.added ? 'examFishAdded' : 'examFishDuplicates',
                      params: { count: batch.added, total: bank.count },
                    }
                  : { key: 'examImportDone', params: { name: bank.name, count: bank.count } }
              )
            }}
          />
          {blocked && <p role="status">{t('examUpgradeBlocked')}</p>}
          {failed && <p role="alert">{t('examCatalogFailed')}</p>}
        </>
      )}
      {message && (
        <p role="status" className={styles.source}>
          {t(message.key, message.params)}
        </p>
      )}
      <BankPractice
        key={source.id + '/' + (imported?.revision ?? '')}
        source={source}
        auto={auto}
        choosing={choosing}
        onSwitch={() => {
          setChoosing(true)
          setMessage(undefined)
        }}
        onRemove={() => {
          setSelected(warmupId)
          remember(selectionKey, warmupId)
          setMessage({ key: 'examRemoved', params: { name: source.title } })
        }}
        {...props}
      />
      {choosing && (
        <>
          <details className={styles.guide}>
            <summary>{t('examPreferences')}</summary>
            <label className={styles.autoCoach}>
              <input
                type="checkbox"
                checked={auto}
                onChange={(e) => {
                  setAuto(e.target.checked)
                  remember('study:exam:auto-explain', e.target.checked ? 'yes' : 'no')
                }}
              />
              {t('examCoachAuto')}
            </label>
          </details>
          <ExamBankSources />
        </>
      )}
    </>
  )
}

function BankPractice({
  source,
  choosing,
  onSwitch,
  onRemove,
  auto,
  ...practice
}: PracticeProps & {
  source: Source
  choosing: boolean
  onSwitch: () => void
  onRemove: () => void
  auto: boolean
}) {
  const t = useTranslate()
  const { id, builtin, credit, imported } = source
  const starter = id === warmupId
  const [cached, setCached] = useState<ExamQuestion[]>()
  const [reading, setReading] = useState(!starter)
  const [issue, setIssue] = useState<TranslationMessage>()
  const [confirm, setConfirm] = useState(false)
  const [working, setWorking] = useState(false)
  const job = useDownloads((s) => (builtin ? s[builtin] : undefined))
  useEffect(() => {
    if (starter) {
      return
    }
    let serial = 0
    const load = () => {
      const request = ++serial
      void cachedQuestions(id)
        .then(
          (rows) => {
            if (request === serial) {
              setCached(rows)
            }
          },
          () => {
            if (request === serial) {
              setIssue({ key: 'examLocalReadError' })
            }
          }
        )
        .finally(() => {
          if (request === serial) {
            setReading(false)
          }
        })
    }
    load()
    const stop = watchBankLibrary(load)
    return () => {
      serial++
      stop()
    }
  }, [id, starter])
  const rows = starter ? warmupQuestions : (job?.rows ?? cached)
  const busy = job?.state === 'loading' || job?.state === 'saving'

  async function remove() {
    setWorking(true)
    try {
      if (imported) {
        await removeImportedBank(imported)
      } else if (builtin) {
        await removeDownloadedBank(builtin)
      }
      onRemove()
    } catch (error) {
      setIssue({ key: error instanceof BankFileError ? error.key : 'examFileStorage' })
    } finally {
      setWorking(false)
    }
  }
  async function backup() {
    if (!rows) {
      return
    }
    setWorking(true)
    try {
      await saveBankFile(source.name, serializeBank(source.name, credit, rows), 'json')
    } catch {
      setIssue({ key: 'examExportError' })
    } finally {
      setWorking(false)
    }
  }
  return (
    <>
      {choosing && rows && (
        <details className={styles.guide}>
          <summary>{t('examManageBank', { name: source.title })}</summary>
          {imported && (
            <p className={styles.source}>
              {credit.source ? (
                <a href={credit.source} target="_blank" rel="noreferrer">
                  {credit.author || t('examBankSource')}
                </a>
              ) : (
                credit.author
              )}
              {credit.license && (
                <>
                  {' '}
                  {credit.licenseUrl ? (
                    <a href={credit.licenseUrl} target="_blank" rel="noreferrer">
                      {credit.license}
                    </a>
                  ) : (
                    credit.license
                  )}
                </>
              )}
            </p>
          )}
          <div className={styles.actions}>
            <Button size="s" variant="outlined" disabled={working} onClick={() => void backup()}>
              {t('examExportBank')}
            </Button>
            {builtin && (
              <Button
                size="s"
                variant="outlined"
                disabled={busy || working}
                onClick={() => {
                  setIssue(undefined)
                  void startBankDownload(builtin)
                }}
              >
                {t('examUpdateBank')}
              </Button>
            )}
            {!starter && (
              <Button
                size="s"
                variant="outlined"
                disabled={busy || working}
                onClick={() => setConfirm(true)}
              >
                {t('examRemoveBank')}
              </Button>
            )}
          </div>
          {confirm && (
            <div>
              <p>{t('examRemoveConfirm', { name: source.title })}</p>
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
      )}
      {job?.state === 'failed' && rows && <p role="alert">{t('examUpdateFailed')}</p>}
      {job?.state === 'memory' && <p role="status">{t('examBankMemory')}</p>}
      {issue && <p role="alert">{t(issue.key, issue.params)}</p>}
      <section hidden={choosing}>
        <div className={styles.practiceHeading}>
          <strong>{source.title}</strong>
          <button type="button" className={styles.textButton} onClick={onSwitch}>
            {t('examSwitchBank')}
            <IconChevronRightOutline14 />
          </button>
        </div>
        {rows ? (
          <Round source={source} rows={rows} auto={auto} {...practice} />
        ) : (
          <p role="status">{t(reading || busy ? 'examPreparing' : 'examLocalReadError')}</p>
        )}
      </section>
    </>
  )
}

function Round({
  source,
  rows,
  auto,
  ...practice
}: PracticeProps & { source: Source; rows: ExamQuestion[]; auto: boolean }) {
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
  const position = useRef<HTMLDivElement>(null)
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
    if (!previous) {
      position.current?.scrollIntoView({ block: 'nearest' })
    }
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
      <div className={styles.practiceMeta} ref={position}>
        {!review && (
          <span>
            {t('examPosition', { current: index + 1, count: rows.length })} ·{' '}
            {t(correctAnswers(current).length > 1 ? 'examMultipleChoice' : 'examSingleChoice')}
          </span>
        )}
        {(stats.wrong > 0 || review) && (
          <button
            type="button"
            className={styles.textButton}
            aria-expanded={review}
            onClick={() => {
              setPage(0)
              setReview(!review)
            }}
          >
            {t(review ? 'examCoachBack' : 'examCoachReview', { count: stats.wrong })}
          </button>
        )}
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
          <progress
            className={styles.questionProgress}
            aria-label={t('examPosition', { current: index + 1, count: rows.length })}
            value={index + 1}
            max={rows.length}
          />
          <QuestionCard
            key={JSON.stringify(current)}
            question={current}
            source={source}
            bank={bank}
            number={index + 1}
            previous={attempts.get(current.id)}
            recall={recall}
            onRecall={(previous) => navigate(current.id, previous)}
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
  const feedback = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (submitted) {
      feedback.current?.scrollIntoView({ block: 'start' })
    }
  }, [submitted])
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
    source.title + ' · ' + t('examCoachNumber', { number }),
    source.credit.source,
    q.stem,
    ...q.options.map((_, i) => letters[i] + '. ' + optionText(q, i)),
  ]
    .filter(Boolean)
    .join('\n')
  const params = { choice: answerLetters(choice), answer: answerLetters(answers) }
  return (
    <>
      <p className={styles.questionStem}>{q.stem}</p>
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
        <div ref={feedback} className={styles.feedback} data-correct={right} role="status">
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
            <p className={styles.stem}>
              <span className={styles.explanationLabel}>{t('examCoachSource')}</span>
              {q.explanation}
            </p>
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
          <button
            type="button"
            className={styles.textButton}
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
          </button>
        )}
        {advance && !submitted && (
          <button type="button" className={styles.skipQuestion} onClick={advance}>
            {t('examSkip')}
            <IconChevronRightOutline14 />
          </button>
        )}
        {submitted && (
          <button
            type="button"
            className={styles.textButton}
            disabled={note === 'saving'}
            onClick={() => {
              onRecall(undefined)
              setAutoStart(false)
              setChoice([])
              setNote(undefined)
            }}
          >
            {t(advance ? 'examCoachRetake' : 'examRestart')}
          </button>
        )}
        {advance && submitted && (
          <Button
            size="m"
            className={styles.nextQuestion}
            disabled={note === 'saving'}
            onClick={advance}
          >
            {t(last ? 'examRestart' : 'examNext')}
          </Button>
        )}
      </div>
      {note === 'failed' && <p role="alert">{t('notesWriteFailed')}</p>}
    </>
  )
}
