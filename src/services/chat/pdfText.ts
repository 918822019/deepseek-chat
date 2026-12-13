import {
  GlobalWorkerOptions,
  PasswordException,
  getDocument,
  type PDFPageProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import { ApiError } from '../api/client.js'
import { NVIDIA_PDF_OCR_PAGES } from '../api/nvidiaEndpoint.js'

type ParsePdfPage = (
  image: Blob,
  signal: AbortSignal
) => Promise<{ content: string; truncated: boolean }>

async function renderPage(page: PDFPageProxy, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted()
  const original = page.getViewport({ scale: 1 })
  // Match the hosted parser's image dimensions to avoid an extra resize.
  const viewport = page.getViewport({
    scale: Math.min(1664 / original.width, 2048 / original.height),
  })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(17, Math.ceil(viewport.width))
  canvas.height = Math.max(17, Math.ceil(viewport.height))
  const task = page.render({ canvas, viewport, background: '#fff' })
  const abort = () => task.cancel()
  signal.addEventListener('abort', abort, { once: true })
  try {
    await task.promise
    signal.throwIfAborted()
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('PDF page encoding failed'))),
        'image/jpeg',
        0.92
      )
    })
  } finally {
    signal.removeEventListener('abort', abort)
    canvas.width = 0
    canvas.height = 0
    page.cleanup()
  }
}

export async function readPdfText(
  blob: Blob,
  name: string,
  byteLimit: number,
  signal: AbortSignal,
  parsePage?: ParsePdfPage
) {
  const data = await blob.arrayBuffer()
  signal.throwIfAborted()

  const assets = new URL('pdfjs/', document.baseURI)
  GlobalWorkerOptions.workerSrc = new URL('pdf.worker.js', assets).href
  const task = getDocument({
    data,
    cMapUrl: new URL('cmaps/', assets).href,
    standardFontDataUrl: new URL('standard_fonts/', assets).href,
    wasmUrl: new URL('wasm/', assets).href,
    useWasm: false,
  })

  let destruction: Promise<void> | undefined
  const destroy = () => (destruction ??= task.destroy().catch(() => {}))
  const abort = () => void destroy()
  signal.addEventListener('abort', abort, { once: true })

  try {
    const pdf = await task.promise
    const encoder = new TextEncoder()
    const buffer = new Uint8Array(byteLimit)
    let used = 0
    let content = ''
    const append = (text: string) => {
      const section = content ? '\n\n' + text : text
      const { read, written } = encoder.encodeInto(section, buffer.subarray(used))
      content += section.slice(0, read)
      used += written
      return read === section.length
    }

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      signal.throwIfAborted()
      const page = await pdf.getPage(pageNumber)
      const { items } = await page.getTextContent()
      page.cleanup()

      const text = items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join('')
        .trim()
      if (text && !append(text)) {
        return { content: content.trimEnd(), truncated: true }
      }
    }
    if (content) {
      return { content, truncated: false }
    }
    if (parsePage) {
      const pages = Math.min(pdf.numPages, NVIDIA_PDF_OCR_PAGES)
      let truncated = pages < pdf.numPages
      for (let pageNumber = 1; pageNumber <= pages; pageNumber++) {
        signal.throwIfAborted()
        const page = await pdf.getPage(pageNumber)
        const image = await renderPage(page, signal)
        signal.throwIfAborted()
        const result = await parsePage(image, signal).catch(() => {
          signal.throwIfAborted()
          throw new ApiError('network', {
            key: 'chatPdfOcrFailed',
            params: { name, page: pageNumber },
          })
        })
        truncated ||= result.truncated
        if (result.content && !append(`[Page ${pageNumber}]\n${result.content}`)) {
          return { content: content.trimEnd(), truncated: true }
        }
      }
      if (content) {
        return { content, truncated }
      }
      throw new ApiError('protocol', { key: 'chatPdfOcrNoText', params: { name, pages } })
    }
    throw new ApiError('protocol', { key: 'chatPdfNoText', params: { name } })
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof PasswordException) {
      throw new ApiError('protocol', { key: 'chatPdfPassword', params: { name } })
    }
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
    await destroy()
  }
}
