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
import { correctAnswers, serializeBank } from '../../services/civilService/bankFiles.js'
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
  isBank,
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
import {
  bankAttempts,
  matchesKey,
  questionStamp,
  reviewGroups,
  saveAttempt,
  type ExamAttempt,
  type PracticeBank,
} from '../../services/civilService/practiceHistory.js'
import {
  loadTimedPractice,
  startTimedPractice,
  storeTimedPractice,
  timedQuestionLimit,
  type TimedPractice,
} from '../../services/civilService/timedPractice.js'
import { Button } from '../base/Button.js'
import { IconChevronRightOutline14 } from '../base/icons.js'
import { ExamBankChooser, ExamBankSources } from './ExamBankChooser.js'
import { ExamMistakeReview } from './ExamMistakeReview.js'
import { ExamQuestionCard } from './ExamQuestionCard.js'
import { ExamTimedPractice } from './ExamTimedPractice.js'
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
        {rows?.length ? (
          <Round source={source} rows={rows} auto={auto} onSwitch={onSwitch} {...practice} />
        ) : (
          <div className={styles.practiceOverview}>
            <div className={styles.sectionHeading}>
              <h2>{source.title}</h2>
              <Button size="s" variant="outlined" onClick={onSwitch}>
                {t('examSwitchBank')}
              </Button>
            </div>
            <p role="status">{t(reading || busy ? 'examPreparing' : 'examLocalReadError')}</p>
          </div>
        )}
      </section>
    </>
  )
}

