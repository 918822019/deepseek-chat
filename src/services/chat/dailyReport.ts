import type { DailyReport, ReportEntry } from '../../../proxy/history/report-page.mjs'
import { formatDate } from '../../utils/format.js'
import { loadBankReport } from '../civilService/practiceReport.js'
import { getVisibleMessages } from './branches.js'
import { loadSession } from './db.js'
import { mockScore, mockTitle, studyReplyText } from './mockExam.js'
import { useChatStore } from './store.js'
import type { Session } from './types.js'

type Topic = Pick<ReportEntry, 'kind' | 'title' | 'question' | 'score'>
const clockTime = (date: Date) =>
  [date.getHours(), date.getMinutes()].map((v) => String(v).padStart(2, '0')).join(':')

/** Only tagged turns on the selected branch qualify. An earlier question can give today's answer context. */
export function sessionReportEntries(session: Session, day: string): ReportEntry[] {
  const entries: ReportEntry[] = []
  const path = getVisibleMessages(session)
  let topic: Topic | undefined
  let entry: ReportEntry | undefined
  for (let index = 1; index < path.length; index++) {
    const reply = path[index]
    if (reply.role !== 'assistant') {
      continue
    }
    if (reply.studyTrack !== 'civil-service') {
      topic = undefined
      entry = undefined
      continue
    }
    const user = path[index - 1]
    if (
      user.role !== 'user' ||
      reply.status !== 'done' ||
      (reply.stopReason !== undefined && reply.stopReason !== 'end_turn') ||
      reply.blocks.some((b) => b.type === 'text' && b.isTemplate)
    ) {
      continue
    }
    const text = studyReplyText(reply)
    if (!text) {
      continue
    }
    const action = reply.studyAction ?? 'study'
    const title = mockTitle(text, reply.studyAction)
    const newPaper = action === 'mock-exam' || Boolean(title)
    const newQuestion = action === 'exercise' || action === 'dialogue'
    const learner = user.content.trim()
    const isNew = newPaper || newQuestion || action === 'study' || !topic
    if (isNew) {
      const paper = newPaper || action === 'mock-grade'
      topic = {
        kind: paper ? 'paper' : 'practice',
        title: paper ? title || '行测模拟卷' : '',
        question: newPaper || newQuestion ? text : learner,
        score: null,
      }
      entry = undefined
    }
    const date = new Date(user.createdAt)
    const roundDay = formatDate(date)
    if (!topic || !roundDay || roundDay > day) {
      continue
    }
    if (topic.kind === 'paper' && action === 'mock-grade') {
      topic.score = mockScore(text) ?? topic.score
    }
    if (roundDay !== day) {
      continue
    }
    const time = clockTime(date)
    if (!entry) {
      entry = { ...topic, time, turns: [] }
      entries.push(entry)
    }
    entry.score = topic.score
    entry.turns.push({
      time,
      action,
      learner: isNew && topic.question === learner ? '' : learner,
      tutor: isNew && topic.question === text ? '' : text,
    })
  }
  return entries
}

export async function loadDailyReport(day: string, signal: AbortSignal): Promise<DailyReport> {
  const { sessions, sessionCache, ready, importingHistory } = useChatStore.getState()
  if (!ready || importingHistory) {
    throw new Error('History is unavailable')
  }
  signal.throwIfAborted()
  const entries = await loadBankReport(day)
  for (const { id } of sessions) {
    signal.throwIfAborted()
    const session = Object.hasOwn(sessionCache, id) ? sessionCache[id] : await loadSession(id)
    if (!session) {
      throw new Error('History changed during report generation')
    }
    entries.push(...sessionReportEntries(session, day))
  }
  signal.throwIfAborted()
  return { day, entries: entries.sort((a, b) => a.time.localeCompare(b.time)) }
}
