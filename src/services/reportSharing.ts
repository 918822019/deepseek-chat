import type { DailyReport } from '../../proxy/history/report-page.mjs'
import { CloudHistoryError } from './cloudHistory.js'

export const reportEndpoint = __HISTORY_BASE_URL__ ? __HISTORY_BASE_URL__ + '/reports' : ''
export const isRecipientId = (value: string) => /^[0-9a-f]{32}$/.test(value)

export async function publishReport(
  report: DailyReport,
  recipient: string,
  token: string,
  signal: AbortSignal
) {
  if (!reportEndpoint) {
    throw new CloudHistoryError('reportUnconfigured')
  }
  const result = await fetch(reportEndpoint, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient, report }),
    signal,
  })
  if (result.status === 401) {
    throw new CloudHistoryError('cloudHistoryInvalidKey')
  }
  if (result.status === 413) {
    throw new CloudHistoryError('reportTooLarge')
  }
  if (!result.ok) {
    throw new CloudHistoryError('reportPublishFailed')
  }
  const { id } = await result.json()
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) {
    throw new CloudHistoryError('reportPublishFailed')
  }
  return new URL(reportEndpoint + '/' + id, window.location.href).href
}
