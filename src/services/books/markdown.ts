import type { BookRecord } from './types.js'

const inline = (text: string) =>
  text.trim().replace(/\s+/g, ' ').replace(/[\\*_[\]<>~`|]/g, '\\$&')

export function exportBookNotesMarkdown(book: BookRecord, locale: 'zh' | 'en' = 'zh'): string {
  const zh = locale === 'zh'
  const { title, author, fileName, pageCount, currentPage, furthestPage, studyPlan } = book
  const percent = Math.round((100 * furthestPage) / Math.max(1, pageCount))
  const pages = (first: number, last = first) => {
    const range = last > first ? `${first}–${last}` : String(first)
    if (zh) {
      return `第 ${range} 页`
    }
    return last > first ? `pp. ${range}` : `p. ${range}`
  }
  const source = (item: { page: number; endPage?: number; chapterTitle?: string }) =>
    [inline(item.chapterTitle ?? ''), pages(item.page, item.endPage)].filter(Boolean).join(' · ')

  const lines = [`# ${inline(title)}`, '']
  if (author) {
    lines.push(`- **${zh ? '作者' : 'Author'}** · ${inline(author)}`)
  }
  lines.push(
    `- **PDF** · ${inline(fileName)} · ${pageCount} ${zh ? '页' : pageCount === 1 ? 'page' : 'pages'}`,
    zh
      ? `- **阅读进度** · 当前第 ${currentPage} 页 · 最远读到 ${furthestPage}/${pageCount}（${percent}%）`
      : `- **Reading progress** · Current page ${currentPage} · Reached ${furthestPage}/${pageCount} (${percent}%)`
  )
  const section = (heading: string, count: number) => {
    if (lines.at(-1) !== '') {
      lines.push('')
    }
    lines.push(`## ${heading} (${count})`, '')
    if (!count) {
      lines.push(zh ? '暂无记录。' : 'No entries yet.')
    }
  }

  if (studyPlan) {
    const { items, goal, totalDays } = studyPlan
    const done = items.filter((item) => item.completed).length
    lines.push(
      '',
      zh ? '## 学习计划' : '## Study plan',
      '',
      zh
        ? `**${totalDays} 天** · 已完成 ${done}/${items.length}`
        : `**${totalDays} ${totalDays === 1 ? 'day' : 'days'}** · ${done}/${items.length} completed`,
      ''
    )
    if (goal) {
      lines.push(inline(goal), '')
    }
    for (const item of items) {
      const day = zh ? `第 ${item.day} 天` : `Day ${item.day}`
      const range = pages(item.startPage, item.endPage)
      lines.push(
        `- [${item.completed ? 'x' : ' '}] **${day} · ${inline(item.title)}** (${range})`,
        `  - ${inline(item.focus)}`
      )
    }
  }

  section(zh ? '书签' : 'Bookmarks', book.bookmarks.length)
  for (const mark of book.bookmarks) {
    lines.push(`- **${pages(mark.page)}** · ${inline(mark.title)}`)
    if (mark.note) {
      lines.push(`  - ${inline(mark.note)}`)
    }
  }

  section(zh ? '笔记与摘录' : 'Notes and highlights', book.notes.length)
  for (const note of book.notes) {
    lines.push(`### ${inline(note.title)} · ${source(note)}`, '')
    const quote = note.quote?.trim()
    if (quote) {
      lines.push(quote.replace(/\r\n?/g, '\n').replace(/^/gm, '> '), '')
    }
    lines.push(note.content.trim(), '')
  }

  const cards = book.flashcards ?? []
  const levels = zh
    ? { new: '新卡', learning: '学习中', mastered: '已掌握' }
    : { new: 'New', learning: 'Learning', mastered: 'Mastered' }
  section(zh ? '闪卡' : 'Flashcards', cards.length)
  for (const card of cards) {
    lines.push(
      `### ${inline(card.front)}`,
      '',
      `${source(card)} · ${levels[card.mastery]}`,
      '',
      card.back.trim(),
      ''
    )
  }
  return lines.join('\n').trimEnd() + '\n'
}
