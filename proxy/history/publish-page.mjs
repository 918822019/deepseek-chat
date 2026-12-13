export const publishKinds = ['task', 'chat', 'notes', 'book']

const kindLabels = {
  task: '任务成果',
  chat: '对话分享',
  notes: '学习笔记',
  book: '伴读笔记',
}

const MAX_RENDER_LINES = 20_000
const MAX_INLINE_REGEX_LINE = 8_192

export const viewerHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
}

export function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  )
}

function safeHref(raw) {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f\s<>"]/.test(trimmed)) return null
  if (/^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
        return parsed.href
      }
    } catch {
      return null
    }
  }
  return null
}

function renderInline(raw) {
  const safeRaw = String(raw).replace(/\x00/g, '')
  let text = escapeHtml(safeRaw)
  // Skip expensive inline pattern matching on extremely long single lines to prevent CPU spikes.
  if (text.length > MAX_INLINE_REGEX_LINE) {
    return text
  }
  const codeSlots = []
  text = text.replace(/`([^`\n]{1,500})`/g, (_match, code) => {
    const token = `\x00CODE${codeSlots.length}\x00`
    codeSlots.push(`<code>${code}</code>`)
    return token
  })
  const linkSlots = []
  text = text.replace(/\[([^\[\]\n]{1,300})\]\(([^()\s\n]{1,2048})\)/g, (match, label, rawUrl) => {
    const decodedUrl = rawUrl
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
    const href = safeHref(decodedUrl)
    if (!href) return match
    const token = `\x00LINK${linkSlots.length}\x00`
    linkSlots.push(
      `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`
    )
    return token
  })
  text = text.replace(/\*\*([^*\n]{1,500}?)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/__([^_\n]{1,500}?)__/g, '<strong>$1</strong>')
  text = text.replace(/~~([^~\n]{1,500}?)~~/g, '<del>$1</del>')
  text = text.replace(/(^|[^\w*])\*([^*\n]{1,500}?)\*(?!\*)/g, '$1<em>$2</em>')
  text = text.replace(/\x00LINK(\d+)\x00/g, (_match, idx) => linkSlots[Number(idx)] ?? '')
  text = text.replace(/\x00CODE(\d+)\x00/g, (_match, idx) => codeSlots[Number(idx)] ?? '')
  return text
}

function parseTableRow(line) {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
  return trimmed.split('|').slice(0, 32).map((cell) => cell.trim())
}

function isTableSeparator(line) {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return false
  const cells = parseTableRow(trimmed)
  return cells.length >= 2 && cells.every((cell) => /^:?-{3,}:?$/.test(cell))
}

function tableAlignments(line) {
  return parseTableRow(line).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return ''
  })
}

function isHorizontalRule(line) {
  const trimmed = line.trim()
  if (trimmed.length < 3 || trimmed.length > 128) return false
  let ch = ''
  let count = 0
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed[i]
    if (c === ' ' || c === '\t') continue
    if (c !== '-' && c !== '*' && c !== '_') return false
    if (!ch) ch = c
    else if (c !== ch) return false
    count++
  }
  return count >= 3
}

function isClosingFence(line, markerChar, markerLen) {
  const trimmed = line.trim()
  if (trimmed.length < markerLen) return false
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== markerChar) return false
  }
  return true
}

function renderBlocks(lines, depth = 0) {
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) {
      i++
      continue
    }
    const fence = /^(`{3,}|~{3,})\s*([^\s`~]{0,48})\s*$/.exec(trimmed)
    if (fence) {
      const marker = fence[1]
      const markerChar = marker[0]
      const markerLen = marker.length
      const lang = fence[2]
      const codeLines = []
      i++
      while (i < lines.length) {
        if (isClosingFence(lines[i], markerChar, markerLen)) {
          i++
          break
        }
        codeLines.push(lines[i])
        i++
      }
      const badge = lang ? `<div class="code-head"><span>${escapeHtml(lang)}</span></div>` : ''
      out.push(
        `<div class="code-block">${badge}<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre></div>`
      )
      continue
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(trimmed)
    if (heading) {
      const level = heading[1].length
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`)
      i++
      continue
    }
    if (isHorizontalRule(line)) {
      out.push('<hr>')
      i++
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const quoted = []
      while (
        i < lines.length &&
        (/^\s*>\s?/.test(lines[i]) || (lines[i].trim() === '' && /^\s*>\s?/.test(lines[i + 1] ?? '')))
      ) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      const inner = depth < 4 ? renderBlocks(quoted, depth + 1) : `<p>${renderInline(quoted.join('\n'))}</p>`
      out.push(`<blockquote>${inner}</blockquote>`)
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableRow(line)
      const aligns = tableAlignments(lines[i + 1])
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(parseTableRow(lines[i]))
        i++
      }
      const attr = (idx) => (aligns[idx] ? ` style="text-align:${aligns[idx]}"` : '')
      const thead = headers
        .map((cell, idx) => `<th${attr(idx)}>${renderInline(cell)}</th>`)
        .join('')
      const tbody = rows
        .map(
          (row) =>
            '<tr>' +
            headers
              .map((_, idx) => `<td${attr(idx)}>${renderInline(row[idx] ?? '')}</td>`)
              .join('') +
            '</tr>'
        )
        .join('')
      out.push(`<div class="table-wrap"><table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`)
      continue
    }
    const ulMatch = /^\s*[-*+]\s+(.*)$/.exec(line)
    if (ulMatch) {
      const items = []
      while (i < lines.length) {
        const m = /^\s*[-*+]\s+(.*)$/.exec(lines[i])
        if (!m) break
        const body = m[1]
        const task = /^\[([ xX])\]\s+(.*)$/.exec(body)
        if (task) {
          const checked = task[1].toLowerCase() === 'x'
          items.push(
            `<li class="task-item"><span class="task-box${checked ? ' done' : ''}" aria-hidden="true">${checked ? '✓' : ''}</span><span>${renderInline(task[2])}</span></li>`
          )
        } else {
          items.push(`<li>${renderInline(body)}</li>`)
        }
        i++
      }
      out.push(`<ul>${items.join('')}</ul>`)
      continue
    }
    const olMatch = /^\s*\d+\.\s+(.*)$/.exec(line)
    if (olMatch) {
      const items = []
      while (i < lines.length) {
        const m = /^\s*\d+\.\s+(.*)$/.exec(lines[i])
        if (!m) break
        items.push(`<li>${renderInline(m[1])}</li>`)
        i++
      }
      out.push(`<ol>${items.join('')}</ol>`)
      continue
    }
    const paragraph = []
    while (i < lines.length) {
      const cur = lines[i]
      const curTrim = cur.trim()
      if (
        !curTrim ||
        /^(`{3,}|~{3,})/.test(curTrim) ||
        /^#{1,6}\s+/.test(curTrim) ||
        isHorizontalRule(cur) ||
        /^\s*>\s?/.test(cur) ||
        /^\s*[-*+]\s+/.test(cur) ||
        /^\s*\d+\.\s+/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break
      }
      paragraph.push(renderInline(cur))
      i++
    }
    if (paragraph.length) {
      out.push(`<p>${paragraph.join('<br>')}</p>`)
    }
  }
  return out.join('\n')
}

export function renderMarkdownHtml(markdown) {
  const normalized = String(markdown ?? '').replace(/\x00/g, '').replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length <= MAX_RENDER_LINES) {
    return renderBlocks(lines)
  }
  const headHtml = renderBlocks(lines.slice(0, MAX_RENDER_LINES))
  const remainder = escapeHtml(lines.slice(MAX_RENDER_LINES).join('\n'))
  return `${headHtml}\n<div class="code-block"><pre><code>${remainder}</code></pre></div>`
}

function formatUtcTimestamp(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  if (!Number.isFinite(d.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`
}

function pageShell(title, bodyHtml) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${escapeHtml(title)}</title>
<style>
:root{--bg:#fbfaf7;--surface:#ffffff;--elevated:#f2f1ed;--border:rgba(24,24,27,.1);--text:#20232c;--sec:#535967;--mut:#6f7480;--accent:#315fd5;--accent-soft:rgba(49,95,213,.1);--ok:#137749;--err:#be393e;--code-bg:#f4f3ef;--shadow:0 12px 32px -14px rgba(24,24,27,.14)}
@media (prefers-color-scheme:dark){:root{--bg:#151b27;--surface:#1e2736;--elevated:#283345;--border:rgba(255,255,255,.1);--text:#edf1f8;--sec:#b7c2d4;--mut:#929fb5;--accent:#92b4ff;--accent-soft:rgba(146,180,255,.14);--ok:#3fc083;--err:#ff9292;--code-bg:#121824;--shadow:0 14px 36px -14px rgba(0,0,0,.5)}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.75 Inter,"PingFang SC","Microsoft YaHei UI",system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:52rem;margin:0 auto;padding:clamp(20px,5vw,52px) clamp(16px,4vw,32px)}
.card{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:clamp(20px,4vw,36px);box-shadow:var(--shadow)}
.head{border-bottom:1px solid var(--border);padding-bottom:18px;margin-bottom:24px}
.badges{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
.badge{display:inline-flex;align-items:center;padding:2px 10px;border-radius:999px;font-size:12.5px;font-weight:600;background:var(--accent-soft);color:var(--accent)}
.badge-muted{background:var(--elevated);color:var(--sec);font-weight:500}
h1.doc-title{margin:0 0 10px;font-size:clamp(22px,4vw,32px);line-height:1.3;letter-spacing:-.015em;overflow-wrap:anywhere}
.summary{margin:0 0 12px;color:var(--sec);font-size:15px}
.meta{display:flex;flex-wrap:wrap;gap:14px;color:var(--mut);font-size:13px}
.prose{overflow-wrap:anywhere}
.prose h1{font-size:1.65em;margin:1.5em 0 .6em;line-height:1.3}
.prose h2{font-size:1.35em;margin:1.45em 0 .55em;padding-bottom:.25em;border-bottom:1px solid var(--border);line-height:1.35}
.prose h3{font-size:1.15em;margin:1.25em 0 .45em;line-height:1.4}
.prose h4,.prose h5,.prose h6{font-size:1em;margin:1.1em 0 .4em}
.prose p{margin:0 0 1em}
.prose ul,.prose ol{margin:0 0 1em;padding-left:1.5em}
.prose li{margin:.32em 0}
.prose li.task-item{list-style:none;margin-left:-1.35em;display:flex;gap:8px;align-items:flex-start}
.task-box{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;margin-top:4px;border:1.5px solid var(--border);border-radius:5px;font-size:12px;flex:none;color:#fff}
.task-box.done{background:var(--ok);border-color:var(--ok)}
.prose blockquote{margin:1em 0;padding:10px 16px;border-left:3px solid var(--accent);background:var(--elevated);border-radius:0 10px 10px 0;color:var(--sec)}
.prose blockquote>*:last-child{margin-bottom:0}
.prose code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.88em;background:var(--code-bg);padding:.16em .4em;border-radius:5px}
.code-block{margin:1.1em 0;border:1px solid var(--border);border-radius:10px;overflow:hidden;background:var(--code-bg)}
.code-head{padding:5px 12px;font-size:12px;color:var(--mut);border-bottom:1px solid var(--border);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.code-block pre{margin:0;padding:14px 16px;overflow-x:auto;font-size:13.5px;line-height:1.6}
.code-block pre code{background:none;padding:0;font-size:inherit}
.table-wrap{overflow-x:auto;margin:1.1em 0}
table{width:100%;border-collapse:collapse;font-size:14.5px}
th,td{border:1px solid var(--border);padding:8px 12px;text-align:left}
th{background:var(--elevated);font-weight:600}
hr{border:0;border-top:1px solid var(--border);margin:1.5em 0}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
.raw{margin-top:28px;padding-top:18px;border-top:1px solid var(--border)}
.raw summary{cursor:pointer;color:var(--sec);font-size:13.5px;user-select:none}
.raw pre{margin:12px 0 0;padding:14px;background:var(--code-bg);border:1px solid var(--border);border-radius:10px;overflow-x:auto;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-word}
footer{margin-top:20px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;color:var(--mut);font-size:13px}
.gate{max-width:28rem;margin:8vh auto}
.gate h1{margin:0 0 8px;font-size:22px}
.gate p{margin:0 0 16px;color:var(--sec);font-size:14.5px}
label{display:block;font-size:14px;font-weight:600;margin-bottom:6px}
input[type="password"]{width:100%;padding:10px 12px;border:1px solid var(--border);border-radius:9px;background:var(--bg);color:var(--text);font:inherit;margin-bottom:14px}
button{font:inherit;font-size:14px;font-weight:600;cursor:pointer;border:1px solid transparent;border-radius:9px;background:var(--accent);color:#fff;padding:8px 18px}
.ghost-btn{background:transparent;color:var(--sec);border-color:var(--border);padding:5px 12px;font-size:13px}
.error{color:var(--err);font-size:14px;margin:0 0 12px}
@media print{body{background:#fff;color:#000}main{padding:0;max-width:none}.card{border:0;box-shadow:none;padding:0}.raw,footer{display:none}}
</style>
</head>
<body><main>${bodyHtml}</main></body>
</html>`
}

export function renderPublishedPage(item, { lockAction } = {}) {
  const kindLabel = kindLabels[item.kind] ?? '远程发布'
  const createdText = formatUtcTimestamp(item.createdAt)
  const updatedText =
    item.updatedAt && item.updatedAt !== item.createdAt ? formatUtcTimestamp(item.updatedAt) : ''
  const updated = updatedText ? `<span>更新于 ${escapeHtml(updatedText)}</span>` : ''
  const expiryText = item.expiresAt ? formatUtcTimestamp(item.expiresAt) : ''
  const expiry = expiryText
    ? `<span class="badge badge-muted">有效期至 ${escapeHtml(expiryText)}</span>`
    : ''
  const lockBadge = item.visibility === 'passcode'
    ? '<span class="badge badge-muted">口令访问</span>'
    : '<span class="badge badge-muted">公开链接</span>'
  const lockForm = lockAction
    ? `<form method="post" action="${escapeHtml(lockAction)}"><button class="ghost-btn" type="submit">锁定会话</button></form>`
    : ''
  const rawContent = String(item.content ?? '')
  const htmlContent = renderMarkdownHtml(rawContent)
  const viewsCount = Number.isFinite(Number(item.views)) && Number(item.views) >= 0 ? Math.floor(Number(item.views)) : 0
  return pageShell(
    item.title || '远程发布',
    `<section class="card">
      <header class="head">
        <div class="badges">
          <span class="badge">${escapeHtml(kindLabel)}</span>
          ${lockBadge}
          ${expiry}
        </div>
        <h1 class="doc-title">${escapeHtml(item.title || '未命名文档')}</h1>
        ${item.summary ? `<p class="summary">${escapeHtml(item.summary)}</p>` : ''}
        <div class="meta">
          ${createdText ? `<span>发布于 ${escapeHtml(createdText)}</span>` : ''}
          ${updated}
          <span>浏览 ${viewsCount} 次</span>
        </div>
      </header>
      <article class="prose">${htmlContent}</article>
      <details class="raw">
        <summary>查看原始 Markdown 源码</summary>
        <pre><code>${escapeHtml(rawContent)}</code></pre>
      </details>
    </section>
    <footer>
      <span>由 DeepSeek Chat 远程发布</span>
      ${lockForm}
    </footer>`
  )
}

export function renderPasscodePage(failed = false, rateLimited = false) {
  const notice = rateLimited
    ? '<p class="error" role="alert">尝试次数过多，请 5 分钟后再试。</p>'
    : failed
      ? '<p class="error" role="alert">访问口令不正确，请重新输入。</p>'
      : ''
  return pageShell(
    '请输入访问口令',
    `<section class="card gate">
      <h1>受保护的远程发布内容</h1>
      <p>作者为该链接设置了访问口令，请输入口令后继续阅读。</p>
      <form method="post">
        <label for="passcode">访问口令</label>
        <input id="passcode" name="passcode" type="password" autocomplete="off" required maxlength="64" autofocus>
        ${notice}
        <button type="submit">验证并查看</button>
      </form>
    </section>`
  )
}

export function renderUnavailablePage(reason = 'missing') {
  const expired = reason === 'expired'
  return pageShell(
    expired ? '发布链接已过期' : '内容不可用',
    `<section class="card gate">
      <h1>${expired ? '此发布链接已过期' : '内容不存在或已撤回'}</h1>
      <p>${expired ? '该内容已超过作者设置的有效期，无法继续访问。' : '请确认分享链接是否完整，或联系作者确认内容是否已撤回发布。'}</p>
    </section>`
  )
}
