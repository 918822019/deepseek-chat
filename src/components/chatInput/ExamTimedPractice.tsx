import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { answerLetters, correctAnswers } from '../../services/civilService/bankFiles.js'
import {
  saveAttempts,
  type ExamAttempt,
  type PracticeBank,
} from '../../services/civilService/practiceHistory.js'
import { letters, optionText } from '../../services/civilService/questions.js'
import {
  finishTimedPractice,
  gradeTimedPractice,
  timedDeadline,
  type TimedPractice,
} from '../../services/civilService/timedPractice.js'
import { Button } from '../base/Button.js'
import { IconChevronDownOutline14 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import styles from './ExamResources.module.css'

type Props = {
  bank: PracticeBank
  bankTitle: string
  quiz: TimedPractice
  onChange: (quiz: TimedPractice) => void
  onSaved: (attempts: ExamAttempt[]) => void
  onBack: () => void
  onReview: () => void
}

const clockText = (seconds: number) =>
  [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, '0')).join(':')

const secondsUntil = (deadline: number) => Math.max(0, Math.ceil((deadline - Date.now()) / 1000))

function cycleDialogFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Tab') {
    return
  }
  const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
  const first = buttons[0]
  const last = buttons[buttons.length - 1]
  if (event.shiftKey ? event.target === first : event.target === last) {
    event.preventDefault()
    const next = event.shiftKey ? last : first
    next?.focus()
  }
}

