import { getDesktopBridge } from './desktopBridge.js'

type AuthResult = {
  ok: boolean
  enabled?: boolean
  authenticated?: boolean
  token?: string
  challenge?: string
  setupKey?: string
  recoveryCodes?: string[]
  error?: string
  errorCode?: string
}

const endpoint = '/api/app-auth/'
const DEFAULT_CF_ORIGIN = 'https://deepseek-chat.cipherchat1.dpdns.org'
let volatileSession: string | undefined
const SESSION_STORAGE_KEY = 'deepseek-chat:account-session:v1'

export function getStoredAccountSession(): string {
  if (volatileSession !== undefined) {
    return volatileSession
  }
  try {
    return localStorage.getItem(SESSION_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

function setStoredAccountSession(token: string): void {
  try {
    if (token) {
      localStorage.setItem(SESSION_STORAGE_KEY, token)
    } else {
      localStorage.removeItem(SESSION_STORAGE_KEY)
    }
    volatileSession = undefined
  } catch {
    volatileSession = token
  }
}

export function getAccountSessionHeaders(extra: Record<string, string> = {}): Record<string, string> {
  if (!getDesktopBridge()) {
    return extra
  }
  const token = getStoredAccountSession()
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra
}

function resolveAuthUrl(action: string): string {
  if (!getDesktopBridge()) {
    return endpoint + action
  }
  return `${DEFAULT_CF_ORIGIN}${endpoint}${action}`
}

export class AccountAuthError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message)
  }
}

export async function getAccountAuthStatus(): Promise<'legacy' | 'signed-in' | 'signed-out'> {
  const token = getStoredAccountSession()
  const response = await fetch(resolveAuthUrl('status'), {
    cache: 'no-store',
    headers: getAccountSessionHeaders(),
    signal: AbortSignal.timeout(8000),
  })
  // Static and self-hosted versions may not route the Cloudflare account API.
  if (
    response.status === 404 ||
    (response.ok && response.headers.get('Content-Type')?.includes('text/html'))
  ) {
    return 'legacy'
  }
  const result = (await response.json()) as AuthResult
  if (!response.ok || !result?.ok) {
    throw new Error(result?.error || 'Login service unavailable')
  }
  if (!result.enabled) {
    return 'legacy'
  }
  if (getDesktopBridge() && token !== getStoredAccountSession()) {
    return getAccountAuthStatus()
  }
  if (!result.authenticated && getDesktopBridge()) {
    setStoredAccountSession('')
  }
  return result.authenticated ? 'signed-in' : 'signed-out'
}

type AuthAction = 'email/send' | 'email/verify' | 'totp/verify' | 'totp/recover' | 'logout'

export async function requestAccountAuth(action: AuthAction, body: Record<string, string> = {}) {
  const response = await fetch(resolveAuthUrl(action), {
    method: 'POST',
    headers: getAccountSessionHeaders({ 'Content-Type': 'application/json' }),
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify(body),
  })
  const result = (await response.json().catch(() => null)) as AuthResult | null
  if (!response.ok || !result?.ok) {
    throw new AccountAuthError(result?.error || `HTTP ${response.status}`, result?.errorCode)
  }
  if (action === 'totp/verify' && getDesktopBridge() && result.token) {
    setStoredAccountSession(result.token)
  } else if (action === 'logout') {
    setStoredAccountSession('')
  }
  return result
}
