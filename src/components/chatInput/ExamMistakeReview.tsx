import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { StudyCommand } from '../../services/chat/study.js'
import { correctAnswers } from '../../services/civilService/bankFiles.js'
import { letters, optionText } from '../../services/civilService/questions.js'
import {
  matchesKey,
  type AnsweredQuestion,
  type ExamAttempt,
  type PracticeBank,
  type reviewGroups,
} from '../../services/civilService/practiceHistory.js'
import { Button } from '../base/Button.js'
import { IconBookOutline16, IconCheckOutline16, IconChevronDownOutline14 } from '../base/icons.js'
import { ExamCoach } from './ExamCoach.js'
import { ExamQuestionCard } from './ExamQuestionCard.js'
import styles from './ExamResources.module.css'

type Props = {
  bank: PracticeBank
  bankTitle: string
  stats: ReturnType<typeof reviewGroups>
  loading: boolean
  record: (attempt: ExamAttempt) => void
  auto: boolean
  canSend: boolean
  onSend: (command: StudyCommand) => boolean
  onBack: (continuePractice?: boolean) => void
}
type Run = { items: AnsweredQuestion[]; index: number; answers: ExamAttempt[] }

export function ExamMistakeReview({
  bank,
  bankTitle,
  stats,
  loading,
  record,
  auto,
  onBack,
  ...practice
}: Props) {
  const t = useTranslate()
  const [page, setPage] = useState(0)
  const [expanded, setExpanded] = useState('')
  const [run, setRun] = useState<Run>()
  const title = useRef<HTMLHeadingElement>(null)
  const surface = useRef<HTMLElement>(null)
  const stem = useRef<HTMLHeadingElement>(null)
  const groupIndex = Math.min(page, Math.max(0, stats.groups.length - 1))
  const group = stats.groups[groupIndex]
  const current = run?.items[run.index]
  const mode = !run ? 'list' : current ? 'practice' : 'done'

  const visibleGroup = run ? undefined : groupIndex
  useLayoutEffect(() => {
    if (surface.current?.getClientRects().length) {
      surface.current.scrollIntoView({ block: 'start' })
      const focusTarget = mode === 'practice' ? stem : title
      focusTarget.current?.focus({ preventScroll: true })
    }
  }, [mode, run?.index, visibleGroup])

  function start(items: AnsweredQuestion[]) {
    setExpanded('')
    setRun({ items, index: 0, answers: [] })
  }

  const header = (label: string) => (
    <header className={styles.reviewHeader}>
      <div>
        <span className={styles.source}>{bankTitle}</span>
        <h2 ref={title} tabIndex={-1}>
          {label}
        </h2>
      </div>
      <Button size="s" variant="outlined" onClick={run ? () => setRun(undefined) : () => onBack()}>
        {t(run ? 'examReviewToList' : 'examCoachBack')}
      </Button>
    </header>
  )

  if (run && current) {
    const count = run.items.length
    return (
      <section ref={surface} className={styles.reviewSurface} aria-label={t('examReviewSession')}>
        {header(t('examReviewSession'))}
        <div className={styles.reviewProgress}>
          <div>
            <strong>{t('examPosition', { current: run.index + 1, count })}</strong>
            <span>
              {t('examReviewBankNumber', { number: current.number })} ·{' '}
              {t(
                correctAnswers(current.question).length > 1
                  ? 'examMultipleChoice'
                  : 'examSingleChoice'
              )}
            </span>
          </div>
          <div className={styles.reviewSteps} aria-hidden="true">
            {run.items.map((item, i) => (
              <span
                key={item.question.id}
                data-state={
                  run.answers[i]
                    ? matchesKey(item.question, run.answers[i].choice)
                      ? 'correct'
                      : 'wrong'
                    : i === run.index
                      ? 'current'
                      : undefined
                }
              />
            ))}
          </div>
        </div>
        <ExamQuestionCard
          key={current.question.id}
          question={current.question}
          stemRef={stem}
          number={current.number}
          bankTitle={bankTitle}
          bank={bank}
          recall={run.answers[run.index]}
          auto={auto}
          record={(attempt) => {
            if (!run.answers[run.index]) {
              record(attempt)
              setRun({ ...run, answers: [...run.answers, attempt] })
            }
          }}
          advance={() => setRun({ ...run, index: run.index + 1 })}
          nextLabel={run.index + 1 === count ? 'examReviewSeeResult' : 'examNext'}
          inReview
          {...practice}
        />
      </section>
    )
  }

  if (run) {
    const remaining = run.items.filter(
      (item, i) => !matchesKey(item.question, run.answers[i].choice)
    )
    return (
      <section ref={surface} className={styles.reviewSurface} aria-label={t('examReviewFinished')}>
        {header(t('examReviewFinished'))}
        <div className={styles.reviewSummary}>
          <span className={styles.reviewIcon} aria-hidden="true">
            <IconCheckOutline16 />
          </span>
          <h3>
            {t('examReviewScore', {
              correct: run.items.length - remaining.length,
              count: run.items.length,
            })}
          </h3>
          <p>
            {t(remaining.length ? 'examReviewRemaining' : 'examReviewAllCorrect', {
              count: remaining.length,
            })}
          </p>
          {remaining.length ? (
            <Button size="m" onClick={() => start(remaining)}>
              {t('examReviewRetryMissed', { count: remaining.length })}
            </Button>
          ) : (
            <Button size="m" onClick={() => onBack(true)}>
              {t('examReviewContinue')}
            </Button>
          )}
        </div>
      </section>
    )
  }

  return (
    <section ref={surface} className={styles.reviewSurface} aria-label={t('examCoachReviewTitle')}>
      {header(t('examWrongReview'))}
      {loading ? (
        <p role="status">{t('examLoading')}</p>
      ) : group ? (
        <>
          <div className={styles.reviewIntro}>
            <div>
              <h3>{t('examReviewPending', { count: stats.wrong })}</h3>
              <p>{t('examReviewHint')}</p>
            </div>
            <Button size="m" onClick={() => start(group)}>
              {t('examReviewStart', { count: group.length })}
            </Button>
          </div>
          <div className={styles.reviewGroup}>
            <div className={styles.sectionHeading}>
              <h3>{t('examReviewRecent')}</h3>
              {stats.groups.length > 1 && (
                <small>
                  {t('examReviewGroupIndex', {
                    current: groupIndex + 1,
                    count: stats.groups.length,
                  })}
                </small>
              )}
            </div>
            <ul className={styles.reviewList}>
              {group.map((item) => {
                const { number, question, attempt } = item
                const open = expanded === question.id
                const answers = correctAnswers(question)
                const renderChoice = (choice: number[]) =>
                  choice.map((i) => letters[i] + '. ' + optionText(question, i)).join('\n')
                return (
                  <li key={question.id}>
                    <div className={styles.reviewRow}>
                      <button
                        type="button"
                        className={styles.reviewDisclosure}
                        aria-expanded={open}
                        onClick={() => setExpanded(open ? '' : question.id)}
                      >
                        <small>
                          {t('examCoachNumber', { number })} ·{' '}
                          {t(answers.length > 1 ? 'examMultipleChoice' : 'examSingleChoice')}
                        </small>
                        <span>{question.stem}</span>
                        <small className={styles.reviewToggle}>
                          {t(open ? 'examReviewHide' : 'examCoachRecall')}{' '}
                          <IconChevronDownOutline14 />
                        </small>
                      </button>
                      <Button
                        size="s"
                        variant="outlined"
                        aria-label={t('examReviewRetryNumber', { number })}
                        onClick={() => start([item])}
                      >
                        {t('examCoachRetake')}
                      </Button>
                    </div>
                    {open && (
                      <div className={styles.reviewDetail}>
                        <p className={styles.questionStem}>{question.stem}</p>
                        <dl>
                          <div>
                            <dt>{t('examReviewLastChoice')}</dt>
                            <dd>{renderChoice(attempt.choice)}</dd>
                          </div>
                          <div>
                            <dt>{t('examOptionCorrect')}</dt>
                            <dd>{renderChoice(answers)}</dd>
                          </div>
                        </dl>
                        {question.explanation && (
                          <p className={styles.stem}>
                            <span className={styles.explanationLabel}>{t('examCoachSource')}</span>
                            {question.explanation}
                          </p>
                        )}
                        <ExamCoach bank={bank} items={[item]} mode="question" {...practice} />
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
            {stats.groups.length > 1 && (
              <div className={styles.reviewPaging}>
                <Button
                  size="s"
                  variant="outlined"
                  disabled={!groupIndex}
                  onClick={() => {
                    setPage(groupIndex - 1)
                    setExpanded('')
                  }}
                >
                  {t('examCoachPrevGroup')}
                </Button>
                <Button
                  size="s"
                  variant="outlined"
                  disabled={groupIndex + 1 >= stats.groups.length}
                  onClick={() => {
                    setPage(groupIndex + 1)
                    setExpanded('')
                  }}
                >
                  {t('examCoachNextGroup')}
                </Button>
              </div>
            )}
          </div>
          <ExamCoach bank={bank} items={group} mode="review" {...practice} />
        </>
      ) : (
        <div className={styles.reviewSummary}>
          <span className={styles.reviewIcon} aria-hidden="true">
            {stats.answered ? <IconCheckOutline16 /> : <IconBookOutline16 />}
          </span>
          <h3>{t(stats.answered ? 'examReviewClear' : 'examReviewEmpty')}</h3>
          <p>{t('examCoachNoMistakes')}</p>
          <Button size="m" onClick={() => onBack(true)}>
            {t('examReviewContinue')}
          </Button>
        </div>
      )}
    </section>
  )
}
