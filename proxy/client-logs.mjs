import { generateLogId, logFingerprint, normalizeLogId, sanitizeLogEntry } from './log-redact.mjs'

export const CLIENT_LOGS_PATH = '/api/logs'

const DESKTOP_ORIGIN = 'https://desktop.chat-demo.localhost'
const MAX_BODY_BYTES = 24 * 1024
const MAX_ENTRIES_PER_REQUEST = 20
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000
const MAX_ROWS = 3000
const MAX_EVENTS = 20000
const RATE_PER_MINUTE = 60
const SERVER_RATE_PER_MINUTE = 120
const DAY_MS = 24 * 60 * 60 * 1000

const LOOPBACK_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/

export const isClientLogsPath = (pathname) => pathname === CLIENT_LOGS_PATH

function jsonReply(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function escapeLike(value) {
  return value.replace(/[%_\\]/g, '\\$&')
}

function logsStub(env) {
  return env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('logs'))
}

/**
 * 客户端日志上报入口（POST /api/logs）。
 * 匿名也可上报（登录失败本身就是要排查的问题）；已登录时才关联账号。
 */
export async function handleClientLogsApi(request, env, { accountId = '' } = {}) {
  const url = new URL(request.url)
  const origin = request.headers.get('Origin')
  // 桌面端：Windows 使用专用 origin，macOS 客户端从本机回环地址提供页面。
  // 该接口只写入脱敏后的日志且有限流，因此放行回环来源；管理等其他接口不受影响。
  const desktop = origin === DESKTOP_ORIGIN || (origin !== null && LOOPBACK_ORIGIN.test(origin))
  if (
    !desktop &&
    ((origin && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site')
  ) {
    return jsonReply({ ok: false, error: '请求来源无效。' }, 403, { Vary: 'Origin' })
  }
  const cors = { 'Access-Control-Allow-Origin': origin || url.origin, Vary: 'Origin' }
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '600',
      },
    })
  }
  if (request.method !== 'POST') return jsonReply({ ok: false, error: '请求不存在。' }, 405, cors)
  if (!env.APP_AUTH_STORE) return jsonReply({ ok: false, error: '日志服务暂不可用。' }, 503, cors)

  const declared = Number(request.headers.get('Content-Length'))
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return jsonReply({ ok: false, error: '请求过大。' }, 413, cors)
  }
  let payload
  try {
    const text = await request.text()
    if (text.length > MAX_BODY_BYTES) return jsonReply({ ok: false, error: '请求过大。' }, 413, cors)
    payload = JSON.parse(text)
  } catch {
    return jsonReply({ ok: false, error: '请求格式无效。' }, 400, cors)
  }
  const rawEntries = Array.isArray(payload?.entries) ? payload.entries.slice(0, MAX_ENTRIES_PER_REQUEST) : []
  const entries = rawEntries.map(sanitizeLogEntry).filter(Boolean)
  if (!entries.length) return jsonReply({ ok: false, error: '没有有效的日志。' }, 400, cors)

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
  try {
    const response = await logsStub(env).fetch('https://logs.internal/__logs/ingest', {
      method: 'POST',
      body: JSON.stringify({
        entries,
        accountId: typeof accountId === 'string' ? accountId : '',
        bucket: (await sha256Hex(ip)).slice(0, 16),
        limit: RATE_PER_MINUTE,
      }),
    })
    const data = await response.json().catch(() => ({ ok: false }))
    return jsonReply(data, response.status, cors)
  } catch {
    return jsonReply({ ok: false, error: '日志服务暂不可用。' }, 503, cors)
  }
}

/** Worker 自身的异常/5xx 也进同一张表（平台 server），不阻塞请求。 */
export function recordServerLog(env, ctx, { level = 'error', source, message, error, context } = {}) {
  if (!env?.APP_AUTH_STORE) return
  const entry = sanitizeLogEntry({
    level,
    source,
    message: message || (error instanceof Error ? error.message : String(error ?? '')),
    stack: error instanceof Error ? error.stack : '',
    context,
    platform: 'server',
  })
  if (!entry) return
  const work = Promise.resolve()
    .then(() =>
      logsStub(env).fetch('https://logs.internal/__logs/ingest', {
        method: 'POST',
        body: JSON.stringify({ entries: [entry], accountId: '', bucket: 'server', limit: SERVER_RATE_PER_MINUTE }),
      })
    )
    .catch(() => {})
  if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(work)
}

function ensureLogTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS client_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fingerprint TEXT NOT NULL,
      level TEXT NOT NULL,
      source TEXT NOT NULL,
      message TEXT NOT NULL,
      stack TEXT NOT NULL DEFAULT '',
      context TEXT NOT NULL DEFAULT '{}',
      page TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT '',
      account_id TEXT NOT NULL DEFAULT '',
      count INTEGER NOT NULL DEFAULT 1,
      first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS client_logs_merge ON client_logs (fingerprint, platform, version);
    CREATE INDEX IF NOT EXISTS client_logs_recent ON client_logs (last_seen);
    CREATE TABLE IF NOT EXISTS client_log_events (
      log_id TEXT PRIMARY KEY,
      row_id INTEGER NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS client_log_events_row ON client_log_events (row_id);
    CREATE TABLE IF NOT EXISTS client_log_rate (
      bucket TEXT NOT NULL,
      minute INTEGER NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (bucket, minute)
    ) WITHOUT ROWID;
  `)
}

export async function handleClientLogsStoreRequest(db, storage, request) {
  ensureLogTables(db)
  const { pathname } = new URL(request.url)
  const body = await request.json().catch(() => ({}))
  const now = Date.now()

  if (pathname === '/__logs/ingest') {
    const entries = (Array.isArray(body.entries) ? body.entries : [])
      .map(sanitizeLogEntry)
      .filter(Boolean)
      .slice(0, MAX_ENTRIES_PER_REQUEST)
    const bucket = typeof body.bucket === 'string' ? body.bucket.slice(0, 32) : ''
    const limit = Number.isFinite(body.limit) ? Math.min(Math.max(body.limit, 1), 600) : RATE_PER_MINUTE
    const accountId = typeof body.accountId === 'string' && /^[a-f0-9]{64}$/.test(body.accountId) ? body.accountId : ''
    const minute = Math.floor(now / 60000)

    const used = Number(
      db
        .exec('SELECT count FROM client_log_rate WHERE bucket = ? AND minute = ?', bucket, minute)
        .toArray()[0]?.count ?? 0
    )
    const accepted = entries.slice(0, Math.max(0, limit - used))
    if (!accepted.length) return jsonReply({ ok: false, error: '上报过于频繁。' }, 429)

    const ids = []
    storage.transactionSync(() => {
      for (const entry of accepted) {
        db.exec(
          `INSERT INTO client_logs
             (fingerprint, level, source, message, stack, context, page, platform, version, account_id, count, first_seen, last_seen)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
           ON CONFLICT (fingerprint, platform, version) DO UPDATE SET
             count = client_logs.count + 1,
             last_seen = excluded.last_seen,
             level = excluded.level,
             stack = excluded.stack,
             context = excluded.context,
             page = excluded.page,
             account_id = CASE WHEN excluded.account_id != '' THEN excluded.account_id ELSE client_logs.account_id END`,
          logFingerprint(entry),
          entry.level,
          entry.source,
          entry.message,
          entry.stack,
          JSON.stringify(entry.context),
          entry.page,
          entry.platform,
          entry.version,
          accountId,
          now,
          now
        )
        // 每次上报都有独立编号；合并后的行可通过任意一个编号找到
        const rowId = Number(
          db
            .exec(
              'SELECT id FROM client_logs WHERE fingerprint = ? AND platform = ? AND version = ?',
              logFingerprint(entry),
              entry.platform,
              entry.version
            )
            .toArray()[0]?.id
        )
        let logId = entry.id || generateLogId()
        const taken = db.exec('SELECT 1 AS hit FROM client_log_events WHERE log_id = ?', logId).toArray()
        if (taken.length) logId = generateLogId()
        db.exec('INSERT OR IGNORE INTO client_log_events (log_id, row_id, at) VALUES (?, ?, ?)', logId, rowId, now)
        ids.push(logId)
      }
      db.exec(
        `INSERT INTO client_log_rate (bucket, minute, count) VALUES (?, ?, ?)
         ON CONFLICT (bucket, minute) DO UPDATE SET count = client_log_rate.count + excluded.count`,
        bucket,
        minute,
        accepted.length
      )
      db.exec('DELETE FROM client_log_rate WHERE minute < ?', minute - 5)
      db.exec('DELETE FROM client_logs WHERE last_seen < ?', now - RETENTION_MS)
      db.exec('DELETE FROM client_log_events WHERE at < ?', now - RETENTION_MS)
      db.exec(
        'DELETE FROM client_log_events WHERE rowid IN (SELECT rowid FROM client_log_events ORDER BY at DESC LIMIT -1 OFFSET ?)',
        MAX_EVENTS
      )
      db.exec(
        'DELETE FROM client_logs WHERE id IN (SELECT id FROM client_logs ORDER BY last_seen DESC LIMIT -1 OFFSET ?)',
        MAX_ROWS
      )
      db.exec('DELETE FROM client_log_events WHERE row_id NOT IN (SELECT id FROM client_logs)')
    })
    return jsonReply({ ok: true, accepted: accepted.length, ids }, 202)
  }

  if (pathname === '/__logs/list') {
    const level = body.level === 'error' || body.level === 'warn' ? body.level : ''
    const platform = typeof body.platform === 'string' ? body.platform : ''
    const q = typeof body.q === 'string' ? body.q.trim().slice(0, 80) : ''
    const limit = Math.min(Math.max(Number(body.limit) || 30, 1), 100)
    const offset = Math.max(Number(body.offset) || 0, 0)

    const where = []
    const args = []
    if (level) {
      where.push('level = ?')
      args.push(level)
    }
    if (platform) {
      where.push('platform = ?')
      args.push(platform)
    }
    const searchedId = normalizeLogId(q)
    if (searchedId) {
      where.push('id IN (SELECT row_id FROM client_log_events WHERE log_id = ?)')
      args.push(searchedId)
    } else if (q) {
      where.push("(message LIKE ? ESCAPE '\\' OR source LIKE ? ESCAPE '\\')")
      const like = `%${escapeLike(q)}%`
      args.push(like, like)
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''

    const total = Number(
      db.exec(`SELECT count(*) AS total FROM client_logs ${clause}`, ...args).toArray()[0]?.total ?? 0
    )
    const rows = db
      .exec(
        `SELECT id, level, source, message, stack, context, page, platform, version, account_id,
                count, first_seen, last_seen
         FROM client_logs ${clause} ORDER BY last_seen DESC, id DESC LIMIT ? OFFSET ?`,
        ...args,
        limit,
        offset
      )
      .toArray()
    const statRows = db
      .exec(
        'SELECT level, sum(count) AS total FROM client_logs WHERE last_seen >= ? GROUP BY level',
        now - DAY_MS
      )
      .toArray()
    const stats = { error24h: 0, warn24h: 0 }
    for (const row of statRows) {
      if (row.level === 'error') stats.error24h = Number(row.total ?? 0)
      if (row.level === 'warn') stats.warn24h = Number(row.total ?? 0)
    }
    return jsonReply({
      ok: true,
      total,
      stats,
      items: rows.map((row) => {
        let context = {}
        try {
          context = JSON.parse(row.context)
        } catch {
          // 脏数据按空上下文展示
        }
        const logIds = db
          .exec('SELECT log_id FROM client_log_events WHERE row_id = ? ORDER BY at DESC LIMIT 5', row.id)
          .toArray()
          .map((event) => event.log_id)
        return {
          id: Number(row.id),
          logIds,
          level: row.level,
          source: row.source,
          message: row.message,
          stack: row.stack,
          context,
          page: row.page,
          platform: row.platform,
          version: row.version,
          accountId: row.account_id,
          count: Number(row.count),
          firstSeen: Number(row.first_seen),
          lastSeen: Number(row.last_seen),
        }
      }),
    })
  }

  if (pathname === '/__logs/clear') {
    db.exec('DELETE FROM client_logs')
    db.exec('DELETE FROM client_log_events')
    return jsonReply({ ok: true })
  }

  return jsonReply({ ok: false, error: '请求不存在。' }, 404)
}
