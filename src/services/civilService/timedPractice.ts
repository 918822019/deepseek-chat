import { correctAnswers } from './bankFiles.js'
import { matchesKey, questionStamp, type ExamAttempt } from './practiceHistory.js'
import type { ExamQuestion } from './questions.js'

export const timedQuestionLimit = 10
const questionTime = 60_000

export type TimedPractice = {
  questions: ExamQuestion[]
  choices: number[][]
  index: number
  startedAt: number
  submittedAt?: number
}

export const timedDeadline = (quiz: TimedPractice) =>
  quiz.startedAt + quiz.questions.length * questionTime

function shuffled(rows: ExamQuestion[]) {
  for (let i = rows.length - 1; i > 0; i--) {
    const other = Math.floor(Math.random() * (i + 1))
    const current = rows[i]
    rows[i] = rows[other]
    rows[other] = current
  }
  return rows
}

export function startTimedPractice(
  rows: ExamQuestion[],
  attempts: Map<string, ExamAttempt>,
  now = Date.now()
): TimedPractice {
  const untried: ExamQuestion[] = []
  const tried: ExamQuestion[] = []
  for (const question of rows) {
    const attempt = attempts.get(question.id)
    const group = attempt && attempt.stamp === questionStamp(question) ? tried : untried
    group.push(question)
  }
  const questions = [...shuffled(untried), ...shuffled(tried)].slice(0, timedQuestionLimit)
  return { questions, choices: questions.map(() => []), index: 0, startedAt: now }
}

export function finishTimedPractice(quiz: TimedPractice, now = Date.now()): TimedPractice {
  return quiz.submittedAt === undefined
    ? { ...quiz, submittedAt: Math.max(quiz.startedAt, Math.min(timedDeadline(quiz), now)) }
    : quiz
}

export function gradeTimedPractice(bank: string, quiz: TimedPractice, submittedAt: number) {
  const attempts: ExamAttempt[] = []
  let correct = 0
  const results = quiz.questions.map((question, i) => {
    const choice = quiz.choices[i]
    if (!choice.length) {
      return 'blank' as const
    }
    attempts.push({
      bank,
      id: question.id,
      stamp: questionStamp(question),
      choice,
      time: submittedAt,
    })
    if (matchesKey(question, choice)) {
      correct++
      return 'correct' as const
    }
    return 'wrong' as const
  })
  return {
    attempts,
    results,
    correct,
    wrong: attempts.length - correct,
    blank: quiz.questions.length - attempts.length,
  }
}

type Checkpoint = Omit<TimedPractice, 'questions'> & { questions: [string, string][] }
const checkpointKey = (bank: string) => 'study:exam:timed:' + bank

export function loadTimedPractice(bank: string, rows: ExamQuestion[]): TimedPractice | undefined {
  try {
    const saved = JSON.parse(
      sessionStorage.getItem(checkpointKey(bank)) ?? 'null'
    ) as Checkpoint | null
    if (
      !saved ||
      !Array.isArray(saved.questions) ||
      !saved.questions.length ||
      saved.questions.length > timedQuestionLimit ||
      !Array.isArray(saved.choices) ||
      saved.questions.length !== saved.choices.length ||
      !Number.isSafeInteger(saved.startedAt) ||
      !Number.isInteger(saved.index) ||
      saved.index < 0 ||
      saved.index >= saved.questions.length
    ) {
      return
    }
    const byId = new Map(rows.map((question) => [question.id, question]))
    const questions: ExamQuestion[] = []
    for (const [i, [id, stamp]] of saved.questions.entries()) {
      const question = byId.get(id)
      const choice = saved.choices[i]
      if (
        !question ||
        questionStamp(question) !== stamp ||
        !Array.isArray(choice) ||
        new Set(choice).size !== choice.length ||
        (correctAnswers(question).length === 1 && choice.length > 1) ||
        choice.some(
          (option) => !Number.isInteger(option) || option < 0 || option >= question.options.length
        )
      ) {
        return
      }
      questions.push(question)
    }
    if (new Set(questions).size !== questions.length) {
      return
    }
    const quiz = { ...saved, questions }
    const { submittedAt, startedAt } = quiz
    if (
      submittedAt !== undefined &&
      (!Number.isSafeInteger(submittedAt) ||
        submittedAt < startedAt ||
        submittedAt > timedDeadline(quiz))
    ) {
      return
    }
    return quiz
  } catch {
    return
  }
}

export function storeTimedPractice(bank: string, quiz: TimedPractice | undefined) {
  try {
    if (quiz) {
      const checkpoint: Checkpoint = {
        ...quiz,
        questions: quiz.questions.map((question) => [question.id, questionStamp(question)]),
      }
      sessionStorage.setItem(checkpointKey(bank), JSON.stringify(checkpoint))
    } else {
      sessionStorage.removeItem(checkpointKey(bank))
    }
  } catch {
    /* The current quiz can continue in memory. */
  }
}
