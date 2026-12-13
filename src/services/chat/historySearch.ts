import { getVisibleMessages } from './branches.js'
import { loadSession } from './db.js'
import { sessionDisplayTitle } from './sessionTitle.js'
import { useChatStore } from './store.js'
import type { Message, SessionSummary } from './types.js'

const RESULT_LIMIT = 50

type SearchExcerpt = { before: string; match: string; after: string }

export type ChatHistorySearchResult = {
  sessionId: string
  title: string
  excerpt: SearchExcerpt
} & (
  | { role: 'title'; messageId?: undefined }
  | { role: Message['role']; messageId: string; otherBranch: boolean }
)

const findExcerpt = (value: string, pattern: RegExp): SearchExcerpt | null => {
  const text = value.replace(/\s+/g, ' ').trim()
  const match = pattern.exec(text)
  if (!match) {
    return null
  }
  const end = match.index + match[0].length
  const startOffset = Math.max(0, match.index - 48)
  const endOffset = Math.min(text.length, end + 96)
  return {
    before: (startOffset > 0 ? '…' : '') + text.slice(startOffset, match.index),
    match: match[0],
    after: text.slice(end, endOffset) + (endOffset < text.length ? '…' : ''),
  }
}

const messageText = (message: Message) => {
  if (message.role === 'user') {
    return message.content
  }
  if (message.stopReason === 'refusal') {
    return ''
  }
  return message.blocks
    .flatMap((block) => (block.type === 'text' && !block.isTemplate ? [block.text] : []))
    .join('\n')
}

/** 按侧栏顺序查找，从内存读取最近打开的会话，其余逐条读取，不占用会话缓存。 */
export const searchChatHistory = async (
  sessions: readonly SessionSummary[],
  query: string,
  untitled: string,
  signal: AbortSignal
) => {
  const escaped = query
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!escaped || signal.aborted) {
    return { results: [] as ChatHistorySearchResult[], limited: false }
  }
  const pattern = new RegExp(escaped, 'iu')
  const results: ChatHistorySearchResult[] = []
  for (const summary of sessions) {
    if (signal.aborted || results.length > RESULT_LIMIT) {
      break
    }
    const title = sessionDisplayTitle(summary) || untitled
    const titleExcerpt = findExcerpt(title, pattern)
    if (titleExcerpt) {
      results.push({ sessionId: summary.id, title, excerpt: titleExcerpt, role: 'title' })
    }
    if (results.length > RESULT_LIMIT) {
      break
    }

    const { sessionCache } = useChatStore.getState()
    const session = Object.hasOwn(sessionCache, summary.id)
      ? sessionCache[summary.id]
      : await loadSession(summary.id)
    if (!session || signal.aborted) {
      continue
    }
    const { messages } = session
    let visibleIds: Set<string> | undefined
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]
      const excerpt = findExcerpt(messageText(message), pattern)
      if (excerpt) {
        visibleIds ??= new Set(getVisibleMessages(session).map((item) => item.id))
        results.push({
          sessionId: summary.id,
          title,
          messageId: message.id,
          role: message.role,
          otherBranch: !visibleIds.has(message.id),
          excerpt,
        })
        if (results.length > RESULT_LIMIT) {
          break
        }
      }
    }
  }
  return { results: results.slice(0, RESULT_LIMIT), limited: results.length > RESULT_LIMIT }
}
