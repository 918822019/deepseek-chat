import { createId } from '../../utils/id.js'
import type { BookPlanItem, BookRecord, BookStudyPlan } from './types.js'

type Locale = 'zh' | 'en'
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const clean = (value: unknown) => typeof value === 'string' ? value.trim() : ''

function integer(value: unknown, fallback: number) {
  const n = typeof value === 'number' ? value : Number.parseFloat(clean(value))
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}

function page(value: unknown, first: number, last: number) {
  return Math.max(first, Math.min(last, integer(value, first)))
}

// 只扫描完整的 JSON 容器，跳过引号内的括号、转义字符和正文中的说明文字。
function* jsonValues(text: string): Generator<unknown> {
  const source = text.replace(/^[ \t]*```(?:json)?[ \t]*$/gim, '')
  let start = 0
  let depth = 0
  let quoted = false
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted && char === '\\') {
      i++
    } else if (depth && char === '"') {
      quoted = !quoted
    } else if (!quoted && (char === '[' || char === '{')) {
      if (!depth) {
        start = i
      }
      depth++
    } else if (!quoted && depth && (char === ']' || char === '}')) {
      depth--
      if (!depth) {
        try {
          yield JSON.parse(source.slice(start, i + 1))
        } catch {
          // 例如模型在 JSON 前添加了 [Page 12]。
          continue
        }
      }
    }
  }
}

export function parseFlashcards(
  content: string,
  [first, last]: [number, number],
  count: number,
  locale: Locale
) {
  const cards: Array<{ front: string; back: string; page: number }> = []
  for (const value of jsonValues(content)) {
    const entries: unknown = isRecord(value) ? value.cards ?? value.flashcards : value
    if (!Array.isArray(entries)) {
      continue
    }
    for (const entry of entries) {
      if (!isRecord(entry)) {
        continue
      }
      const front = clean(entry.front)
      const back = clean(entry.back)
      if (front && back) {
        cards.push({ front, back, page: page(entry.page, first, last) })
        if (cards.length >= count) {
          break
        }
      }
    }
    if (cards.length) {
      return cards
    }
  }
  throw new Error(
    locale === 'zh' ? '模型未返回有效的闪卡，请重试。' : 'No valid flashcards returned. Please retry.'
  )
}

export function outlineRanges({ outline, pageCount }: BookRecord) {
  const sorted = [...outline].sort((a, b) => a.page - b.page || a.level - b.level)
  // 保留首尾及均匀分布的目录项。仍从完整目录推算终点，避免跨过未采样的章节。
  const count = Math.min(120, sorted.length)
  return Array.from({ length: count }, (_, i) => {
    const index = Math.round(i * (sorted.length - 1) / Math.max(1, count - 1))
    const { title, page: startPage, level } = sorted[index]
    let endPage = pageCount
    for (let j = index + 1; j < sorted.length; j++) {
      const next = sorted[j]
      if (next.level <= level && next.page > startPage) {
        endPage = next.page - 1
        break
      }
    }
    return { title: title.slice(0, 160), level, startPage, endPage }
  })
}

export function parseStudyPlan(
  content: string,
  pageCount: number,
  totalDays: number,
  goal: string | undefined,
  locale: Locale
): Omit<BookStudyPlan, 'createdAt'> {
  const zh = locale === 'zh'
  for (const value of jsonValues(content)) {
    const entries: unknown = isRecord(value) ? value.items : value
    if (!Array.isArray(entries)) {
      continue
    }
    const days = new Map<number, BookPlanItem>()
    for (const [index, entry] of entries.entries()) {
      if (!isRecord(entry)) {
        continue
      }
      const day = integer(entry.day, index + 1)
      const title = clean(entry.title)
      const focus = clean(entry.focus)
      if (!title || !focus || day < 1 || day > totalDays || days.has(day)) {
        continue
      }
      const startPage = page(entry.startPage, 1, pageCount)
      days.set(day, {
        id: createId(),
        day,
        title,
        startPage,
        endPage: page(entry.endPage, startPage, pageCount),
        focus,
        completed: false,
      })
    }
    if (days.size === totalDays) {
      const suggested = isRecord(value) ? clean(value.goal) : ''
      return {
        goal: goal || suggested || (zh ? '读完全书并复习重点' : 'Read the book and review key ideas'),
        totalDays,
        items: [...days.values()].sort((a, b) => a.day - b.day),
      }
    }
  }
  throw new Error(
    zh
      ? '模型未返回完整的每日学习计划，请减少天数或重试。'
      : 'Incomplete daily study plan. Try fewer days or retry.'
  )
}
