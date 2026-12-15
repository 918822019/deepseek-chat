export type LogLevel = 'error' | 'warn'
export type LogPlatform = 'web' | 'windows' | 'mac' | 'android' | 'server'
export type LogContext = Record<string, string | number | boolean>

export type LogEntry = {
  /** 形如 L-7K2P9XQF；缺省或非法时为空串，由接收端补发 */
  id: string
  level: LogLevel
  source: string
  message: string
  stack: string
  context: LogContext
  page: string
  platform: LogPlatform
  version: string
  at: number
}

export const LOG_LEVELS: readonly LogLevel[]
export const MAX_LOG_MESSAGE: number
export const MAX_LOG_STACK: number
export const MAX_LOG_CONTEXT_KEYS: number
export const MAX_LOG_CONTEXT_VALUE: number

export const LOG_ID_RE: RegExp
export function generateLogId(): string
export function normalizeLogId(value: unknown): string
export function redactText(value: unknown, max?: number): string
export function redactUrl(value: unknown): string
export function sanitizeContext(context: unknown): LogContext
export function sanitizeLogEntry(raw: unknown): LogEntry | null
export function logFingerprint(entry: Pick<LogEntry, 'source' | 'level' | 'message'>): string
