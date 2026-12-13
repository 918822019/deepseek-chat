import { correctAnswers } from './bankFiles.js'
import { bankDatabase, warmupId, type ExamQuestion } from './questions.js'
import type { CoachReport, CoachMode } from './examCoach.js'
import type { Locale } from '../settings.js'

export type PracticeBank = { id: string; name: string; source?: string; revision?: string }
export type ExamAttempt = {
  bank: string
  id: string
  stamp: string
  choice: number[]
  time: number
}
export type AnsweredQuestion = { number: number; question: ExamQuestion; attempt: ExamAttempt }
export type SavedCoachReport = { bank: string; id: string; signature: string; report: CoachReport }

const stamps = new WeakMap<ExamQuestion, string>()
export function questionStamp(q: ExamQuestion) {
  let stamp = stamps.get(q)
  if (!stamp) {
    stamp = JSON.stringify([q.stem, q.options, correctAnswers(q), q.explanation ?? ''])
    stamps.set(q, stamp)
  }
  return stamp
}

export function matchesKey(q: ExamQuestion, choice: number[]) {
  const answer = correctAnswers(q)
  return answer.length === choice.length && answer.every((i) => choice.includes(i))
}

export function newAttempt(bank: string, q: ExamQuestion, choice: number[]): ExamAttempt {
  return { bank, id: q.id, stamp: questionStamp(q), choice: [...choice], time: Date.now() }
}

// Every second component is a string. IndexedDB sorts arrays above strings.
export const recordsForBank = (bank: string) => IDBKeyRange.bound([bank], [bank, []])

export async function bankAttempts(bank: string) {
  return (await bankDatabase()).getAll('attempts', recordsForBank(bank))
}

export const saveAttempt = (bank: PracticeBank, attempt: ExamAttempt) =>
  saveAttempts(bank, [attempt])

export async function saveAttempts(bank: PracticeBank, attempts: ExamAttempt[]) {
  if (attempts.some((attempt) => attempt.bank !== bank.id)) {
    return false
  }
  const tx = (await bankDatabase()).transaction(
    ['attempts', 'attemptHistory', 'banks', 'imports'],
    'readwrite'
  )
  try {
    const exists = bank.revision
      ? (await tx.objectStore('imports').get(bank.id))?.revision === bank.revision
      : bank.id === warmupId || Boolean(await tx.objectStore('banks').getKey(bank.id))
    if (exists) {
      const history = tx.objectStore('attemptHistory')
      const latest = tx.objectStore('attempts')
      for (const attempt of attempts) {
        await history.put(attempt)
        const previous = await latest.get([bank.id, attempt.id])
        if (!previous || previous.time <= attempt.time) {
          await latest.put(attempt)
        }
      }
    }
    await tx.done
    return exists
  } catch (error) {
    try {
      tx.abort()
    } catch {
      /* An IndexedDB request may have aborted it already. */
    }
    await tx.done.catch(() => {})
    throw error
  }
}

export function reviewGroups(rows: ExamQuestion[], attempts: Map<string, ExamAttempt>) {
  const wrong: AnsweredQuestion[] = []
  let answered = 0
  rows.forEach((question, i) => {
    const attempt = attempts.get(question.id)
    if (attempt && attempt.stamp === questionStamp(question)) {
      answered++
      if (!matchesKey(question, attempt.choice)) {
        wrong.push({ number: i + 1, question, attempt })
      }
    }
  })
  wrong.sort((a, b) => b.attempt.time - a.attempt.time || a.number - b.number)
  const groups: AnsweredQuestion[][] = []
  let size = 0
  for (const item of wrong) {
    const cost = item.attempt.stamp.length + 240
    let group = groups.at(-1)
    if (!group || group.length >= 6 || size + cost > 16000) {
      group = []
      groups.push(group)
      size = 0
    }
    group.push(item)
    size += cost
  }
  return { groups, answered, wrong: wrong.length }
}

export function coachCacheKey(
  bank: PracticeBank,
  mode: CoachMode,
  items: AnsweredQuestion[],
  locale: Locale
) {
  return {
    bank: bank.id,
    id: JSON.stringify([mode, locale, items[0].question.id]),
    signature: JSON.stringify([
      bank.name,
      bank.source,
      items.map(({ number, attempt }) => [number, attempt.id, attempt.stamp, attempt.choice]),
    ]),
  }
}
type ReportKey = ReturnType<typeof coachCacheKey>

export async function readCoachReport(key: ReportKey) {
  const saved = await (await bankDatabase()).get('coaching', [key.bank, key.id])
  return saved?.signature === key.signature ? saved.report : undefined
}

export async function saveCoachReport(
  key: ReportKey,
  items: AnsweredQuestion[],
  report: CoachReport
) {
  const tx = (await bankDatabase()).transaction(['attempts', 'coaching'], 'readwrite')
  try {
    const records = await Promise.all(
      items.map(({ attempt }) => tx.objectStore('attempts').get([key.bank, attempt.id]))
    )
    const current = records.every(
      (saved, i) =>
        saved?.stamp === items[i].attempt.stamp &&
        JSON.stringify(saved.choice) === JSON.stringify(items[i].attempt.choice)
    )
    if (current) {
      await tx.objectStore('coaching').put({ ...key, report })
    }
    await tx.done
    return current
  } catch (error) {
    await tx.done.catch(() => {})
    throw error
  }
}
