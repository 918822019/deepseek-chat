import {
  generateLogId,
  logFingerprint,
  redactText,
  redactUrl,
  sanitizeContext,
  type LogEntry,
  type LogLevel,
  type LogPlatform,
} from '../../proxy/log-redact.mjs'
import { getAccountSessionHeaders } from './appAuth.js'
import { getDesktopBridge, isMacDesktop, isWindowsDesktop } from './desktopBridge.js'

/**
 * 前端日志上报：只收集错误 / 警告，上报前脱敏，服务端会再脱敏一次。
 * 用户可在「设置」里关闭；关闭后不排队、不发送。
 */

const ENABLED_KEY = 'deepseek-chat:log-report:v1'
const LAST_ID_KEY = 'deepseek-chat:last-log-id:v1'
const DEFAULT_CF_ORIGIN = 'https://deepseek-chat.cipherchat1.dpdns.org'
const FLUSH_DELAY_MS = 4_000
const BATCH_SIZE = 20
const MAX_QUEUE = 50
const MAX_PER_SESSION = 100
const DEDUPE_WINDOW_MS = 60_000
const BACKOFF_MS = 60_000

type ReportContext = Record<string, unknown>

let queue: LogEntry[] = []
let timer: ReturnType<typeof setTimeout> | undefined
let version = ''
let accepted = 0
let paused = false
let backoffUntil = 0
let flushing = false
let initialized = false
const recent = new Map<string, { at: number; id: string }>()

type LastLog = { id: string; at: number }

/** 最近一次上报的日志编号；持久化，重启后仍可在设置里找到。 */
export function getLastLog(): LastLog | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(LAST_ID_KEY) ?? 'null') as Partial<LastLog> | null
    return parsed && typeof parsed.id === 'string' && typeof parsed.at === 'number'
      ? { id: parsed.id, at: parsed.at }
      : null
  } catch {
    return null
  }
}

/** 刚刚发生的错误对应的编号，用于附在界面错误提示后面。 */
export function getRecentLogId(maxAgeMs = 120_000): string {
  const last = getLastLog()
  return last && Date.now() - last.at <= maxAgeMs ? last.id : ''
}

/** 没能送达服务端的批次，其编号不能再展示给用户（否则后台查不到）。 */
function forgetUndelivered(batch: LogEntry[]) {
  const last = getLastLog()
  if (last && batch.some((entry) => entry.id === last.id)) {
    try {
      localStorage.removeItem(LAST_ID_KEY)
    } catch {
      // 忽略
    }
  }
}

function rememberLog(id: string, at: number) {
  try {
    localStorage.setItem(LAST_ID_KEY, JSON.stringify({ id, at }))
  } catch {
    // 存储不可用时仅少一个「最近编号」展示
  }
}

export function isLogReportingEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) !== 'off'
  } catch {
    return true
  }
}

export function setLogReportingEnabled(enabled: boolean): void {
  try {
    if (enabled) {
      localStorage.removeItem(ENABLED_KEY)
    } else {
      localStorage.setItem(ENABLED_KEY, 'off')
    }
  } catch {
    // 存储不可用时仅对本次会话生效
  }
  if (!enabled) {
    queue = []
  }
}

const detectPlatform = (): LogPlatform => {
  if (isWindowsDesktop()) {
    return 'windows'
  }
  if (isMacDesktop()) {
    return 'mac'
  }
  const capacitor = (window as Window & { Capacitor?: { getPlatform?: () => string } }).Capacitor
  return capacitor?.getPlatform?.() === 'android' ? 'android' : 'web'
}

const endpoint = () => (getDesktopBridge() ? `${DEFAULT_CF_ORIGIN}/api/logs` : '/api/logs')

const isAbortError = (error: unknown) =>
  error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && error.name === 'AbortError'

function scheduleFlush(delay = FLUSH_DELAY_MS) {
  if (timer !== undefined || paused) {
    return
  }
  timer = setTimeout(() => {
    timer = undefined
    void flushLogs()
  }, delay)
}

