import { getVisibleMessages } from './branches.js'
import type { AssistantMessage, Session, SessionSummary } from './types.js'

const titleLength = 42
const smallTalk =
  /^(?:你好(?:呀|啊|吗)?|您好|嗨|哈喽|在吗|好(?:的)?|可以|继续|谢谢|hi|hello|hey|ok(?:ay)?|thanks|continue)[\s.。!！?？~～]*$/iu
const leadingGreeting = /^(?:你好|您好|哈喽|嗨|hello|hi|hey)\s*[,，。!！]\s*/iu
const chineseQuestion =
  /(?:^|[，,。；;：:]\s*)(?:请\s*)?(?:(?:说明|解释|介绍|告诉我)\s*)?(?:如何|怎么|怎样)\s*([^，,。；;！？?？]+)/u
const englishQuestion =
  /(?:^|[,;.!?]\s*)(?:then\s+)?(?:please\s+)?(?:(?:explain|show me|tell me)\s+)?how\s+to\s+([^,;!?]+?)(?=[.!?](?:\s|$)|[,;!?]|$)/iu

export const sessionDisplayTitle = (session: SessionSummary) =>
  session.title?.trim() || session.overview?.title || session.topicTitle || ''

export const overviewSearchSourceCount = (session: Session) =>
  getVisibleMessages(session).findLast(
    (message): message is AssistantMessage =>
      message.role === 'assistant' && Boolean(message.pluginResearch)
  )?.pluginResearch?.sources.length ?? null

function shorten(text: string) {
  const characters = Array.from(text)
  return characters.length > titleLength
    ? characters
        .slice(0, titleLength - 1)
        .join('')
        .trimEnd() + '…'
    : text
}

/** 优先用当前分支首条有内容的提问，纯附件对话用文件名。 */
export function deriveSessionTopic(session: Session): string {
  let firstShortMessage = ''
  let firstAttachment = ''
  for (const message of getVisibleMessages(session)) {
    if (message.role !== 'user') {
      continue
    }
    firstAttachment ||= message.files?.find((file) => file.name.trim())?.name.trim() ?? ''
    for (const line of message.content.split(/\r?\n/u)) {
      const candidate = line
        .trim()
        .replace(/^(?:#{1,6}|[-*>])\s+/u, '')
        .replace(/\s+/gu, ' ')
      if (candidate) {
        firstShortMessage ||= candidate
        const question = candidate.replace(leadingGreeting, '')
        if (question && !smallTalk.test(question)) {
          const topic = chineseQuestion.exec(question)?.[1] ?? englishQuestion.exec(question)?.[1]
          return shorten(topic?.replace(/\s*[（(]\.[a-z0-9]{1,8}[）)]/giu, '').trim() || question)
        }
      }
    }
  }
  return shorten(firstAttachment || firstShortMessage)
}

export function refreshSessionTopic(session: Session): Session {
  if (session.title?.trim()) {
    return session
  }
  const topicTitle = deriveSessionTopic(session)
  return session.topicTitle === topicTitle ? session : { ...session, topicTitle }
}
