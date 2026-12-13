import { validReport, type DailyReport } from '../../proxy/history/report-page.mjs'
import { create } from 'zustand'
import { CloudHistoryError } from './cloudHistory.js'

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
export type InboxPage = {
  reports: Array<{ id: string; author: string; day: string; published: number }>
  next: number | null
}

export async function signInToReports(token: string, signal: AbortSignal): Promise<ReportAccount> {
  const response = await request('/account/session', token, signal)
  const session = await response.json()
  if (
    typeof session.id !== 'string' ||
    !isRecipientId(session.id) ||
    typeof session.token !== 'string' ||
    !/^r1\.[a-f0-9]{32}\.\d{10}\.[a-f0-9]{64}$/.test(session.token) ||
    !Number.isInteger(session.maxAge) ||
    session.maxAge <= 0 ||
    session.maxAge > 8 * 60 * 60
  ) {
    throw new CloudHistoryError('reportLookupFailed')
  }
  return session
}

export async function publishReport(report: DailyReport, token: string, signal: AbortSignal) {
  await request('/shared', token, signal, { report })
}

export async function reportGrants(
  token: string,
  signal: AbortSignal,
  action: 'list' | 'add' | 'remove' = 'list',
  reader?: string
): Promise<string[]> {
  return (await request('/grants', token, signal, { action, reader })).json()
}

export async function reportInbox(
  token: string,
  signal: AbortSignal,
  before?: number
): Promise<InboxPage> {
  return (await request('/inbox', token, signal, { before })).json()
}

export async function readSharedReport(id: string, token: string, signal: AbortSignal) {
  const response = await request('/inbox/' + id, token, signal)
  const report: unknown = await response.json()
  if (!validReport(report)) {
    throw new CloudHistoryError('reportOperationFailed')
  }
  return report
}

async function request(path: string, token: string, signal: AbortSignal, body?: object) {
  if (!reportEndpoint) {
    throw new CloudHistoryError('reportUnconfigured')
  }
  const response = await fetch(reportEndpoint + path, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  })
  if (response.status === 401) {
    throw new CloudHistoryError('cloudHistoryInvalidKey')
  }
  if (response.status === 404 && path.startsWith('/inbox/')) {
    throw new CloudHistoryError('reportAccessUnavailable')
  }
  if (response.status === 413) {
    throw new CloudHistoryError('reportTooLarge')
  }
  if (!response.ok) {
    throw new CloudHistoryError('reportOperationFailed')
  }
  return response
}
