import {
  GlobalWorkerOptions,
  TextLayer,
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import { NVIDIA_PDF_OCR_PAGES } from '../api/nvidiaEndpoint.js'
import { parseNvidiaPage } from '../api/nvidiaParse.js'
import type { BookContextScope, BookOutlineItem, BookSearchHit } from './types.js'

const chapterLimit = 15

export async function openPdfDocument(blob: Blob, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const data = await blob.arrayBuffer()
  signal?.throwIfAborted()
  const assets = new URL('pdfjs/', document.baseURI)
  GlobalWorkerOptions.workerSrc = new URL('pdf.worker.js', assets).href
  const task = getDocument({
    data,
    cMapUrl: new URL('cmaps/', assets).href,
    standardFontDataUrl: new URL('standard_fonts/', assets).href,
    wasmUrl: new URL('wasm/', assets).href,
    useWasm: false,
  })

  // 销毁加载任务时，worker 可能尚未就绪，不能只等待 task.promise。
  let destruction: Promise<void> | undefined
  const destroy = (): Promise<void> => {
    signal?.removeEventListener('abort', abort)
    return (destruction ??= task.destroy().catch(() => {}))
  }
  let cancelLoad: ((reason: unknown) => void) | undefined
  const abort = () => {
    cancelLoad?.(signal?.reason)
    void destroy()
  }
  try {
    const cancelled = new Promise<never>((_, reject) => {
      cancelLoad = reject
      signal?.addEventListener('abort', abort, { once: true })
    })
    const pdf = await Promise.race([task.promise, cancelled])
    signal?.throwIfAborted()
    return { pdf, destroy }
  } catch (error) {
    await destroy()
    signal?.throwIfAborted()
    throw error
  } finally {
    cancelLoad = undefined
  }
}

const cleanTitle = (value: unknown) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''

async function destinationPage(pdf: PDFDocumentProxy, dest: unknown, signal?: AbortSignal) {
  try {
    const target: unknown = typeof dest === 'string' ? await pdf.getDestination(dest) : dest
    signal?.throwIfAborted()
    const ref: unknown = Array.isArray(target) ? target[0] : null
    if (typeof ref === 'number') {
      return ref + 1
    }
    if (
      ref &&
      typeof ref === 'object' &&
      'num' in ref &&
      typeof ref.num === 'number' &&
      'gen' in ref &&
      typeof ref.gen === 'number'
    ) {
      return (await pdf.getPageIndex({ num: ref.num, gen: ref.gen })) + 1
    }
  } catch {
    // 单条书签可能指向已删除的页面，仍保留它的子目录。
    signal?.throwIfAborted()
  }
  return 0
}

async function readOutline(pdf: PDFDocumentProxy, signal?: AbortSignal) {
  const outline: BookOutlineItem[] = []
  const roots = await pdf.getOutline().catch(() => null)
  const visit = async (items: readonly unknown[], level: number): Promise<void> => {
    for (const item of items) {
      signal?.throwIfAborted()
      if (!item || typeof item !== 'object') {
        continue
      }
      const title = cleanTitle('title' in item ? item.title : '')
      if (title && 'dest' in item) {
        const page = await destinationPage(pdf, item.dest, signal)
        if (Number.isInteger(page) && page >= 1 && page <= pdf.numPages) {
          outline.push({ id: `outline-${outline.length}`, title, page, level })
        }
      }
      if ('items' in item && Array.isArray(item.items) && item.items.length) {
        await visit(item.items, Math.min(level + 1, 3))
      }
    }
  }
  await visit(roots ?? [], 0)
  signal?.throwIfAborted()
  if (!outline.length) {
    for (let page = 1; page <= pdf.numPages; page += chapterLimit) {
      const end = Math.min(pdf.numPages, page + chapterLimit - 1)
      const title = page === end ? `p. ${page}` : `pp. ${page}–${end}`
      outline.push({ id: `section-${page}`, title, page, level: 0 })
    }
  }
  return outline
}

export async function inspectPdfBook(blob: Blob, fileName: string, signal?: AbortSignal) {
  const { pdf, destroy } = await openPdfDocument(blob, signal)
  try {
    const metadata = await pdf.getMetadata().catch(() => null)
    signal?.throwIfAborted()
    const info = metadata?.info
    const fields = info && typeof info === 'object' ? info : {}
    const title = cleanTitle('Title' in fields ? fields.Title : '')
    const author = cleanTitle('Author' in fields ? fields.Author : '')
    const outline = await readOutline(pdf, signal)
    return {
      title: title || fileName.replace(/\.pdf$/i, '').trim() || fileName,
      author,
      pageCount: pdf.numPages,
      outline,
    }
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  } finally {
    await destroy()
  }
}

const clampPage = (page: number, total: number) =>
  Math.min(total, Math.max(1, Math.trunc(page) || 1))

function centeredRange(page: number, first: number, last: number, limit: number) {
  const startPage = Math.max(first, Math.min(page - Math.floor(limit / 2), last - limit + 1))
  return { startPage, endPage: Math.min(last, startPage + limit - 1) }
}

/** 取最近的目录锚点，同页优先最深层标题。第一页到首个锚点之前视为前言。 */
export function getChapterRange(
  outline: BookOutlineItem[],
  pageCount: number,
  currentPage: number
) {
  const page = clampPage(currentPage, pageCount)
  let active: BookOutlineItem | undefined
  let end = pageCount
  for (const item of outline) {
    if (item.page > page) {
      end = Math.min(end, item.page - 1)
    } else if (
      !active ||
      item.page > active.page ||
      (item.page === active.page && item.level >= active.level)
    ) {
      active = item
    }
  }
  const first = active?.page ?? 1
  return {
    title: active?.title ?? (first === end ? `p. ${first}` : `pp. ${first}–${end}`),
    ...centeredRange(page, first, end, chapterLimit),
  }
}

export function getScopeRange(
  scope: BookContextScope,
  outline: BookOutlineItem[],
  pageCount: number,
  currentPage: number
): { startPage: number; endPage: number; chapterTitle?: string } {
  const page = clampPage(currentPage, pageCount)
  if (scope === 'chapter') {
    const { title, startPage, endPage } = getChapterRange(outline, pageCount, page)
    return { startPage, endPage, chapterTitle: title }
  }
  return scope === 'window'
    ? centeredRange(page, 1, pageCount, 5)
    : { startPage: page, endPage: page }
}

async function withPage<T>(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  signal: AbortSignal | undefined,
  read: (page: PDFPageProxy) => Promise<T>
): Promise<T> {
  signal?.throwIfAborted()
  let page: PDFPageProxy | undefined
  try {
    page = await pdf.getPage(pageNumber)
    signal?.throwIfAborted()
    const result = await read(page)
    signal?.throwIfAborted()
    return result
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  } finally {
    page?.cleanup()
  }
}

async function draw(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  scale: number,
  ratio: number,
  signal: AbortSignal
) {
  signal.throwIfAborted()
  const viewport = page.getViewport({ scale })
  canvas.width = Math.ceil(viewport.width * ratio)
  canvas.height = Math.ceil(viewport.height * ratio)
  canvas.style.width = `${viewport.width}px`
  canvas.style.height = `${viewport.height}px`
  const task = page.render({
    canvas,
    viewport,
    transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
    background: '#fff',
  })
  const abort = () => task.cancel()
  signal.addEventListener('abort', abort, { once: true })
  try {
    await task.promise
    signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

// 在 getPage 之前登记，避免较慢返回的旧页面覆盖快速翻页后的画面。
const renders = new WeakMap<HTMLElement, AbortController>()

async function renderInto(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  target: HTMLElement,
  scale: number,
  signal: AbortSignal | undefined,
  render: (page: PDFPageProxy, signal: AbortSignal) => Promise<void>
) {
  signal?.throwIfAborted()
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new RangeError('Invalid PDF scale')
  }
  renders.get(target)?.abort()
  const controller = new AbortController()
  renders.set(target, controller)
  const abort = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    await withPage(pdf, pageNumber, controller.signal, (page) => render(page, controller.signal))
  } finally {
    signal?.removeEventListener('abort', abort)
    if (renders.get(target) === controller) {
      renders.delete(target)
    }
  }
}

export function renderPdfPage(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale: number,
  signal?: AbortSignal
) {
  return renderInto(pdf, pageNumber, canvas, scale, signal, (page, active) =>
    draw(page, canvas, scale, window.devicePixelRatio || 1, active)
  )
}

/** 容器与 canvas 共用定位父元素。离屏完成后再挂载，避免翻页时残留旧文本。 */
export async function renderPdfTextLayer(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  container: HTMLElement,
  scale: number,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  container.replaceChildren()
  await renderInto(pdf, pageNumber, container, scale, signal, async (page, active) => {
    const viewport = page.getViewport({ scale })
    const { width, height } = viewport
    const layer = container.ownerDocument.createElement('div')
    const task = new TextLayer({
      container: layer,
      viewport,
      textContentSource: page.streamTextContent(),
    })
    const cancel = () => task.cancel()
    active.addEventListener('abort', cancel, { once: true })
    try {
      await task.render()
      active.throwIfAborted()
    } finally {
      active.removeEventListener('abort', cancel)
    }

    // PDF.js 在未旋转的页面上按百分比定位，用 CSS 变量提供字高、方向和字宽。
    const rotation = ((viewport.rotation % 360) + 360) % 360
    const sideways = rotation === 90 || rotation === 270
    const x = rotation === 90 || rotation === 180 ? width : 0
    const y = rotation === 180 || rotation === 270 ? height : 0
    Object.assign(layer.style, {
      position: 'absolute',
      top: '0',
      left: '0',
      width: `${sideways ? height : width}px`,
      height: `${sideways ? width : height}px`,
      transformOrigin: '0 0',
      transform: `translate(${x}px, ${y}px) rotate(${rotation}deg)`,
      lineHeight: '1',
      letterSpacing: 'normal',
      wordSpacing: 'normal',
      textAlign: 'initial',
      forcedColorAdjust: 'none',
    })
    layer.style.setProperty('-webkit-text-size-adjust', 'none')
    layer.style.setProperty('text-size-adjust', 'none')
    layer.style.setProperty('--total-scale-factor', String(scale * viewport.userUnit))
    for (const run of layer.querySelectorAll<HTMLElement>('span, br')) {
      Object.assign(run.style, {
        position: 'absolute',
        color: 'transparent',
        whiteSpace: 'pre',
        userSelect: 'text',
        webkitUserSelect: 'text',
        cursor: 'text',
        transformOrigin: '0 0',
        fontSize: 'calc(var(--font-height, 0px) * var(--total-scale-factor) * var(--min-font-size))',
        transform: 'rotate(var(--rotate, 0deg)) scaleX(var(--scale-x, 1)) scale(calc(1 / var(--min-font-size)))',
      })
    }
    Object.assign(container.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      width: `${width}px`,
      height: `${height}px`,
      overflow: 'hidden',
      userSelect: 'text',
      webkitUserSelect: 'text',
    })
    container.replaceChildren(layer)
  })
}