function Round({
  source,
  rows,
  auto,
  onSwitch,
  ...practice
}: PracticeProps & { source: Source; rows: ExamQuestion[]; auto: boolean; onSwitch: () => void }) {
  const t = useTranslate()
  const cursor = 'study:exam:cursor:' + source.id
  const [id, setId] = useState(() => stored(cursor))
  const filterKey = 'study:exam:unanswered:' + source.id
  const [unansweredOnly, setUnansweredOnly] = useState(() => stored(filterKey) === 'true')
  const [answerSheetOpen, setAnswerSheetOpen] = useState(false)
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
  const [historyLoading, setHistoryLoading] = useState(true)
  const [review, setReview] = useState(false)
  const reviewEntry = useRef<HTMLButtonElement>(null)
  const [recall, setRecall] = useState<ExamAttempt>()
  const [timed, setTimed] = useState(() => loadTimedPractice(bank.id, rows))
  const changeTimed = useCallback(
    (next: TimedPractice | undefined) => {
      storeTimedPractice(bank.id, next)
      setTimed(next)
    },
    [bank.id]
  )
  const position = useRef<HTMLHeadingElement>(null)
  const focusNext = useRef(false)
  const focusStem = () => {
    position.current?.scrollIntoView({ block: 'start' })
    position.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (focusNext.current) {
      focusNext.current = false
      focusStem()
    }
  })
  const changeKey = 'study:exam:answered:' + bank.id
  const mergeAttempts = useCallback((incoming: ExamAttempt[]) => {
    setAttempts((previous) => {
      const merged = new Map(previous)
      for (const entry of incoming) {
        if ((merged.get(entry.id)?.time ?? -1) <= entry.time) {
          merged.set(entry.id, entry)
        }
      }
      return merged
    })
  }, [])
  const recordTimed = useCallback(
    (batch: ExamAttempt[]) => {
      mergeAttempts(batch)
      remember(changeKey, JSON.stringify(batch.map(({ time, id, choice }) => [time, id, choice])))
    },
    [changeKey, mergeAttempts]
  )
  useEffect(() => {
    let active = true
    const load = () =>
      void bankAttempts(bank.id)
        .then((records) => {
          if (!active) {
            return
          }
          mergeAttempts(records)
          setHistoryLoading(false)
        })
        .catch(() => {
          if (active) {
            setHistoryLoading(false)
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
  }, [bank.id, changeKey, mergeAttempts])
  const stats = useMemo(() => reviewGroups(rows, attempts), [rows, attempts])
  const progress = useMemo(
    () =>
      rows.map((question, index) => {
        const saved = attempts.get(question.id)
        const attempt = saved && saved.stamp === questionStamp(question) ? saved : undefined
        const status = !attempt ? 'new' : matchesKey(question, attempt.choice) ? 'correct' : 'wrong'
        return { question, index, attempt, status }
      }),
    [rows, attempts]
  )
  const navigable = unansweredOnly ? progress.filter((row) => row.status === 'new') : progress

  function record(attempt: ExamAttempt) {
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
      if (next === id && !recall && !review) {
        focusStem()
      } else {
        focusNext.current = true
      }
    }
    setRecall(previous)
    remember(cursor, next)
    setId(next)
    setReview(false)
  }
  const selected = progress.find((row) => row.question.id === id) ?? progress[0]
  const visibleQuestion =
    unansweredOnly && !recall && !historyLoading && selected?.attempt ? navigable[0] : selected
  const current = visibleQuestion?.question
  const index = visibleQuestion?.index ?? -1
  const previous = navigable.findLast((row) => row.index < index)
  const next =
    navigable.find((row) => row.index > index) ?? navigable.find((row) => row.index !== index)
  const openQuestion = (row: (typeof progress)[number]) =>
    navigate(row.question.id, unansweredOnly ? undefined : row.attempt)
  if (timed) {
    return (
      <ExamTimedPractice
        bank={bank}
        bankTitle={source.title}
        quiz={timed}
        onChange={changeTimed}
        onSaved={recordTimed}
        onBack={() => changeTimed(undefined)}
        onReview={() => {
          changeTimed(undefined)
          setReview(true)
        }}
      />
    )
  }
  const timedCount = Math.min(rows.length, timedQuestionLimit)
  return (
    <>
      <section
        hidden={review}
        className={styles.practiceOverview}
        aria-label={t('examCurrentBank')}
      >
        <div className={styles.sectionHeading}>
          <div>
            <span className={styles.source}>{t('examCurrentBank')}</span>
            <h2>{source.title}</h2>
          </div>
          <Button size="s" variant="outlined" onClick={onSwitch}>
            {t('examSwitchBank')}
          </Button>
        </div>
        <div className={styles.bankProgress}>
          <progress aria-label={t('examBankProgress')} value={stats.answered} max={rows.length} />
          <span>{t('examTimedAnswered', { answered: stats.answered, count: rows.length })}</span>
        </div>
        <div className={styles.practiceActions}>
          <button
            type="button"
            className={styles.practiceAction}
            data-primary
            onClick={() => {
              setReview(false)
              changeTimed(startTimedPractice(rows, attempts))
            }}
          >
            <span>
              <strong>{t('examTimedTitle')}</strong>
              <small>{t('examTimedSetup', { count: timedCount, minutes: timedCount })}</small>
            </span>
            <span aria-hidden="true">
              <IconChevronRightOutline14 />
            </span>
          </button>
          <button
            type="button"
            className={styles.practiceAction}
            ref={reviewEntry}
            onClick={() => setReview(true)}
          >
            <span>
              <strong>{t('examWrongReview')}</strong>
              <small>
                {historyLoading ? t('examLoading') : t('examWrongCount', { count: stats.wrong })}
              </small>
            </span>
            <span aria-hidden="true">
              <IconChevronRightOutline14 />
            </span>
          </button>
        </div>
      </section>
      {historyIssue && (
        <p role="status" className={styles.source}>
          {t('examCoachHistoryIssue')}
        </p>
      )}
      {review && (
        <ExamMistakeReview
          bank={bank}
          bankTitle={source.title}
          stats={stats}
          loading={historyLoading}
          auto={auto}
          record={(attempt) => {
            setRecall((old) => (old?.id === attempt.id ? undefined : old))
            record(attempt)
          }}
          onBack={(continuePractice) => {
            setReview(false)
            requestAnimationFrame(() => {
              if (continuePractice) {
                position.current?.scrollIntoView({ block: 'start' })
                position.current?.focus({ preventScroll: true })
              } else {
                reviewEntry.current?.focus()
              }
            })
          }}
          {...practice}
        />
      )}
      <div hidden={review}>
        <div className={styles.practiceQuestionHeading}>
          <h3>{t('examSinglePractice')}</h3>
          {current && (
            <span>
              {t('examPosition', { current: index + 1, count: rows.length })} ·{' '}
              {t(correctAnswers(current).length > 1 ? 'examMultipleChoice' : 'examSingleChoice')}
            </span>
          )}
        </div>
        <div className={styles.practiceNavigator}>
          <label>
            <input
              type="checkbox"
              checked={unansweredOnly}
              onChange={(event) => {
                const enabled = event.target.checked
                remember(filterKey, String(enabled))
                setUnansweredOnly(enabled)
                setRecall(undefined)
              }}
            />{' '}
            {t('examUnansweredOnly')}
          </label>
          <details onToggle={(event) => setAnswerSheetOpen(event.currentTarget.open)}>
            <summary>{t('examAnswerSheet')}</summary>
            {answerSheetOpen && (
              <>
                <div className={styles.answerLegend}>
                  <span data-mark="new">{t('examUnanswered')}</span>
                  <span data-mark="correct">{t('examTimedCorrect')}</span>
                  <span data-mark="wrong">{t('examTimedWrong')}</span>
                </div>
                <div className={styles.answerGrid}>
                  {navigable.map((row) => (
                    <button
                      type="button"
                      key={row.question.id}
                      data-mark={row.status}
                      aria-current={row.index === index ? 'true' : undefined}
                      aria-label={t('examSheetQuestion', {
                        number: row.index + 1,
                        status: t(
                          row.status === 'new'
                            ? 'examUnanswered'
                            : row.status === 'correct'
                              ? 'examTimedCorrect'
                              : 'examTimedWrong'
                        ),
                      })}
                      onClick={() => openQuestion(row)}
                    >
                      {row.index + 1}
                    </button>
                  ))}
                </div>
              </>
            )}
          </details>
        </div>
        {current ? (
          <ExamQuestionCard
            key={`${current.id}:${questionStamp(current)}`}
            question={current}
            stemRef={position}
            bankTitle={source.title}
            bank={bank}
            number={index + 1}
            previous={attempts.get(current.id)}
            recall={recall}
            onRecall={(previous) => navigate(current.id, previous)}
            auto={auto}
            record={(attempt) => {
              setRecall(attempt)
              record(attempt)
            }}
            {...practice}
            goBack={previous ? () => openQuestion(previous) : undefined}
            advance={next ? () => navigate(next.question.id) : undefined}
            nextLabel={next && next.index < index && !unansweredOnly ? 'examRestart' : 'examNext'}
          />
        ) : null}
        {unansweredOnly && !historyLoading && !navigable.length && (
          <p role="status">{t('examNoUnanswered')}</p>
        )}
      </div>
    </>
  )
}