export function reportLog(
  level: LogLevel,
  source: string,
  error: unknown,
  context: ReportContext = {}
): string {
  try {
    if (paused || accepted >= MAX_PER_SESSION || !isLogReportingEnabled() || isAbortError(error)) {
      return ''
    }
    // 用户离线造成的网络失败不是缺陷，不上报
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return ''
    }
    const isError = error instanceof Error
    const message = isError ? `${error.name}: ${error.message}` : String(error ?? '')
    const entry: LogEntry = {
      id: generateLogId(),
      level,
      source,
      message: redactText(message),
      stack: isError ? redactText(error.stack, 2000) : '',
      context: sanitizeContext(context),
      page: redactUrl(location.href),
      platform: detectPlatform(),
      version,
      at: Date.now(),
    }
    if (!entry.message.trim()) {
      return ''
    }
    const fingerprint = logFingerprint(entry)
    const now = Date.now()
    const last = recent.get(fingerprint)
    if (last && now - last.at < DEDUPE_WINDOW_MS) {
      // 重复错误复用同一个编号：它已经在服务端，后台能查到
      rememberLog(last.id, now)
      return last.id
    }
    recent.set(fingerprint, { at: now, id: entry.id })
    if (recent.size > 200) {
      recent.clear()
    }
    accepted += 1
    queue.push(entry)
    if (queue.length > MAX_QUEUE) {
      queue.splice(0, queue.length - MAX_QUEUE)
    }
    rememberLog(entry.id, now)
    scheduleFlush()
    return entry.id
  } catch {
    // 日志系统自身绝不能影响业务
    return ''
  }
}

export const logError = (source: string, error: unknown, context?: ReportContext) =>
  reportLog('error', source, error, context)

export const logWarn = (source: string, error: unknown, context?: ReportContext) =>
  reportLog('warn', source, error, context)

export async function flushLogs(): Promise<void> {
  if (flushing || paused || !queue.length || !isLogReportingEnabled()) {
    return
  }
  if (Date.now() < backoffUntil) {
    scheduleFlush(backoffUntil - Date.now())
    return
  }
  flushing = true
  const batch = queue.splice(0, BATCH_SIZE)
  try {
    const response = await fetch(endpoint(), {
      method: 'POST',
      keepalive: true,
      credentials: 'same-origin',
      headers: getAccountSessionHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ entries: batch }),
    })
    if (response.status === 429) {
      backoffUntil = Date.now() + BACKOFF_MS
      forgetUndelivered(batch)
    } else if (!response.ok) {
      forgetUndelivered(batch)
      // 本地开发或旧版服务端没有该接口：本次会话不再尝试
      paused = true
      queue = []
    }
  } catch {
    backoffUntil = Date.now() + BACKOFF_MS
    forgetUndelivered(batch)
  } finally {
    flushing = false
    if (queue.length && !paused) {
      scheduleFlush()
    }
  }
}

/** 包装 fetch：网络层失败与 5xx 自动上报，行为对调用方完全透明。 */
export async function loggedFetch(
  source: string,
  input: string,
  init?: RequestInit
): Promise<Response> {
  let response: Response
  try {
    response = await fetch(input, init)
  } catch (error) {
    if (!init?.signal?.aborted) {
      logError(source, error, {
        phase: 'network',
        method: init?.method ?? 'GET',
        url: redactUrl(input),
      })
    }
    throw error
  }
  if (response.status >= 500) {
    const detail = await response
      .clone()
      .text()
      .catch(() => '')
    logError(source, new Error(`HTTP ${response.status}`), {
      phase: 'http',
      status: response.status,
      method: init?.method ?? 'GET',
      url: redactUrl(input),
      detail: redactText(detail, 160),
    })
  }
  return response
}

const IGNORED_WINDOW_ERRORS = [/ResizeObserver loop/i, /^Script error\.?$/i]

export function initLogReporter(options: { version?: string } = {}): void {
  version = options.version ?? version
  if (initialized) {
    return
  }
  initialized = true

  window.addEventListener('error', (event) => {
    const text = event.error instanceof Error ? event.error.message : event.message
    if (IGNORED_WINDOW_ERRORS.some((pattern) => pattern.test(text ?? ''))) {
      return
    }
    logError('window.error', event.error ?? event.message, {
      file: redactUrl(event.filename),
      line: event.lineno,
      column: event.colno,
    })
  })
  window.addEventListener('unhandledrejection', (event) => {
    logError('window.unhandledrejection', event.reason)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void flushLogs()
    }
  })
  window.addEventListener('pagehide', () => void flushLogs())
}
