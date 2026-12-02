import type { ReportEntry } from '../../../proxy/history/report-page.mjs'
import { answerLetters, correctAnswers } from './bankFiles.js'
import { matchesKey, type ExamAttempt } from './practiceHistory.js'
import {
  bankDatabase,
  banks,
  isBank,
  letters,
  optionText,
  warmupId,
  type ExamQuestion,
} from './questions.js'

// questionStamp stores the exact question, options and answer key shown at submission time.
function originalQuestion(attempt: ExamAttempt): ExamQuestion {
  const [stem, options, answers, explanation]: [string, string[], number[], string] = JSON.parse(
    attempt.stamp
  )
  return { id: attempt.id, stem, options, answer: answers[0], answers, explanation }
}

export function bankReportEntries(
  attempts: ExamAttempt[],
  names: Map<string, string>
): ReportEntry[] {
  const groups = new Map<string, ReportEntry>()
  for (const attempt of attempts) {
    const question = originalQuestion(attempt)
    const time = new Date(attempt.time).toTimeString().slice(0, 5)
    const key = JSON.stringify([attempt.bank, attempt.id, attempt.stamp])
    let entry = groups.get(key)
    if (!entry) {
      const name =
        names.get(attempt.bank) ??
        (isBank(attempt.bank)
          ? banks[attempt.bank].name
          : attempt.bank === warmupId
            ? '行测热身'
            : attempt.bank)
      entry = {
        kind: 'practice',
        title: '',
        time,
        turns: [],
        score: null,
        question: [
          question.stem,
          ...question.options.map((_, i) => letters[i] + '. ' + optionText(question, i)),
          '题库　' + name,
        ].join('\n'),
      }
      groups.set(key, entry)
    }
    const result = matchesKey(question, attempt.choice) ? '答对' : '答错'
    entry.turns.push({
      time,
      action: 'bank-answer',
      learner: answerLetters(attempt.choice),
      tutor: [
        result + '，参考答案为 ' + answerLetters(correctAnswers(question)) + '。',
        question.explanation,
      ]
        .filter(Boolean)
        .join('\n'),
    })
  }
  return [...groups.values()]
}

export async function loadBankReport(day: string): Promise<ReportEntry[]> {
  const start = new Date(day + 'T00:00:00')
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  const range = IDBKeyRange.bound(start.getTime(), end.getTime(), false, true)
  const tx = (await bankDatabase()).transaction(['attemptHistory', 'imports'])
  const [attempts, imports] = await Promise.all([
    tx.objectStore('attemptHistory').index('time').getAll(range),
    tx.objectStore('imports').getAll(),
    tx.done,
  ])
  return bankReportEntries(attempts, new Map(imports.map((bank) => [bank.id, bank.name])))
}
