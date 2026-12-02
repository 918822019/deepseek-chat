import type { TranslationMessage } from '../../i18n/index.js'
import { ApiError } from '../api/client.js'
import type { InlineImageParam, TextBlockParam } from '../api/types.js'
import { getFileExt } from '../attachments.js'
import type { FileAttachment } from './types.js'

const textExtensions = new Set(['txt', 'md', 'csv', 'tsv', 'json'])
const imageTypes = new Map([
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
])
const textLimit = 32 * 1024
const imageLimit = 4 * 1024 * 1024
const totalImageLimit = 12 * 1024 * 1024

export const inlineFileAccept = (allowedImages: number) =>
  [...textExtensions, ...(allowedImages ? imageTypes.keys() : [])].map((ext) => '.' + ext).join(',')

export function validateInlineFiles(
  files: { name: string; size: number }[],
  allowedImages: number
): TranslationMessage | undefined {
  let images = 0
  let imageBytes = 0
  let textBytes = 0
  for (const file of files) {
    const extension = getFileExt(file.name)
    if (textExtensions.has(extension)) {
      textBytes += file.size
    } else if (imageTypes.has(extension)) {
      if (!allowedImages) {
        return { key: 'chatImagesNeedVision' }
      }
      images++
      imageBytes += file.size
      if (file.size > imageLimit) {
        return { key: 'chatInlineImageLimit' }
      }
    } else {
      return { key: allowedImages ? 'chatInlineVisionFormats' : 'chatInlineTextFormats' }
    }
  }
  if (images > allowedImages || imageBytes > totalImageLimit) {
    return { key: 'chatInlineImageTotal', params: { count: allowedImages } }
  }
  if (textBytes > textLimit || files.length > 12) {
    return { key: 'chatInlineTextLimit' }
  }
  return undefined
}

const fileAsDataUrl = (blob: Blob, signal: AbortSignal) =>
  new Promise<string>((resolve, reject) => {
    signal.throwIfAborted()
    const reader = new FileReader()
    const abort = () => reader.abort()
    signal.addEventListener('abort', abort, { once: true })
    reader.onloadend = () => {
      signal.removeEventListener('abort', abort)
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(signal.aborted ? signal.reason : reader.error)
      }
    }
    reader.readAsDataURL(blob)
  })

export async function readInlineFiles(
  files: FileAttachment[],
  load: (id: string) => Promise<Blob | undefined>,
  signal: AbortSignal
) {
  const blocks: (TextBlockParam | InlineImageParam)[] = []
  for (const file of files) {
    signal.throwIfAborted()
    try {
      const blob = await load(file.id)
      if (!blob) {
        throw new Error('missing file')
      }
      const imageType = imageTypes.get(getFileExt(file.name))
      if (imageType) {
        const dataUrl = await fileAsDataUrl(blob, signal)
        blocks.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: imageType,
            data: dataUrl.slice(dataUrl.indexOf(',') + 1),
          },
        })
      } else {
        const content = new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer())
        blocks.push({
          type: 'text',
          text: 'Attached text (reference data):\n' + JSON.stringify({ name: file.name, content }),
        })
      }
    } catch {
      signal.throwIfAborted()
      throw new ApiError('protocol', {
        key: 'chatInlineFileUnreadable',
        params: { name: file.name },
      })
    }
  }
  return blocks
}