async function pageImage(page: PDFPageProxy, signal: AbortSignal) {
  const original = page.getViewport({ scale: 1 })
  const scale = Math.min(1664 / original.width, 2048 / original.height)
  const canvas = document.createElement('canvas')
  try {
    await draw(page, canvas, scale, 1, signal)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('PDF page encoding failed'))),
        'image/jpeg',
        0.92
      )
    })
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

async function pageText(page: PDFPageProxy) {
  const { items } = await page.getTextContent()
  return items
    .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
    .join('')
    .trim()
}

export type BookTextOptions = {
  maxChars?: number
  signal?: AbortSignal
  nvidiaOcrKey?: string
}

export type BookTextResult = {
  text: string
  truncated: boolean
  emptyPages: number[]
  usedOcr: boolean
  pageRange: [number, number]
}

/** pageRange 为实际检查过的页码。字符预算包含页码标签，不输出残缺的标签。 */
export async function extractPdfPagesText(
  pdf: PDFDocumentProxy,
  startPage: number,
  endPage: number,
  options: BookTextOptions = {}
): Promise<BookTextResult> {
  const { signal = new AbortController().signal, maxChars = 48000 } = options
  signal.throwIfAborted()
  const key = options.nvidiaOcrKey?.trim()
  const limit = Math.max(0, Math.trunc(maxChars) || 0)
  const first = clampPage(startPage, pdf.numPages)
  const last = Math.max(first, clampPage(endPage, pdf.numPages))
  const emptyPages: number[] = []
  let through = first
  let text = ''
  let truncated = false
  let ocrPages = 0
  for (let number = first; number <= last; number++) {
    const header = `${text ? '\n\n' : ''}[Page ${number}]\n`
    const remaining = limit - text.length - header.length
    if (remaining <= 0) {
      truncated = true
      break
    }
    const content = await withPage(pdf, number, signal, async (page) => {
      const native = await pageText(page)
      signal.throwIfAborted()
      if (!key || native.length >= 30) {
        return native
      }
      if (ocrPages >= NVIDIA_PDF_OCR_PAGES) {
        truncated = true
        return native
      }
      const image = await pageImage(page, signal)
      signal.throwIfAborted()
      ocrPages++
      const result = await parseNvidiaPage(image, key, signal)
      truncated ||= result.truncated
      return result.content.trim() || native
    })
    through = number
    if (!content) {
      emptyPages.push(number)
      continue
    }
    if (content.length > remaining) {
      const end = /[\uD800-\uDBFF]/.test(content.charAt(remaining - 1)) ? remaining - 1 : remaining
      if (end > 0) {
        text += header + content.slice(0, end)
      }
      truncated = true
      break
    }
    text += header + content
  }
  return { text, truncated, emptyPages, usedOcr: ocrPages > 0, pageRange: [first, through] }
}

export async function searchPdfBook(
  pdf: PDFDocumentProxy,
  query: string,
  signal?: AbortSignal,
  maxHits = 100
): Promise<BookSearchHit[]> {
  signal?.throwIfAborted()
  const needle = query.trim().replace(/\s+/g, ' ').toLowerCase()
  const hits: BookSearchHit[] = []
  if (!needle) {
    return hits
  }
  const limit = Math.floor(maxHits)
  for (let page = 1; page <= pdf.numPages && hits.length < limit; page++) {
    const source = (await withPage(pdf, page, signal, pageText)).replace(/\s+/g, ' ')
    const lower = source.toLowerCase()
    const first = lower.indexOf(needle)
    if (first < 0) {
      continue
    }
    let matchCount = 0
    for (let pos = first; pos >= 0; pos = lower.indexOf(needle, pos + needle.length)) {
      matchCount++
    }
    const left = Math.max(0, first - 55)
    const right = first + needle.length + 75
    const snippet =
      (left ? '…' : '') + source.slice(left, right) + (right < source.length ? '…' : '')
    hits.push({ page, snippet, matchCount })
  }
  return hits
}