export function ExamTimedPractice({ bank, bankTitle, quiz, onChange, onSaved, onBack, onReview }: Props) {
  const t = useTranslate()
  const mobile = useIsMobile()
  const deadline = timedDeadline(quiz)
  const [seconds, setSeconds] = useState(() => secondsUntil(deadline))
  const [overlay, setOverlay] = useState<'answers' | 'submit'>()
  const launcher = useRef<HTMLButtonElement | null>(null)
  const surface = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const { index, questions, choices, submittedAt } = quiz

  useEffect(() => {
    if (submittedAt !== undefined) {
      return
    }
    function tick() {
      const remaining = secondsUntil(deadline)
      setSeconds(remaining)
      if (!remaining) {
        onChange(finishTimedPractice(quiz))
      }
    }
    tick()
    const timer = window.setInterval(tick, 250)
    return () => window.clearInterval(timer)
  }, [deadline, onChange, quiz, submittedAt])

  useLayoutEffect(() => {
    if (heading.current?.getClientRects().length) {
      surface.current?.scrollIntoView({ block: 'start' })
      heading.current.focus({ preventScroll: true })
    }
  }, [index, submittedAt])

  if (submittedAt !== undefined) {
    return (
      <TimedResult
        bank={bank}
        bankTitle={bankTitle}
        quiz={quiz}
        submittedAt={submittedAt}
        onSaved={onSaved}
        onBack={onBack}
        onReview={onReview}
      />
    )
  }

  const question = questions[index]
  const choice = choices[index]
  const multi = correctAnswers(question).length > 1
  const count = questions.length
  const answered = choices.filter((row) => row.length > 0).length
  const clock = clockText(seconds)

  function choose(option: number) {
    if (Date.now() >= deadline) {
      onChange(finishTimedPractice(quiz))
      return
    }
    const next = choice.includes(option)
      ? choice.filter((answer) => answer !== option)
      : multi
        ? [...choice, option].sort((a, b) => a - b)
        : [option]
    onChange({ ...quiz, choices: choices.map((old, i) => (i === index ? next : old)) })
  }

  function goTo(next: number) {
    setOverlay(undefined)
    if (Date.now() >= deadline) {
      onChange(finishTimedPractice(quiz))
    } else if (next === index) {
      heading.current?.focus({ preventScroll: true })
    } else {
      onChange({ ...quiz, index: next })
    }
  }

  function shortcuts(event: KeyboardEvent<HTMLElement>) {
    if (
      overlay === 'submit' ||
      (mobile && overlay === 'answers') ||
      event.repeat ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.nativeEvent.isComposing
    ) {
      return
    }
    const option = letters.findIndex((letter) => letter === event.key.toUpperCase())
    if (option >= 0 && option < question.options.length) {
      event.preventDefault()
      choose(option)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const next = index + (event.key === 'ArrowLeft' ? -1 : 1)
      if (next >= 0 && next < count) {
        event.preventDefault()
        goTo(next)
      }
    }
  }

  const closeOverlay = () => {
    setOverlay(undefined)
    launcher.current?.focus()
  }
  const legend = (
    <div className={styles.mapLegend}>
      <span data-mark="done">{t('examTimedMarked')}</span>
      <span>{t('examTimedBlank')}</span>
    </div>
  )
  const answerMap = (
    <nav className={styles.timedNumbers} aria-label={t('examTimedJump')}>
      {questions.map((item, i) => (
        <button
          type="button"
          key={item.id}
          aria-current={i === index ? 'step' : undefined}
          aria-label={t(choices[i].length ? 'examTimedNumberAnswered' : 'examTimedNumberBlank', {
            number: i + 1,
          })}
          data-answered={choices[i].length > 0}
          autoFocus={mobile && overlay === 'answers' && i === index}
          onClick={() => goTo(i)}
        >
          {i + 1}
        </button>
      ))}
    </nav>
  )

  return (
    <section
      ref={surface}
      className={styles.timedSession}
      aria-label={t('examTimedTitle')}
      onKeyDown={shortcuts}
    >
      <header className={styles.timedHeader}>
        <div className={styles.timedHeaderTitle}>
          <h2>{t('examTimedTitle')}</h2>
          <span>{bankTitle}</span>
        </div>
        <div className={styles.timedHeaderStatus}>
          <span>{t('examTimedAnswered', { answered, count })}</span>
          <div className={styles.timedClock} data-ending={seconds <= 60}>
            <span>{t('examTimedClock')}</span>
            <strong role="timer" aria-label={t('examTimedRemaining', { time: clock })}>
              {clock}
            </strong>
          </div>
        </div>
      </header>
      <div className={styles.timedLayout}>
        <article className={styles.questionCard}>
          <div className={styles.questionKicker}>
            <span>{t('examPosition', { current: index + 1, count })}</span>
            <span>{t(multi ? 'examMultipleChoice' : 'examSingleChoice')}</span>
          </div>
          <h3 ref={heading} tabIndex={-1} className={styles.questionStem}>
            {question.stem}
          </h3>
          {multi && <p className={styles.source}>{t('examMultiHint')}</p>}
          <div className={styles.options} role="group" aria-label={t('examOptions')}>
            {question.options.map((_, i) => (
              <button
                key={i}
                type="button"
                aria-keyshortcuts={letters[i]}
                aria-pressed={choice.includes(i)}
                onClick={() => choose(i)}
              >
                <b>{letters[i]}</b>
                <span>{optionText(question, i)}</span>
              </button>
            ))}
          </div>
        </article>
        {!mobile && (
          <aside className={styles.timedMap}>
            <h3>{t('examTimedMap')}</h3>
            {answerMap}
            {legend}
            <p className={styles.source}>{t('examTimedKeys')}</p>
          </aside>
        )}
      </div>
      <footer className={styles.timedControls}>
        <Button size="m" variant="outlined" disabled={index === 0} onClick={() => goTo(index - 1)}>
          {t('examTimedPrevious')}
        </Button>
        <Button
          size="m"
          variant="outlined"
          disabled={index + 1 >= count}
          onClick={() => goTo(index + 1)}
        >
          {t('examNext')}
        </Button>
        {mobile && (
          <Button
            size="m"
            variant="outlined"
            aria-haspopup="dialog"
            onClick={(event) => {
              launcher.current = event.currentTarget
              setOverlay('answers')
            }}
          >
            {t('examTimedMap')}
          </Button>
        )}
        <Button
          size="m"
          aria-haspopup={answered < count ? 'dialog' : undefined}
          onClick={(event) => {
            if (answered === count || Date.now() >= deadline) {
              onChange(finishTimedPractice(quiz))
            } else {
              launcher.current = event.currentTarget
              setOverlay('submit')
            }
          }}
        >
          {t('examTimedSubmit')}
        </Button>
      </footer>
      {mobile && overlay === 'answers' && (
        <Modal
          title={t('examTimedMap')}
          closable
          onClose={closeOverlay}
          onKeyDown={cycleDialogFocus}
        >
          <div className={styles.mobileMap}>
            <p className={styles.source}>{t('examTimedAnswered', { answered, count })}</p>
            {answerMap}
            {legend}
          </div>
        </Modal>
      )}
      {overlay === 'submit' && (
        <Modal
          title={t('examTimedConfirmSubmit')}
          onClose={closeOverlay}
          onKeyDown={cycleDialogFocus}
          footer={
            <div className={styles.actions}>
              <Button size="m" variant="outlined" autoFocus onClick={closeOverlay}>
                {t('examTimedContinue')}
              </Button>
              <Button size="m" onClick={() => onChange(finishTimedPractice(quiz))}>
                {t('examTimedSubmit')}
              </Button>
            </div>
          }
        >
          <p>{t('examTimedConfirm', { blank: count - answered })}</p>
        </Modal>
      )}
    </section>
  )
}

