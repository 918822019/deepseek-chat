import type { TranslationKey } from '../../i18n/index.js'

export const maxBankBytes = 24 * 1024 * 1024
export type BankProgress = { unit: 'bytes' | 'questions'; read: number; total?: number }
export class BankFileError extends Error {
  constructor(
    readonly key: TranslationKey,
    readonly row = 0
  ) {
    super(key)
  }
}

export async function readBankResponse(
  response: Response,
  progress?: (value: BankProgress) => void
) {
  const length = Number(response.headers.get('content-length'))
  const total = !response.headers.get('content-encoding') && length > 0 ? length : undefined
  const reader = response.body?.getReader()
  if (!reader) {
    throw new BankFileError('examFileEmpty')
  }
  const chunks: ArrayBuffer[] = []
  let read = 0
  try {
    if (length > maxBankBytes) {
      throw new BankFileError('examFileSize')
    }
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) {
        break
      }
      read += chunk.value.byteLength
      if (read > maxBankBytes) {
        throw new BankFileError('examFileSize')
      }
      chunks.push(chunk.value.slice().buffer)
      progress?.({ unit: 'bytes', read, total })
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  return new Blob(chunks)
}

export async function fetchBankFile(
  address: string,
  signal: AbortSignal,
  progress: (value: BankProgress) => void
) {
  let url: URL
  try {
    url = new URL(address.trim())
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error()
    }
  } catch {
    throw new BankFileError('examUrlInvalid')
  }
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!response.ok) {
    throw new BankFileError('examUrlFailed')
  }
  const blob = await readBankResponse(response, progress)
  const attachment = response.headers.get('content-disposition') ?? ''
  const filename =
    /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(attachment)?.[1] ??
    /filename\s*=\s*"([^"]+)"/i.exec(attachment)?.[1]
  const path = filename ?? (new URL(response.url || url.href).pathname.split('/').pop() || 'bank')
  let name = path
  try {
    name = decodeURIComponent(path)
  } catch {
    /* Use the encoded filename. */
  }
  name = name.split(/[\\/]/).pop() || 'bank'
  if (!/\.(?:jsonl?|csv|tsv|xlsx)$/i.test(name)) {
    const mime = (response.headers.get('content-type') ?? '').toLowerCase()
    const head = (await blob.slice(0, 512).text()).trimStart()
    if (/spreadsheetml/.test(mime) || head.startsWith('PK\u0003\u0004')) {
      name += '.xlsx'
    } else if (/jsonl|ndjson/.test(mime)) {
      name += '.jsonl'
    } else if (/json/.test(mime) || head.startsWith('{') || head.startsWith('[')) {
      name += '.json'
    } else {
      name +=
        /tab-separated/.test(mime) || head.split(/[\r\n]/, 1)[0].includes('\t') ? '.tsv' : '.csv'
    }
  }
  return new File([blob], name)
}
