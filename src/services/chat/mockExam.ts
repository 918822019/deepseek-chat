import type { AssistantMessage } from './types.js'
import type { StudyAction } from './study.js'

// The tutor uses these two labels for mock papers in either UI language.
export function mockTitle(text: string, action?: StudyAction): string | undefined {
  if (action && action !== 'exercise' && action !== 'mock-exam') {
    return undefined
  }
  return text
    .replaceAll('**', '')
    .match(/^[ \t]*(?:#{1,6}[ \t]*)?【模拟卷】[ \t]*[：:]?[ \t]*([^\r\n]+)$/m)?.[1]
    ?.trim()
}

export function mockScore(text: string): { earned: number; total: number } | null {
  const lines = Array.from(
    text
      .replaceAll('**', '')
      .matchAll(
        /^[ \t]*(?:#{1,6}[ \t]*)?【模考成绩】[ \t]*[：:]?[ \t]*(\d+(?:\.\d+)?)[ \t]*分?[ \t]*[/／][ \t]*(\d+(?:\.\d+)?)[ \t]*分?[ \t]*\r?$/gm
      )
  )
  if (lines.length !== 1) {
    return null
  }
  const earned = Number(lines[0][1])
  const total = Number(lines[0][2])
  return Number.isFinite(total) && total > 0 && earned <= total ? { earned, total } : null
}

export const studyReplyText = (reply: AssistantMessage) =>
  reply.blocks
    .flatMap((block) => (block.type === 'text' && !block.isTemplate ? [block.text] : []))
    .join('\n')
    .trim()
