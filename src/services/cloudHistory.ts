import { formatDate } from '../utils/format.js'
import type { TranslationKey } from '../i18n/index.js'
import { exportHistory } from './chat/backup.js'
import { saveHistoryArchive } from './chat/history/saveArchive.js'
import { useChatStore } from './chat/store.js'

export type HistoryKind = 'chats' | 'tasks'
export const isHistoryKey = (value: string) => /^h1\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(value)

export class CloudHistoryError extends Error {
  constructor(readonly key: TranslationKey) {
    super(key)
    this.name = 'CloudHistoryError'
  }
}

function check(response: Response) {
  if (response.ok) {
    return
  }
  void response.body?.cancel().catch(() => {})
  switch (response.status) {
    case 401:
      throw new CloudHistoryError('cloudHistoryInvalidKey')
    case 404:
      throw new CloudHistoryError('cloudHistoryMissing')
    case 412:
      throw new CloudHistoryError('cloudHistoryConflict')
    case 413:
      throw new CloudHistoryError('cloudHistoryTooLarge')
    default:
      throw new CloudHistoryError('cloudHistoryFailed')
  }
}

function request(kind: HistoryKind, token: string, signal: AbortSignal, options: RequestInit) {
  const headers = new Headers(options.headers)
  headers.set('Authorization', 'Bearer ' + token)
  return fetch(`${__HISTORY_BASE_URL__}/${kind}`, {
    ...options,
    headers,
    signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  })
}

export async function cloudRevision(kind: HistoryKind, token: string, signal: AbortSignal) {
  const response = await request(kind, token, signal, { method: 'HEAD' })
  if (response.status === 404) {
    return null
  }
  check(response)
  const etag = response.headers.get('ETag')
  if (!etag) {
    throw new CloudHistoryError('cloudHistoryFailed')
  }
  return etag
}

async function makeArchive(kind: HistoryKind) {
  if (kind === 'chats') {
    if (!useChatStore.getState().sessions.length) {
      throw new CloudHistoryError('cloudHistoryEmpty')
    }
    return (await exportHistory()).blob
  }
  const { taskHistorySnapshot } = await import('./tasks/history.js')
  const { runs, markdown, sources } = await taskHistorySnapshot()
  if (!runs.length) {
    throw new CloudHistoryError('cloudHistoryEmpty')
  }
  const { writeArchive } = await import('./chat/history/zipWriter.js')
  const entries = [
    {
      name: 'tasks.json',
      blob: new Blob([JSON.stringify({ version: 1, runs }, null, 2)], { type: 'application/json' }),
    },
  ]
  for (const [id, value] of markdown) {
    if (value !== undefined) {
      entries.push({ name: `markdown/${encodeURIComponent(id)}.md`, blob: new Blob([value]) })
    }
  }
  for (const [id, value] of sources) {
    if (value !== undefined) {
      entries.push({ name: `sources/${encodeURIComponent(id)}.txt`, blob: new Blob([value]) })
    }
  }
  return writeArchive(entries)
}

export async function saveCloudHistory(
  kind: HistoryKind,
  token: string,
  revision: string | null,
  signal: AbortSignal
) {
  signal.throwIfAborted()
  const archive = await makeArchive(kind)
  signal.throwIfAborted()
  const headers = new Headers({ 'Content-Type': 'application/zip' })
  if (revision === null) {
    headers.set('If-None-Match', '*')
  } else {
    headers.set('If-Match', revision)
  }
  const response = await request(kind, token, signal, { method: 'PUT', headers, body: archive })
  check(response)
  void response.body?.cancel().catch(() => {})
}

export async function downloadCloudHistory(kind: HistoryKind, token: string, signal: AbortSignal) {
  const response = await request(kind, token, signal, { method: 'GET' })
  check(response)
  const archive = await response.blob()
  if (signal.aborted) {
    return
  }
  const { isZipFile } = await import('./chat/history/zipReader.js')
  if (!(await isZipFile(new File([archive], 'history.zip')))) {
    throw new CloudHistoryError('cloudHistoryFailed')
  }
  signal.throwIfAborted()
  const prefix = kind === 'chats' ? 'deepseek_data' : 'deepseek_tasks'
  await saveHistoryArchive(`${prefix}-${formatDate(new Date())}.zip`, archive)
}
