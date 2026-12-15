import { create } from 'zustand'
import type { DailyReport } from '../../proxy/history/report-page.mjs'
import { getAccountSessionHeaders } from './appAuth.js'
import { getDesktopBridge } from './desktopBridge.js'
import { loggedFetch } from './logReporter.js'

const DEFAULT_CF_ORIGIN = 'https://deepseek-chat.cipherchat1.dpdns.org'

export const reportEndpoint = __HISTORY_BASE_URL__ ? __HISTORY_BASE_URL__ + '/reports' : ''
export const isRecipientId = (value: string) => /^[0-9a-f]{32}$/.test(value)

export type ReportAccount = { id: string; token: string; maxAge: number }
export const useReportAccount = create<{ account: ReportAccount | null }>(() => ({ account: null }))
let signOutTimer: ReturnType<typeof setTimeout> | undefined

export function setReportAccount(account: ReportAccount | null) {
  clearTimeout(signOutTimer)
  useReportAccount.setState({ account })
  if (account) {
    signOutTimer = setTimeout(() => setReportAccount(null), account.maxAge * 1000)
  }
}

export type ReportErrorCode = 'auth' | 'unavailable' | 'too-large' | 'rate-limit' | 'failed'

export class ReportServiceError extends Error {
  constructor(
    readonly code: ReportErrorCode,
    message?: string
  ) {
    super(message || code)
    this.name = 'ReportServiceError'
  }
}

export type ReportProfile = {
  shareId: string
  displayName: string
}

export type AutoSyncRecipient = {
  shareId: string
  displayName: string
  createdAt: number
}

export type ReportMeState = {
  profile: ReportProfile
  autoSyncRecipients: AutoSyncRecipient[]
}

export type SearchedReportUser = {
  shareId: string
  displayName: string
  isSelf: boolean
  autoSyncEnabled: boolean
}

export type ReceivedReportSummary = {
  seq: number
  id: string
  day: string
  authorShareId: string
  authorName: string
  kind: 'direct' | 'sync'
  sharedAt: number
}

export type ReceivedInboxPage = {
  reports: ReceivedReportSummary[]
  next: number | null
}

export type ReceivedReportDetail = {
  report: DailyReport
  authorShareId: string
  authorName: string
  kind: 'direct' | 'sync'
  sharedAt: number
}

const dailyReportsBase = () =>
  getDesktopBridge() ? `${DEFAULT_CF_ORIGIN}/api/reports` : '/api/reports'

async function requestDailyReportApi<T>(
  subPath: string,
  signal: AbortSignal,
  body?: object
): Promise<T> {
  const headers = getAccountSessionHeaders(
    body !== undefined ? { 'Content-Type': 'application/json' } : {}
  )
  let response: Response
  try {
    response = await loggedFetch('reports', `${dailyReportsBase()}${subPath}`, {
      method: body !== undefined ? 'POST' : 'GET',
      cache: 'no-store',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error
    }
    throw new ReportServiceError('unavailable')
  }

  const contentType = response.headers.get('Content-Type') ?? ''
  if (contentType.includes('text/html')) {
    throw new ReportServiceError('unavailable')
  }
  const payload = (await response.json().catch(() => null)) as
    | ({ ok?: boolean; error?: string } & Record<string, unknown>)
    | null
  const serverMessage = typeof payload?.error === 'string' ? payload.error : undefined

  if (response.status === 401) {
    throw new ReportServiceError('auth', serverMessage)
  }
  if (response.status === 413) {
    throw new ReportServiceError('too-large', serverMessage)
  }
  if (response.status === 429) {
    throw new ReportServiceError('rate-limit', serverMessage)
  }
  if (response.status === 503 || (response.status === 404 && !subPath.startsWith('/inbox/'))) {
    throw new ReportServiceError('unavailable', serverMessage)
  }
  if (!response.ok || !payload || payload.ok === false) {
    throw new ReportServiceError('failed', serverMessage)
  }
  return payload as T
}

export function getDailyReportMe(signal: AbortSignal): Promise<ReportMeState> {
  return requestDailyReportApi<ReportMeState>('/me', signal)
}

export async function updateDailyReportProfile(
  displayName: string,
  signal: AbortSignal
): Promise<ReportProfile> {
  const res = await requestDailyReportApi<{ profile: ReportProfile }>('/profile', signal, {
    displayName,
  })
  return res.profile
}

export async function searchReportUser(
  query: string,
  signal: AbortSignal
): Promise<{ found: false } | { found: true; user: SearchedReportUser }> {
  return requestDailyReportApi<{ found: false } | { found: true; user: SearchedReportUser }>(
    '/search',
    signal,
    { query }
  )
}

export async function shareDailyReport(
  payload: {
    report: DailyReport
    recipientShareId?: string
    enableAutoSync?: boolean
    syncToAll?: boolean
  },
  signal: AbortSignal
): Promise<{ snapshotId: string; deliveredCount: number; autoSyncRecipients: AutoSyncRecipient[] }> {
  return requestDailyReportApi('/share', signal, payload)
}

export async function updateAutoSyncRecipient(
  action: 'add' | 'remove',
  shareId: string,
  signal: AbortSignal
): Promise<AutoSyncRecipient[]> {
  const res = await requestDailyReportApi<{ autoSyncRecipients: AutoSyncRecipient[] }>(
    '/auto-sync',
    signal,
    { action, shareId }
  )
  return res.autoSyncRecipients
}

export function fetchReportInbox(signal: AbortSignal, before?: number): Promise<ReceivedInboxPage> {
  const suffix = before !== undefined ? `/inbox?before=${encodeURIComponent(String(before))}` : '/inbox'
  return requestDailyReportApi<ReceivedInboxPage>(suffix, signal)
}

export function fetchReceivedReport(id: string, signal: AbortSignal): Promise<ReceivedReportDetail> {
  return requestDailyReportApi<ReceivedReportDetail>(`/inbox/${encodeURIComponent(id)}`, signal)
}
