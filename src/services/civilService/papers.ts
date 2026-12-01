import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { getDesktopBridge, isMacDesktop } from '../desktopBridge.js'
import { readNativePaperDirectory } from '../tasks/workspace.js'

export const paperSite = 'https://gwy.gkzhenti.cn'
export const paperSubjects = ['行测', '申论', '公务员面试'] as const
export type PaperSubject = (typeof paperSubjects)[number]
export type Paper = [id: string, title: string, source: string]
export type PaperIndex = {
  asOf: string
  groups: Record<string, Record<PaperSubject, Paper[]>>
  canRefresh: boolean
}
let bundled: Promise<PaperIndex> | undefined

export function paperIndex() {
  return (bundled ??= fetch(new URL('civil-service/papers.json', document.baseURI))
    .then(async (response) => {
      if (!response.ok) {
        throw new Error('Paper directory unavailable')
      }
      const index: PaperIndex = await response.json()
      if (!index.asOf || !index.groups?.['国考']?.['行测']) {
        throw new Error('Invalid paper directory')
      }
      return {
        ...index,
        canRefresh:
          Boolean(getDesktopBridge()) ||
          Capacitor.getPlatform() === 'android' ||
          response.headers.get('X-Exam-Paper-Api') === '1',
      }
    })
    .catch((error: unknown) => {
      bundled = undefined
      throw error
    }))
}

export function paperQuery(subject: PaperSubject, region: string) {
  return new URLSearchParams({ cls: subject, province: region }).toString()
}

export function parsePaperList(value: unknown): Paper[] {
  if (!Array.isArray(value)) {
    throw new Error('Invalid paper response')
  }
  const unique = new Map<string, Paper>()
  for (const row of value) {
    if (typeof row?.No !== 'string' || typeof row.Title !== 'string' || !row.Title.trim()) {
      continue
    }
    const match = /^https?:\/\/gwy\.gkzhenti\.cn\/paper\/([a-z0-9_-]+)$/i.exec(row.No)
    if (match) {
      unique.set(match[1], [
        match[1],
        row.Title.trim(),
        typeof row.Source === 'string' ? row.Source : '',
      ])
    }
  }
  if (value.length && !unique.size) {
    throw new Error('Invalid paper links')
  }
  return [...unique.values()]
}

export async function latestPapers(subject: PaperSubject, region: string, signal: AbortSignal) {
  if (getDesktopBridge() && !isMacDesktop()) {
    const data = await readNativePaperDirectory(subject, region, signal)
    return parsePaperList(JSON.parse(data))
  }
  const query = paperQuery(subject, region)
  if (Capacitor.getPlatform() === 'android') {
    const response = await CapacitorHttp.get({
      url: paperSite + '/api/json?' + query,
      responseType: 'json',
      disableRedirects: true,
      connectTimeout: 8000,
      readTimeout: 15000,
    })
    signal.throwIfAborted()
    if (response.status !== 200) {
      throw new Error('Paper source unavailable')
    }
    return parsePaperList(response.data)
  }
  // macOS and self-hosted web builds provide a same-origin route to the publisher.
  const response = await fetch(new URL('api/civil-service/papers?' + query, document.baseURI), {
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  })
  if (!response.ok) {
    throw new Error('Paper source unavailable')
  }
  return parsePaperList(await response.json())
}
