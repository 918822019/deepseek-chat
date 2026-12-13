import { useLayoutEffect, useRef, useState, type Ref } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import type { StudyCommand } from '../../services/chat/study.js'
import { answerLetters, compareAnswer } from '../../services/civilService/bankFiles.js'
import { letters, optionText, type ExamQuestion } from '../../services/civilService/questions.js'
import {
  matchesKey,
  newAttempt,
  questionStamp,
  type ExamAttempt,
  type PracticeBank,
} from '../../services/civilService/practiceHistory.js'
import { addNotes } from '../../services/notebook/notes.js'
import { Button } from '../base/Button.js'
import { IconChevronRightOutline14 } from '../base/icons.js'
import { refreshNoteCount } from '../notebook/notebookState.js'
import { ExamCoach } from './ExamCoach.js'
import styles from './ExamResources.module.css'

type PracticeProps = { canSend: boolean; onSend: (command: StudyCommand) => boolean }

export function ExamQuestionCard({
  question: q,
  stemRef,
  bankTitle,
  bank,
  number,
  previous,
  recall,
  onRecall,
  auto,
  record,
  advance,
  goBack,
  nextLabel,
  inReview = false,
  canSend,
  onSend,
}: PracticeProps & {
  question: ExamQuestion
  stemRef?: Ref<HTMLHeadingElement>
  bankTitle: string
  bank: PracticeBank
  number: number
  previous?: ExamAttempt
  recall?: ExamAttempt
  onRecall?: (attempt: ExamAttempt | undefined) => void
  auto: boolean
  record: (attempt: ExamAttempt) => void
  advance?: () => void
  goBack?: () => void
  nextLabel: TranslationKey
  inReview?: boolean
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
      feedback.current?.focus({ preventScroll: true })
      feedback.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [submitted])
  const [note, setNote] = useState<'saving' | 'saved' | 'failed'>()
  const { key: answers, missed, extra } = compareAnswer(q, choice)
  const multi = answers.length > 1
  const right = !missed.length && !extra.length
  function submit(selected: number[]) {
    const answer = newAttempt(bank.id, q, selected)
    setAutoStart(auto && !matchesKey(q, selected))
    record(answer)
  }
  function select(index: number) {
    if (!multi) {
      submit([index])
    } else {
      setChoice((list) =>
        list.includes(index)
          ? list.filter((value) => value !== index)
          : [...list, index].sort((a, b) => a - b)
      )
    }
  }
  const text = [
    bankTitle + ' · ' + t('examCoachNumber', { number }),
    bank.source,
    q.stem,
    ...q.options.map((_, i) => letters[i] + '. ' + optionText(q, i)),
  ]
    .filter(Boolean)
    .join('\n')
  const params = { choice: answerLetters(choice), answer: answerLetters(answers) }
  return (
    <div
      className={styles.questionCard}
      tabIndex={inReview ? undefined : 0}
      onKeyDown={(event) => {
        if (
          inReview ||
          event.nativeEvent.isComposing ||
          event.repeat ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          event.shiftKey ||
          (event.target instanceof Element &&
            event.target.closest('input, textarea, select, [contenteditable]'))
        ) {
          return
        }
        const key = event.key.toUpperCase()
        const pointsTo = /^[1-4]$/.test(key) ? Number(key) - 1 : ['A', 'B', 'C', 'D'].indexOf(key)
        const onButton =
          event.target instanceof Element && event.target.closest('button, a, summary')
        if (!submitted && pointsTo >= 0 && pointsTo < q.options.length) {
          event.preventDefault()
          select(pointsTo)
        } else if (key === 'ARROWLEFT' && goBack && note !== 'saving') {
          event.preventDefault()
          goBack()
        } else if (
          (key === 'ARROWRIGHT' || (key === 'ENTER' && !onButton)) &&
          submitted &&
          advance &&
          note !== 'saving'
        ) {
          event.preventDefault()
          advance()
        } else if (key === 'ENTER' && !onButton && multi && !submitted && choice.length) {
          event.preventDefault()
          submit(choice)
        }
      }}
    >
      <h3 ref={stemRef} tabIndex={-1} className={styles.questionStem}>
        {q.stem}
      </h3>
      {multi && <p className={styles.source}>{t('examMultiHint')}</p>}
      {!inReview && <p className={styles.practiceKeys}>{t('examPracticeKeys')}</p>}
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
            onClick={() => select(i)}
          >
            <b>{letters[i]}</b>
            <span>{optionText(q, i)}</span>
            {submitted && (answers.includes(i) || choice.includes(i)) && (
              <small className={styles.optionMark}>
                {t(
                  !answers.includes(i)
                    ? 'examOptionChosen'
                    : choice.includes(i)
                      ? 'examOptionCorrect'
                      : 'examOptionMissed'
                )}
              </small>
            )}
          </button>
        ))}
      </div>
      {multi && !submitted && (
        <Button size="m" disabled={!choice.length} onClick={() => submit(choice)}>
          {t('examSubmitAnswers')}
        </Button>
      )}
      {submitted && (
        <div
          ref={feedback}
          tabIndex={-1}
          className={styles.feedback}
          data-correct={right}
          role="group"
          aria-label={t(right ? 'examCorrect' : 'examIncorrect', params)}
        >
          <span className={styles.feedbackVerdict}>
            {t(right ? 'examTimedCorrect' : 'examTimedWrong')}
          </span>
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
      <div className={styles.actions}>
        {!inReview && (
          <Button
            size="s"
            variant="outlined"
            disabled={!goBack || note === 'saving'}
            onClick={goBack}
          >
            {t('examPrevious')}
          </Button>
        )}
        {!submitted && !choice.length && previous?.stamp === questionStamp(q) && (
          <Button
            size="s"
            variant="outlined"
            onClick={() => {
              onRecall?.(previous)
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
                    id: bank.revision
                      ? JSON.stringify(['civil-bank', bank.id, q.id])
                      : 'civil-bank/' + bank.id + '/' + q.id,
                    track: 'civil-service',
                    kind: 'mistake',
                    title: q.stem.slice(0, 46),
                    cue: text,
                    body: [t('examAnswerRecord', params), q.explanation].filter(Boolean).join('\n'),
                  },
                ])
                setNote('saved')
                void refreshNoteCount()
              } catch {
                setNote('failed')
              }
            }}
          >
            {t(note === 'saved' ? 'notesSaved' : 'examSaveMistake')}
          </button>
        )}
        {advance && !inReview && !submitted && (
          <button type="button" className={styles.skipQuestion} onClick={advance}>
            {t('examSkip')}
            <IconChevronRightOutline14 />
          </button>
        )}
        {submitted && !inReview && (
          <button
            type="button"
            className={styles.textButton}
            disabled={note === 'saving'}
            onClick={() => {
              onRecall?.(undefined)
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
            {t(nextLabel)}
          </Button>
        )}
      </div>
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
      {note === 'failed' && <p role="alert">{t('notesWriteFailed')}</p>}
    </div>
  )
}
