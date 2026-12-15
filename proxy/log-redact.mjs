// 日志脱敏与规范化：前端上报前和 Worker 入库前各执行一次（服务端不信任客户端）。
// 只保留排查问题所需的信息：错误文案、堆栈、请求的 host+path，不保留凭据、邮箱、查询串。

export const LOG_LEVELS = ['error', 'warn']
// 日志编号：用户在界面上看到、反馈问题时报给开发者，后台可直接按它检索。
// 字符集去掉了易混淆的 0/O/1/I。
export const LOG_ID_RE = /^L-[2-9A-HJ-NP-Z]{8}$/
const LOG_ID_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

export function generateLogId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  let id = 'L-'
  for (const byte of bytes) id += LOG_ID_ALPHABET[byte % LOG_ID_ALPHABET.length]
  return id
}

export function normalizeLogId(value) {
  const id = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return LOG_ID_RE.test(id) ? id : ''
}

export const MAX_LOG_MESSAGE = 500
export const MAX_LOG_STACK = 2000
export const MAX_LOG_CONTEXT_KEYS = 12
export const MAX_LOG_CONTEXT_VALUE = 200

const SENSITIVE_KEY =
  /pass(?:word|wd)?|pwd|token|secret|api[_-]?key|access[_-]?key|authorization|cookie|session|credential|remix_?user(?:id|key)|cf_?token|x-app-key|email|mail/i

const SENSITIVE_PAIR =
  /(pass(?:word|wd)?|pwd|token|secret|api[_-]?key|access[_-]?key|authorization|cookie|set-cookie|session|credential|remix_?user(?:id|key)|cf_?token|x-app-key)(["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s"',;&}]+/gi

/** 去掉文本中的凭据、邮箱、URL 查询串与本机用户名，再截断。 */
export function redactText(value, max = MAX_LOG_MESSAGE) {
  if (value === null || value === undefined) return ''
  let text = typeof value === 'string' ? value : String(value)
  text = text
    .replace(/(https?:\/\/[^\s"'<>?#]+)[?#][^\s"'<>]*/gi, '$1')
    .replace(/Bearer\s+[\w\-.~+/=]+/gi, 'Bearer [redacted]')
    .replace(SENSITIVE_PAIR, '$1$2[redacted]')
    .replace(/\b(?:sk|nvapi|ghp|gho|xox[abp])-?[A-Za-z0-9_-]{12,}/g, '[redacted]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '[email]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[redacted]')
    .replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s]+/gi, '$1[user]')
    .replace(/(\/(?:Users|home)\/)[^/\s]+/g, '$1[user]')
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** 请求地址只保留 origin + path，丢弃查询串、片段与账号信息。 */
export function redactUrl(value) {
  if (typeof value !== 'string' || !value) return ''
  try {
    const url = new URL(value, 'https://placeholder.invalid')
    const origin = url.origin === 'https://placeholder.invalid' ? '' : url.origin
    return redactText(`${origin}${url.pathname}`, 200)
  } catch {
    return redactText(value.split(/[?#]/)[0], 200)
  }
}

/** context 只接受浅层原始值；敏感字段名的值整体替换。 */
export function sanitizeContext(context) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return {}
  const result = {}
  for (const [key, value] of Object.entries(context).slice(0, MAX_LOG_CONTEXT_KEYS)) {
    const safeKey = key.replace(/[^\w.-]/g, '').slice(0, 40)
    if (!safeKey) continue
    if (SENSITIVE_KEY.test(safeKey)) {
      result[safeKey] = '[redacted]'
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      result[safeKey] = value
    } else if (typeof value === 'boolean') {
      result[safeKey] = value
    } else if (typeof value === 'string') {
      result[safeKey] = redactText(value, MAX_LOG_CONTEXT_VALUE)
    }
  }
  return result
}

/** 规范化一条日志；非法输入返回 null。 */
export function sanitizeLogEntry(raw) {
  if (!raw || typeof raw !== 'object') return null
  const level = LOG_LEVELS.includes(raw.level) ? raw.level : null
  const message = redactText(raw.message, MAX_LOG_MESSAGE).trim()
  if (!level || !message) return null
  const source =
    typeof raw.source === 'string' && /^[\w.:-]{1,40}$/.test(raw.source) ? raw.source : 'unknown'
  const at = Number(raw.at)
  return {
    id: normalizeLogId(raw.id),
    level,
    source,
    message,
    stack: redactText(raw.stack, MAX_LOG_STACK),
    context: sanitizeContext(raw.context),
    page: redactUrl(raw.page),
    platform: ['web', 'windows', 'mac', 'android', 'server'].includes(raw.platform)
      ? raw.platform
      : 'web',
    version: typeof raw.version === 'string' ? raw.version.replace(/[^\w.+-]/g, '').slice(0, 24) : '',
    at: Number.isFinite(at) && at > 0 ? at : 0,
  }
}

/** 相同来源 + 相同错误归并为一条（计数递增），数字与长 id 先抹平。 */
export function logFingerprint(entry) {
  const normalized = `${entry.source}|${entry.level}|${entry.message}`
    .replace(/\d+/g, '#')
    .slice(0, 300)
  let hash = 5381
  for (let i = 0; i < normalized.length; i++) {
    hash = ((hash << 5) + hash + normalized.charCodeAt(i)) | 0
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
