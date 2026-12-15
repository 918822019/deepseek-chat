import { getAccountSessionHeaders, setAccountAdmin } from './appAuth.js'
import { isWindowsDesktop } from './desktopBridge.js'
import type { PublishKind, PublishVisibility } from './remotePublish.js'

const DEFAULT_CF_ORIGIN = 'https://deepseek-chat.cipherchat1.dpdns.org'

export type AdminDays = 7 | 14 | 30

export type AdminSeriesPoint = {
  day: string
  dau: number
  emailSent: number
  loginSuccess: number
  loginRegister: number
  nvidiaChat: number
  nvidiaParse: number
  zlibraryReq: number
  publishCreate: number
  publishView: number
  reportShare: number
}

export type AdminOverview = {
  generatedAt: number
  days: AdminDays
  accounts: {
    totalUsers: number
    activeSessions: number
    activeUsers: number
    pendingChallenges: number
    newUsers7d: number
    adminCount: number
    envAdminCount: number
    mailProvider: 'resend' | 'qq-smtp'
    emailQuota: {
      dailyUsed: number
      dailyLimit: number
      monthlyUsed: number
      monthlyLimit: number
      pausedUntil: number | null
    }
  }
  publications: {
    total: number
    active: number
    expired: number
    publicCount: number
    passcodeCount: number
    totalViews: number
    totalBytes: number
    byKind: Record<PublishKind, number>
  }
  reports: {
    totalSnapshots: number
    uniqueAuthors: number
    totalDeliveries: number
    directDeliveries: number
    syncDeliveries: number
    uniqueReaders: number
    autoSyncPairs: number
    totalBytes: number
  }
  activity: {
    dauToday: number
    wau7d: number
    mau30d: number
    totals: {
      loginSuccess: number
      loginRegister: number
      emailSent: number
      nvidiaChat: number
      nvidiaParse: number
      zlibraryReq: number
      publishCreate: number
      publishView: number
      reportShare: number
    }
    series: AdminSeriesPoint[]
  }
  zlibrary: {
    configured: boolean
    boundAccounts: number
    truncated: boolean
  }
}

export type AdminUserItem = {
  shareId: string
  displayName: string
  isAdmin: boolean
  adminSource: 'env' | 'db' | null
  activeSessions: number
  recoveryCodesRemaining: number
  createdAt: number | null
  lastLoginAt: number | null
  loginCount: number
  isSelf: boolean
}

export type AdminUsersPage = {
  total: number
  users: AdminUserItem[]
}

export type AdminPublicationItem = {
  slug: string
  kind: PublishKind
  title: string
  summary: string
  visibility: PublishVisibility
  expiresAt: number | null
  createdAt: number
  updatedAt: number
  views: number
  size: number
  sourceRef: string
  ownerShareId: string
  ownerName: string
  url: string
}

export type AdminPublicationsPage = {
  total: number
  items: AdminPublicationItem[]
}

export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
    this.name = 'AdminApiError'
  }
}

function adminBaseUrl(): string {
  return isWindowsDesktop() ? `${DEFAULT_CF_ORIGIN}/api/admin` : '/api/admin'
}

async function requestAdmin<T>(
  subPath: string,
  options: {
    method?: 'GET' | 'POST' | 'DELETE'
    body?: object
    signal?: AbortSignal
  } = {}
): Promise<T> {
  const { method = 'GET', body, signal } = options
  const headers = getAccountSessionHeaders(
    body !== undefined ? { 'Content-Type': 'application/json' } : {}
  )
  const timeout = AbortSignal.timeout(15_000)
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout

  const response = await fetch(`${adminBaseUrl()}${subPath}`, {
    method,
    cache: 'no-store',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: combinedSignal,
  })

  const contentType = response.headers.get('Content-Type') ?? ''
  if (contentType.includes('text/html')) {
    throw new AdminApiError(503, 'Admin service unavailable')
  }
  const payload = (await response.json().catch(() => null)) as
    | ({ ok?: boolean; error?: string } & Record<string, unknown>)
    | null

  if (response.status === 403) {
    setAccountAdmin(false)
  }
  if (!response.ok || !payload?.ok) {
    throw new AdminApiError(
      response.status,
      typeof payload?.error === 'string' && payload.error ? payload.error : `HTTP ${response.status}`
    )
  }
  return payload as unknown as T
}