const resultLabel = {
  correct: 'examTimedCorrect',
  wrong: 'examTimedWrong',
  blank: 'examTimedBlank',
} as const

function TimedResult({
  bank,
  bankTitle,
  quiz,
  submittedAt,
  onSaved,
  onBack,
  onReview,
}: Omit<Props, 'onChange'> & { submittedAt: number }) {
  const t = useTranslate()
  const [saveState, setSaveState] = useState<'pending' | 'saved' | 'failed'>('pending')
  const [retry, setRetry] = useState(0)
  const [filter, setFilter] = useState<'all' | 'wrong' | 'blank'>('all')
  const resultSurface = useRef<HTMLElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (title.current?.getClientRects().length) {
      resultSurface.current?.scrollIntoView({ block: 'start' })
      title.current.focus({ preventScroll: true })
    }
  }, [])
  const grade = useMemo(
    () => gradeTimedPractice(bank.id, quiz, submittedAt),
    [bank.id, quiz, submittedAt]
  )

  useEffect(() => {
    let active = true
    if (!grade.attempts.length) {
      return
    }
    void saveAttempts(bank, grade.attempts).then(
      (saved) => {
        if (active) {
          setSaveState(saved ? 'saved' : 'failed')
          if (saved) {
            onSaved(grade.attempts)
          }
        }
      },
      () => {
        if (active) {
          setSaveState('failed')
        }
      }
    )
    return () => {
      active = false
    }
  }, [bank, grade, onSaved, retry])

  const saving = grade.attempts.length > 0 && saveState === 'pending'
  const elapsed = clockText(Math.floor((submittedAt - quiz.startedAt) / 1000))
  const filters = [
    { id: 'all', label: 'examTimedAll', count: quiz.questions.length },
    { id: 'wrong', label: resultLabel.wrong, count: grade.wrong },
    { id: 'blank', label: resultLabel.blank, count: grade.blank },
  ] as const

  return (
    <section ref={resultSurface} className={styles.timedResults} aria-label={t('examTimedResult')}>
      <header className={styles.resultOverview}>
        <div className={styles.sectionHeading}>
          <div>
            <span className={styles.source}>{bankTitle}</span>
            <h2 ref={title} tabIndex={-1}>
              {t('examTimedResult')}
            </h2>
          </div>
          <Button size="s" variant="outlined" disabled={saving} onClick={onBack}>
            {t('examCoachBack')}
          </Button>
        </div>
        <div className={styles.resultMetrics}>
          <div
            className={styles.resultScore}
            role="group"
            aria-label={t('examTimedScore', {
              correct: grade.correct,
              total: quiz.questions.length,
            })}
          >
            <span>{t('examTimedCorrect')}</span>
            <p>
              <strong>{grade.correct}</strong>
              <span> / {quiz.questions.length}</span>
            </p>
          </div>
          <dl className={styles.resultStats}>
            <div>
              <dt>{t('examTimedWrong')}</dt>
              <dd data-metric="wrong">{grade.wrong}</dd>
            </div>
            <div>
              <dt>{t('examTimedBlank')}</dt>
              <dd>{grade.blank}</dd>
            </div>
            <div>
              <dt>{t('examTimedElapsed')}</dt>
              <dd>{elapsed}</dd>
            </div>
          </dl>
        </div>
        {submittedAt === timedDeadline(quiz) && <p role="status">{t('examTimedExpired')}</p>}
        {grade.attempts.length > 0 && (
          <div className={styles.resultSave}>
            <p className={styles.source} role={saveState === 'failed' ? 'alert' : 'status'}>
              {t(
                saveState === 'failed'
                  ? 'examTimedSaveFailed'
                  : saving
                    ? 'examTimedSaving'
                    : 'examTimedSaved'
              )}
            </p>
            {saveState === 'saved' && grade.wrong > 0 && (
              <Button size="s" variant="outlined" onClick={onReview}>{t('examOpenMistakes')}</Button>
            )}
            {saveState === 'failed' && (
              <Button
                size="s"
                onClick={() => {
                  setSaveState('pending')
                  setRetry(retry + 1)
                }}
              >
                {t('examTimedRetrySave')}
              </Button>
            )}
          </div>
        )}
      </header>
      <div className={styles.resultList}>
        <header className={styles.sectionHeading}>
          <h3>{t('examTimedReview')}</h3>
          <div className={styles.resultFilters} role="group" aria-label={t('examTimedReview')}>
            {filters.map(({ id, label, count }) => (
              <button
                type="button"
                key={id}
                aria-pressed={filter === id}
                disabled={!count}
                onClick={() => setFilter(id)}
              >
                {t(label)} <span>{count}</span>
              </button>
            ))}
          </div>
        </header>
        {quiz.questions.map((question, i) => {
          const result = grade.results[i]
          if (filter !== 'all' && filter !== result) {
            return null
          }
          const choice = quiz.choices[i]
          const answers = correctAnswers(question)
          return (
            <details key={question.id} className={styles.resultQuestion}>
              <summary>
                <span className={styles.resultNumber}>
                  {t('examCoachNumber', { number: i + 1 })}
                </span>
                <span className={styles.resultPreview}>{question.stem}</span>
                <span className={styles.resultMark} data-mark={result}>
                  {t(resultLabel[result])}
                </span>
                <span aria-hidden="true" className={styles.resultArrow}>
                  <IconChevronDownOutline14 />
                </span>
              </summary>
              <div className={styles.resultDetails}>
                <p className={styles.questionStem}>{question.stem}</p>
                <ul className={styles.timedReviewOptions}>
                  {question.options.map((_, option) => (
                    <li
                      key={option}
                      data-mark={
                        answers.includes(option)
                          ? 'correct'
                          : choice.includes(option)
                            ? 'wrong'
                            : undefined
                      }
                    >
                      <b>{letters[option]}</b>
                      <span>{optionText(question, option)}</span>
                    </li>
                  ))}
                </ul>
                <p>
                  {t('examAnswerRecord', {
                    choice: choice.length ? answerLetters(choice) : t('examTimedBlank'),
                    answer: answerLetters(answers),
                  })}
                </p>
                {question.explanation && (
                  <p className={styles.stem}>
                    <span className={styles.explanationLabel}>{t('examCoachSource')}</span>
                    {question.explanation}
                  </p>
                )}
              </div>
            </details>
          )
        })}
      </div>
    </section>
  )
}
