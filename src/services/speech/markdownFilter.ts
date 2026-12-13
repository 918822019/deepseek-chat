/**
 * 将 Markdown 正文清洗为适合本地 TTS 合成的自然朗读文本：
 * - 移除代码块、Mermaid 图表、行间数学公式、Markdown 表格分隔行、引用标注与裸链接
 * - 保留链接可读标题、行内代码词组与列表正文
 */
export const stripMarkdownForSpeech = (markdown: string): string => {
  if (!markdown) {
    return ''
  }
  let text = markdown.replace(/\r\n?/g, '\n')

  // 移除围栏代码块（```...``` 或 ~~~...~~~）
  text = text.replace(/^(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?\n(?:`{3,}|~{3,})\s*$/gm, '\n')
  text = text.replace(/(?:`{3,}|~{3,})[\s\S]*?(?:`{3,}|~{3,})/g, ' ')

  // 移除块级公式 $$...$$ 与 \[...\]
  text = text.replace(/\$\$[\s\S]*?\$\$/g, ' ')
  text = text.replace(/\\\[[\s\S]*?\\\]/g, ' ')

  // 移除简单行内 LaTeX 控制符，保留简单符号数字
  text = text.replace(/\\\(([\s\S]*?)\\\)/g, ' $1 ')

  // 移除搜索引用标记，如 [citation:1]、[^1]
  text = text.replace(/\[citation:\d+\]/gi, '')
  text = text.replace(/\[\^[^\]]+\]/g, '')

  // 图片 ![alt](url) -> alt
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')

  // 链接 [label](url) -> label（若 label 本身是裸 URL 则省略）
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, (_match, label: string) =>
    /^https?:\/\//i.test(label.trim()) ? '' : label
  )

  // 裸 URL 省略，避免逐字母朗读长网址
  text = text.replace(/https?:\/\/[^\s<>)\]]+/gi, '')

  // 过滤 Markdown 表格分隔线（| --- | :---: |），并将表格竖线替换为空格/停顿
  text = text
    .split('\n')
    .filter((line) => !/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(line))
    .map((line) => {
      if (/^\s*\|.*\|\s*$/.test(line)) {
        return line
          .replace(/^\s*\||\|\s*$/g, '')
          .split('|')
          .map((cell) => cell.trim())
          .filter(Boolean)
          .join('，')
      }
      return line
    })
    .join('\n')

  // 移除 HTML 标签
  text = text.replace(/<\/?[a-z][^>]*>/gi, ' ')

  // 标题、引用、无序/有序列表前缀、分隔线
  text = text.replace(/^\s*(?:[-*_]\s*){3,}\s*$/gm, '\n')
  text = text.replace(/^\s*#{1,6}\s+/gm, '')
  text = text.replace(/^\s*>\s?/gm, '')
  text = text.replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
  text = text.replace(/^\s*[-*+]\s+/gm, '')

  // 行内强调与行内代码反引号
  text = text.replace(/`([^`\n]+)`/g, '$1')
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1')
  text = text.replace(/__([^_]+)__/g, '$1')
  text = text.replace(/~~([^~]+)~~/g, '$1')
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2')

  // 合并多余空白与空行
  text = text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()

  return text
}

/**
 * 将清洗后的文本切分为适中长度的朗读分句，兼顾首句快速出声与自然语调。
 * 首句控制在较短长度（约 40~90 字）让用户点击朗读后尽快听到声音，后续分句控制在 140 字以内。
 */
export const splitSpeechSentences = (rawText: string, maxLength = 140): string[] => {
  const cleaned = stripMarkdownForSpeech(rawText)
  if (!cleaned) {
    return []
  }

  const primaryPieces = cleaned
    .split(/(?<=[。！？!?；;\n])\s*/)
    .map((piece) => piece.trim())
    .filter(Boolean)

  const chunks: string[] = []
  let buffer = ''

  const flush = () => {
    const trimmed = buffer.trim()
    if (trimmed && /[\p{L}\p{N}]/u.test(trimmed)) {
      chunks.push(trimmed)
    }
    buffer = ''
  }

  const splitOversized = (segment: string, limit: number): string[] => {
    const result: string[] = []
    let rest = segment.trim()
    while (rest.length > limit) {
      const windowText = rest.slice(0, limit + 1)
      const breakAt = Math.max(
        windowText.lastIndexOf('，'),
        windowText.lastIndexOf('、'),
        windowText.lastIndexOf('：'),
        windowText.lastIndexOf(','),
        windowText.lastIndexOf(':'),
        windowText.lastIndexOf(' ')
      )
      const cut = breakAt >= Math.floor(limit * 0.35) ? breakAt + 1 : limit
      const head = rest.slice(0, cut).trim()
      if (head) {
        result.push(head)
      }
      rest = rest.slice(cut).trim()
    }
    if (rest) {
      result.push(rest)
    }
    return result
  }

  for (const piece of primaryPieces) {
    // 第一句独立输出以降低首帧延迟
    const targetLimit = chunks.length === 0 ? Math.min(72, maxLength) : maxLength
    if (piece.length > targetLimit) {
      flush()
      for (const sub of splitOversized(piece, targetLimit)) {
        if (/[\p{L}\p{N}]/u.test(sub)) {
          chunks.push(sub)
        }
      }
      continue
    }
    if (!buffer) {
      buffer = piece
      if (chunks.length === 0 && buffer.length >= 16) {
        flush()
      }
      continue
    }
    if (buffer.length + 1 + piece.length <= targetLimit) {
      buffer = `${buffer} ${piece}`
    } else {
      flush()
      buffer = piece
    }
  }
  flush()

  return chunks
}