export function fetchAdminOverview(days: AdminDays, signal?: AbortSignal): Promise<AdminOverview> {
  return requestAdmin<AdminOverview>(`/overview?days=${days}`, { signal })
}

export function fetchAdminUsers(
  params: { q?: string; limit?: number; offset?: number },
  signal?: AbortSignal
): Promise<AdminUsersPage> {
  const query = new URLSearchParams()
  if (params.q) {
    query.set('q', params.q)
  }
  if (params.limit) {
    query.set('limit', String(params.limit))
  }
  if (params.offset) {
    query.set('offset', String(params.offset))
  }
  const qs = query.toString()
  return requestAdmin<AdminUsersPage>(`/users${qs ? `?${qs}` : ''}`, { signal })
}

export function updateAdminRole(
  action: 'grant' | 'revoke',
  target: string,
  signal?: AbortSignal
): Promise<{ ok: true; user: Pick<AdminUserItem, 'shareId' | 'displayName' | 'isAdmin' | 'adminSource'> }> {
  return requestAdmin('/roles', {
    method: 'POST',
    body: { action, target },
    signal,
  })
}

export function revokeUserSessions(
  shareId: string,
  signal?: AbortSignal
): Promise<{ ok: true; revokedCount: number }> {
  return requestAdmin('/users/revoke-sessions', {
    method: 'POST',
    body: { shareId },
    signal,
  })
}

export function fetchAdminPublications(
  params: { kind?: PublishKind | ''; q?: string; limit?: number; offset?: number },
  signal?: AbortSignal
): Promise<AdminPublicationsPage> {
  const query = new URLSearchParams()
  if (params.kind) {
    query.set('kind', params.kind)
  }
  if (params.q) {
    query.set('q', params.q)
  }
  if (params.limit) {
    query.set('limit', String(params.limit))
  }
  if (params.offset) {
    query.set('offset', String(params.offset))
  }
  const qs = query.toString()
  return requestAdmin<AdminPublicationsPage>(`/publications${qs ? `?${qs}` : ''}`, { signal })
}

export function deleteAdminPublication(slug: string, signal?: AbortSignal): Promise<{ ok: true }> {
  return requestAdmin(`/publications/${encodeURIComponent(slug)}`, {
    method: 'DELETE',
    signal,
  })
}

export type AdminLogLevel = 'error' | 'warn'

export type AdminLogItem = {
  id: number
  /** 最近几次上报的日志编号（L-XXXXXXXX） */
  logIds: string[]
  level: AdminLogLevel
  source: string
  message: string
  stack: string
  context: Record<string, string | number | boolean>
  page: string
  platform: 'web' | 'windows' | 'mac' | 'android' | 'server'
  version: string
  count: number
  firstSeen: number
  lastSeen: number
  userShareId: string
  userName: string
}

export type AdminLogsPage = {
  total: number
  stats: { error24h: number; warn24h: number }
  items: AdminLogItem[]
}

export function fetchAdminLogs(
  params: { level?: AdminLogLevel | ''; platform?: string; q?: string; limit?: number; offset?: number },
  signal?: AbortSignal
): Promise<AdminLogsPage> {
  const query = new URLSearchParams()
  if (params.level) {
    query.set('level', params.level)
  }
  if (params.platform) {
    query.set('platform', params.platform)
  }
  if (params.q) {
    query.set('q', params.q)
  }
  if (params.limit) {
    query.set('limit', String(params.limit))
  }
  if (params.offset) {
    query.set('offset', String(params.offset))
  }
  const qs = query.toString()
  return requestAdmin<AdminLogsPage>(`/logs${qs ? `?${qs}` : ''}`, { signal })
}

export function clearAdminLogs(signal?: AbortSignal): Promise<{ ok: true }> {
  return requestAdmin('/logs', { method: 'DELETE', signal })
}