import { accountAuthEnabled, resolveAccountSession } from './app-auth.mjs'
import { hmac, sha256 } from './app-auth-crypto.mjs'
import { validReport } from './history/report-page.mjs'
import { recordAnalyticsEvent } from './admin.mjs'

export const REPORT_API_PREFIX = '/api/reports'
export const SHARE_ID_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
export const SHARE_ID_RE = /^[2-9A-HJ-NP-Z]{8}$/
const SNAPSHOT_ID_RE = /^[a-f0-9]{64}$/
const MAX_SHARE_BODY_BYTES = 2 * 1024 * 1024
const MAX_SMALL_BODY_BYTES = 8 * 1024
const CHUNK_SIZE = 256 * 1024
const SEARCH_WINDOW_MS = 5 * 60 * 1000
const SEARCH_MAX_PER_WINDOW = 30
const DESKTOP_ORIGIN = 'https://desktop.chat-demo.localhost'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: false })

export const isDailyReportsPath = (pathname) =>
  pathname === REPORT_API_PREFIX || pathname.startsWith(REPORT_API_PREFIX + '/')

function jsonReply(data, status = 200, corsHeaders = {}) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', ...corsHeaders },
  })
}

function deriveShareId(emailId, attempt = 0) {
  let bits
  if (attempt < 6) {
    const start = attempt * 10
    bits = BigInt('0x' + emailId.slice(start, start + 10))
  } else {
    // Deterministic 40-bit fallback beyond the 6 direct slices of the 256-bit emailId.
    let hi = (0x811c9dc5 ^ attempt) >>> 0
    let lo = (0x9e3779b9 ^ (attempt * 2654435761)) >>> 0
    for (let i = 0; i < emailId.length; i++) {
      const code = emailId.charCodeAt(i)
      hi = Math.imul(hi ^ code, 0x01000193) >>> 0
      lo = Math.imul(lo ^ (code + i), 0x85ebca6b) >>> 0
    }
    bits = ((BigInt(hi) << 8n) | BigInt(lo & 0xff)) & ((1n << 40n) - 1n)
  }
  let out = ''
  for (let i = 0; i < 8; i++) {
    const idx = Number((bits >> BigInt((7 - i) * 5)) & 31n)
    out += SHARE_ID_ALPHABET[idx]
  }
  return out
}

function ensureProfileTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_profiles (
      email_id TEXT PRIMARY KEY,
      share_id TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS report_search_log (
      account_id TEXT NOT NULL,
      searched_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS report_search_log_idx ON report_search_log (account_id, searched_at);
  `)
}

function ensureReportTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS report_snapshots (
      id TEXT PRIMARY KEY,
      author TEXT NOT NULL,
      day TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      chunk_count INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS report_chunks (
      snapshot_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (snapshot_id, chunk_index)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS report_deliveries (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id TEXT NOT NULL,
      author TEXT NOT NULL,
      reader TEXT NOT NULL,
      day TEXT NOT NULL,
      kind TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (snapshot_id, reader)
    );
    CREATE INDEX IF NOT EXISTS report_deliveries_reader ON report_deliveries (reader, seq DESC);
    CREATE TABLE IF NOT EXISTS report_auto_sync (
      author TEXT NOT NULL,
      reader TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (author, reader)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS report_auto_sync_author ON report_auto_sync (author, created_at DESC);
  `)
}

export function ensureUserProfile(db, emailId) {
  ensureProfileTables(db)
  const existing = db
    .exec('SELECT email_id, share_id, display_name FROM user_profiles WHERE email_id = ?', emailId)
    .toArray()[0]
  if (existing) {
    return {
      emailId: existing.email_id,
      shareId: existing.share_id,
      displayName: existing.display_name || '',
    }
  }
  const now = Date.now()
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = deriveShareId(emailId, attempt)
    const taken = db
      .exec('SELECT email_id FROM user_profiles WHERE share_id = ?', candidate)
      .toArray()[0]
    if (taken && taken.email_id !== emailId) {
      continue
    }
    db.exec(
      'INSERT OR IGNORE INTO user_profiles (email_id, share_id, display_name, updated_at) VALUES (?, ?, ?, ?)',
      emailId,
      candidate,
      '',
      now
    )
    const created = db
      .exec('SELECT email_id, share_id, display_name FROM user_profiles WHERE email_id = ?', emailId)
      .toArray()[0]
    if (created) {
      return {
        emailId: created.email_id,
        shareId: created.share_id,
        displayName: created.display_name || '',
      }
    }
  }
  throw new Error('Could not allocate unique share ID.')
}

export function syncAuthenticatorProfiles(db) {
  ensureProfileTables(db)
  try {
    const missing = db
      .exec(
        'SELECT email_id FROM authenticators WHERE email_id != ? AND email_id NOT IN (SELECT email_id FROM user_profiles)',
        ''
      )
      .toArray()
    for (const row of missing) {
      if (typeof row.email_id === 'string' && row.email_id) {
        ensureUserProfile(db, row.email_id)
      }
    }
  } catch {
    // Isolated stores without an authenticators table simply skip syncing.
  }
}

function checkSearchRateLimit(db, storage, accountId, now) {
  ensureProfileTables(db)
  return storage.transactionSync(() => {
    db.exec('DELETE FROM report_search_log WHERE searched_at <= ?', now - SEARCH_WINDOW_MS)
    const row = db
      .exec(
        'SELECT count(*) AS total FROM report_search_log WHERE account_id = ? AND searched_at > ?',
        accountId,
        now - SEARCH_WINDOW_MS
      )
      .toArray()[0]
    if ((row?.total ?? 0) >= SEARCH_MAX_PER_WINDOW) {
      return false
    }
    db.exec('INSERT INTO report_search_log (account_id, searched_at) VALUES (?, ?)', accountId, now)
    return true
  })
}

function listAutoSyncRows(db, author) {
  return db
    .exec('SELECT reader, created_at FROM report_auto_sync WHERE author = ? ORDER BY created_at DESC', author)
    .toArray()
    .map((row) => ({ emailId: row.reader, createdAt: row.created_at }))
}

export async function handleDailyReportsStoreRequest(db, storage, request, secret) {
  const { pathname } = new URL(request.url)
  const body = await request.json()

  switch (pathname) {
    case '/__reports/profile/me': {
      const profile = ensureUserProfile(db, body.accountId)
      return jsonReply({
        ok: true,
        profile: { shareId: profile.shareId, displayName: profile.displayName },
      })
    }
    case '/__reports/profile/update': {
      const rawName = typeof body.displayName === 'string' ? body.displayName.trim() : ''
      if (rawName.length > 24 || /[\x00-\x1f\x7f]/.test(rawName)) {
        return jsonReply({ ok: false, error: '昵称长度不能超过 24 个字符。' }, 400)
      }
      ensureUserProfile(db, body.accountId)
      db.exec(
        'UPDATE user_profiles SET display_name = ?, updated_at = ? WHERE email_id = ?',
        rawName,
        Date.now(),
        body.accountId
      )
      const updated = ensureUserProfile(db, body.accountId)
      return jsonReply({
        ok: true,
        profile: { shareId: updated.shareId, displayName: updated.displayName },
      })
    }
    case '/__reports/profile/search': {
      const query = typeof body.query === 'string' ? body.query.trim() : ''
      if (!query) {
        return jsonReply({ ok: false, error: '请输入对方短 ID 或登录邮箱。' }, 400)
      }
      if (!checkSearchRateLimit(db, storage, body.accountId, Date.now())) {
        return jsonReply({ ok: false, error: '搜索过于频繁，请稍后再试。' }, 429)
      }
      syncAuthenticatorProfiles(db)
      let row
      if (query.includes('@')) {
        const email = query.toLowerCase()
        if (email.length > 254 || /[\x00-\x1f\x7f]/.test(email) || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) {
          return jsonReply({ ok: true, found: false })
        }
        const targetEmailId = await hmac(secret, `email:${email}`)
        row = db
          .exec('SELECT email_id, share_id, display_name FROM user_profiles WHERE email_id = ?', targetEmailId)
          .toArray()[0]
      } else {
        const code = query.toUpperCase().replace(/[\s-]+/g, '')
        if (!SHARE_ID_RE.test(code)) {
          return jsonReply({ ok: true, found: false })
        }
        row = db
          .exec('SELECT email_id, share_id, display_name FROM user_profiles WHERE share_id = ?', code)
          .toArray()[0]
      }
      if (!row) {
        return jsonReply({ ok: true, found: false })
      }
      return jsonReply({
        ok: true,
        found: true,
        emailId: row.email_id,
        shareId: row.share_id,
        displayName: row.display_name || '',
      })
    }
    case '/__reports/profile/resolve-share-id': {
      syncAuthenticatorProfiles(db)
      const code = typeof body.shareId === 'string' ? body.shareId.trim().toUpperCase().replace(/[\s-]+/g, '') : ''
      if (!SHARE_ID_RE.test(code)) {
        return jsonReply({ ok: true, found: false })
      }
      const row = db
        .exec('SELECT email_id, share_id, display_name FROM user_profiles WHERE share_id = ?', code)
        .toArray()[0]
      if (!row) {
        return jsonReply({ ok: true, found: false })
      }
      return jsonReply({
        ok: true,
        found: true,
        emailId: row.email_id,
        shareId: row.share_id,
        displayName: row.display_name || '',
      })
    }
    case '/__reports/profile/batch': {
      syncAuthenticatorProfiles(db)
      const ids = Array.isArray(body.emailIds) ? body.emailIds : []
      const profiles = {}
      for (const emailId of ids) {
        if (typeof emailId === 'string' && emailId) {
          const profile = ensureUserProfile(db, emailId)
          profiles[emailId] = { shareId: profile.shareId, displayName: profile.displayName }
        }
      }
      return jsonReply({ ok: true, profiles })
    }
    case '/__reports/auto-sync/list': {
      ensureReportTables(db)
      return jsonReply({ ok: true, readers: listAutoSyncRows(db, body.accountId) })
    }
    case '/__reports/auto-sync/has': {
      ensureReportTables(db)
      const row = db
        .exec('SELECT 1 AS ok FROM report_auto_sync WHERE author = ? AND reader = ?', body.accountId, body.reader)
        .toArray()[0]
      return jsonReply({ ok: true, enabled: Boolean(row) })
    }
    case '/__reports/auto-sync/set': {
      ensureReportTables(db)
      if (body.action === 'add') {
        db.exec(
          'INSERT OR IGNORE INTO report_auto_sync (author, reader, created_at) VALUES (?, ?, ?)',
          body.accountId,
          body.reader,
          Date.now()
        )
      } else if (body.action === 'remove') {
        db.exec(
          'DELETE FROM report_auto_sync WHERE author = ? AND reader = ?',
          body.accountId,
          body.reader
        )
      } else {
        return jsonReply({ ok: false, error: '无效的操作类型。' }, 400)
      }
      return jsonReply({ ok: true, readers: listAutoSyncRows(db, body.accountId) })
    }
    case '/__reports/share': {
      ensureReportTables(db)
      const json = JSON.stringify(body.report)
      const bytes = encoder.encode(json)
      if (bytes.byteLength > MAX_SHARE_BODY_BYTES) {
        return jsonReply({ ok: false, error: '所选内容过大，请减少分享的记录后重试。' }, 413)
      }
      const snapshotId = await sha256(`${body.accountId}\n${json}`)
      const now = Date.now()
      const targets = new Map()
      if (typeof body.recipientEmailId === 'string' && body.recipientEmailId) {
        targets.set(body.recipientEmailId, 'direct')
      }
      if (body.syncToAll) {
        for (const row of listAutoSyncRows(db, body.accountId)) {
          if (!targets.has(row.emailId)) {
            targets.set(row.emailId, 'sync')
          }
        }
      }
      if (targets.size === 0) {
        return jsonReply({ ok: false, error: '还没有开启自动同步的对象。' }, 400)
      }
      const chunkCount = Math.max(1, Math.ceil(bytes.byteLength / CHUNK_SIZE))
      storage.transactionSync(() => {
        db.exec(
          'INSERT OR IGNORE INTO report_snapshots (id, author, day, created_at, chunk_count) VALUES (?, ?, ?, ?, ?)',
          snapshotId,
          body.accountId,
          body.report.day,
          now,
          chunkCount
        )
        let idx = 0
        for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
          const slice = bytes.slice(offset, Math.min(offset + CHUNK_SIZE, bytes.byteLength))
          db.exec(
            'INSERT OR IGNORE INTO report_chunks (snapshot_id, chunk_index, data) VALUES (?, ?, ?)',
            snapshotId,
            idx++,
            slice
          )
        }
        for (const [reader, kind] of targets.entries()) {
          db.exec(
            'INSERT OR IGNORE INTO report_deliveries (snapshot_id, author, reader, day, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            snapshotId,
            body.accountId,
            reader,
            body.report.day,
            kind,
            now
          )
        }
        if (body.recipientEmailId && body.enableAutoSync) {
          db.exec(
            'INSERT OR IGNORE INTO report_auto_sync (author, reader, created_at) VALUES (?, ?, ?)',
            body.accountId,
            body.recipientEmailId,
            now
          )
        }
      })
      return jsonReply({
        ok: true,
        snapshotId,
        deliveredCount: targets.size,
        readers: listAutoSyncRows(db, body.accountId),
      })
    }
    case '/__reports/inbox/list': {
      ensureReportTables(db)
      const limit = 30
      const before = typeof body.before === 'number' ? body.before : Number.MAX_SAFE_INTEGER
      const rows = db
        .exec(
          'SELECT seq, snapshot_id, author, day, kind, created_at FROM report_deliveries WHERE reader = ? AND seq < ? ORDER BY seq DESC LIMIT ?',
          body.accountId,
          before,
          limit + 1
        )
        .toArray()
      const items = rows.slice(0, limit)
      return jsonReply({
        ok: true,
        reports: items.map((row) => ({
          seq: row.seq,
          id: row.snapshot_id,
          author: row.author,
          day: row.day,
          kind: row.kind === 'sync' ? 'sync' : 'direct',
          sharedAt: row.created_at,
        })),
        next: rows.length > limit ? items.at(-1).seq : null,
      })
    }
    case '/__reports/inbox/read': {
      ensureReportTables(db)
      const delivery = db
        .exec(
          'SELECT author, day, kind, created_at FROM report_deliveries WHERE snapshot_id = ? AND reader = ? LIMIT 1',
          body.id,
          body.accountId
        )
        .toArray()[0]
      if (!delivery) {
        return jsonReply({ ok: false, error: '找不到这份分享日报或无权查看。' }, 404)
      }
      const chunkRows = db
        .exec('SELECT data FROM report_chunks WHERE snapshot_id = ? ORDER BY chunk_index ASC', body.id)
        .toArray()
      if (!chunkRows.length) {
        return jsonReply({ ok: false, error: '日报内容不存在。' }, 404)
      }
      let total = 0
      const parts = chunkRows.map((row) => {
        const arr = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data)
        total += arr.byteLength
        return arr
      })
      const merged = new Uint8Array(total)
      let offset = 0
      for (const part of parts) {
        merged.set(part, offset)
        offset += part.byteLength
      }
      let report
      try {
        report = JSON.parse(decoder.decode(merged))
      } catch {
        return jsonReply({ ok: false, error: '日报数据已损坏。' }, 500)
      }
      if (!validReport(report)) {
        return jsonReply({ ok: false, error: '日报数据格式无效。' }, 500)
      }
      return jsonReply({
        ok: true,
        report,
        author: delivery.author,
        kind: delivery.kind === 'sync' ? 'sync' : 'direct',
        sharedAt: delivery.created_at,
      })
    }
    case '/__reports/admin-stats': {
      ensureReportTables(db)
      const snapRow = db
        .exec(
          'SELECT count(*) AS total_snapshots, count(DISTINCT author) AS unique_authors FROM report_snapshots WHERE id != ?',
          ''
        )
        .toArray()[0]
      const deliveryRow = db
        .exec(
          `SELECT
            count(*) AS total_deliveries,
            SUM(CASE WHEN kind = 'direct' THEN 1 ELSE 0 END) AS direct_deliveries,
            SUM(CASE WHEN kind = 'sync' THEN 1 ELSE 0 END) AS sync_deliveries,
            count(DISTINCT reader) AS unique_readers
           FROM report_deliveries WHERE snapshot_id != ?`,
          ''
        )
        .toArray()[0]
      const syncRow = db
        .exec('SELECT count(*) AS auto_sync_pairs FROM report_auto_sync WHERE author != ?', '')
        .toArray()[0]
      const chunkRow = db
        .exec('SELECT COALESCE(SUM(LENGTH(data)), 0) AS total_bytes FROM report_chunks WHERE snapshot_id != ?', '')
        .toArray()[0]
      return jsonReply({
        ok: true,
        stats: {
          totalSnapshots: Number(snapRow?.total_snapshots ?? 0),
          uniqueAuthors: Number(snapRow?.unique_authors ?? 0),
          totalDeliveries: Number(deliveryRow?.total_deliveries ?? 0),
          directDeliveries: Number(deliveryRow?.direct_deliveries ?? 0),
          syncDeliveries: Number(deliveryRow?.sync_deliveries ?? 0),
          uniqueReaders: Number(deliveryRow?.unique_readers ?? 0),
          autoSyncPairs: Number(syncRow?.auto_sync_pairs ?? 0),
          totalBytes: Number(chunkRow?.total_bytes ?? 0),
        },
      })
    }
    default:
      return jsonReply({ ok: false, error: '请求不存在。' }, 404)
  }
}

async function readJsonBody(request, limit) {
  const lengthHeader = Number(request.headers.get('Content-Length'))
  if (Number.isFinite(lengthHeader) && lengthHeader > limit) {
    return { errorStatus: 413 }
  }
  const contentType = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (contentType !== 'application/json') {
    return { errorStatus: 415 }
  }
  const reader = request.body?.getReader()
  if (!reader) {
    return { data: {} }
  }
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        void reader.cancel().catch(() => {})
        return { errorStatus: 413 }
      }
      chunks.push(value)
    }
  } catch {
    void reader.cancel().catch(() => {})
    return { errorStatus: 400 }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  const text = new TextDecoder('utf-8', { fatal: true })
  let parsed
  try {
    const raw = text.decode(merged)
    parsed = raw ? JSON.parse(raw) : {}
  } catch {
    return { errorStatus: 400 }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { errorStatus: 400 }
  }
  return { data: parsed }
}

async function callDo(stub, action, body) {
  const response = await stub.fetch(`https://daily-reports.internal${action}`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => ({ ok: false, error: '服务响应无效。' }))
  return { status: response.status, data }
}

async function hydrateAutoSyncRecipients(accountsStub, readers) {
  if (!readers.length) return []
  const { data } = await callDo(accountsStub, '/__reports/profile/batch', {
    emailIds: readers.map((item) => item.emailId),
  })
  const profiles = data.profiles ?? {}
  return readers
    .map((item) => {
      const profile = profiles[item.emailId]
      if (!profile) return null
      return {
        shareId: profile.shareId,
        displayName: profile.displayName || '',
        createdAt: item.createdAt,
      }
    })
    .filter(Boolean)
}

export async function handleDailyReportsApi(request, env, ctx) {
  const url = new URL(request.url)
  const origin = request.headers.get('Origin')
  const desktop = origin === DESKTOP_ORIGIN
  if (
    !desktop &&
    ((origin && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site')
  ) {
    return jsonReply({ ok: false, error: '请求来源无效。' }, 403, { Vary: 'Origin' })
  }
  const corsOrigin = origin || url.origin
  const corsHeaders = {
    'Access-Control-Allow-Origin': corsOrigin,
    Vary: 'Origin',
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '600',
      },
    })
  }
  if (!accountAuthEnabled(env)) {
    return jsonReply({ ok: false, error: '账号登录尚未启用。' }, 404, corsHeaders)
  }
  if (!env.APP_AUTH_STORE || typeof env.APP_AUTH_SECRET !== 'string' || env.APP_AUTH_SECRET.length < 32) {
    return jsonReply({ ok: false, error: '日报分享服务暂不可用。' }, 503, corsHeaders)
  }

  const ownerId = await resolveAccountSession(request, env)
  if (!ownerId) {
    return jsonReply({ ok: false, error: '请先登录应用账号后再使用日报分享功能。' }, 401, corsHeaders)
  }

  const accountsStub = env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('accounts'))
  const reportsStub = env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('daily-reports'))
  const subPath = url.pathname.slice(REPORT_API_PREFIX.length)

  try {
    if (request.method === 'GET' && subPath === '/me') {
      const [meRes, syncRes] = await Promise.all([
        callDo(accountsStub, '/__reports/profile/me', { accountId: ownerId }),
        callDo(reportsStub, '/__reports/auto-sync/list', { accountId: ownerId }),
      ])
      if (!meRes.data.ok) return jsonReply(meRes.data, meRes.status, corsHeaders)
      if (!syncRes.data.ok) return jsonReply(syncRes.data, syncRes.status, corsHeaders)
      const autoSyncRecipients = await hydrateAutoSyncRecipients(accountsStub, syncRes.data.readers ?? [])
      return jsonReply({ ok: true, profile: meRes.data.profile, autoSyncRecipients }, 200, corsHeaders)
    }

    if (request.method === 'POST' && subPath === '/profile') {
      const parsed = await readJsonBody(request, MAX_SMALL_BODY_BYTES)
      if (parsed.errorStatus) {
        return jsonReply({ ok: false, error: '请求格式无效。' }, parsed.errorStatus, corsHeaders)
      }
      const res = await callDo(accountsStub, '/__reports/profile/update', {
        accountId: ownerId,
        displayName: parsed.data.displayName,
      })
      return jsonReply(res.data, res.status, corsHeaders)
    }

    if (request.method === 'POST' && subPath === '/search') {
      const parsed = await readJsonBody(request, MAX_SMALL_BODY_BYTES)
      if (parsed.errorStatus) {
        return jsonReply({ ok: false, error: '请求格式无效。' }, parsed.errorStatus, corsHeaders)
      }
      const searchRes = await callDo(accountsStub, '/__reports/profile/search', {
        accountId: ownerId,
        query: parsed.data.query,
      })
      if (!searchRes.data.ok) {
        return jsonReply(searchRes.data, searchRes.status, corsHeaders)
      }
      if (!searchRes.data.found) {
        return jsonReply({ ok: true, found: false }, 200, corsHeaders)
      }
      const isSelf = searchRes.data.emailId === ownerId
      let autoSyncEnabled = false
      if (!isSelf) {
        const hasRes = await callDo(reportsStub, '/__reports/auto-sync/has', {
          accountId: ownerId,
          reader: searchRes.data.emailId,
        })
        autoSyncEnabled = Boolean(hasRes.data.enabled)
      }
      return jsonReply(
        {
          ok: true,
          found: true,
          user: {
            shareId: searchRes.data.shareId,
            displayName: searchRes.data.displayName || '',
            isSelf,
            autoSyncEnabled,
          },
        },
        200,
        corsHeaders
      )
    }

    if (request.method === 'POST' && subPath === '/share') {
      const parsed = await readJsonBody(request, MAX_SHARE_BODY_BYTES)
      if (parsed.errorStatus === 413) {
        return jsonReply({ ok: false, error: '所选内容过大，请减少分享的记录后重试。' }, 413, corsHeaders)
      }
      if (parsed.errorStatus) {
        return jsonReply({ ok: false, error: '请求格式无效。' }, parsed.errorStatus, corsHeaders)
      }
      const { report, recipientShareId, enableAutoSync, syncToAll } = parsed.data
      if (!validReport(report)) {
        return jsonReply({ ok: false, error: '日报内容格式无效。' }, 400, corsHeaders)
      }
      let recipientEmailId
      if (typeof recipientShareId === 'string' && recipientShareId.trim()) {
        const resolved = await callDo(accountsStub, '/__reports/profile/resolve-share-id', {
          shareId: recipientShareId,
        })
        if (!resolved.data.ok || !resolved.data.found) {
          return jsonReply({ ok: false, error: '找不到该收件人，请重新搜索。' }, 404, corsHeaders)
        }
        if (resolved.data.emailId === ownerId) {
          return jsonReply({ ok: false, error: '不能分享给自己。' }, 400, corsHeaders)
        }
        recipientEmailId = resolved.data.emailId
      } else if (!syncToAll) {
        return jsonReply({ ok: false, error: '请先搜索并选择分享对象。' }, 400, corsHeaders)
      }

      const shareRes = await callDo(reportsStub, '/__reports/share', {
        accountId: ownerId,
        report,
        recipientEmailId,
        enableAutoSync: Boolean(enableAutoSync),
        syncToAll: Boolean(syncToAll),
      })
      if (!shareRes.data.ok) {
        return jsonReply(shareRes.data, shareRes.status, corsHeaders)
      }
      const autoSyncRecipients = await hydrateAutoSyncRecipients(
        accountsStub,
        shareRes.data.readers ?? []
      )
      recordAnalyticsEvent(env, ctx, { metric: 'report_share', accountId: ownerId })
      return jsonReply(
        {
          ok: true,
          snapshotId: shareRes.data.snapshotId,
          deliveredCount: shareRes.data.deliveredCount,
          autoSyncRecipients,
        },
        200,
        corsHeaders
      )
    }

    if (request.method === 'POST' && subPath === '/auto-sync') {
      const parsed = await readJsonBody(request, MAX_SMALL_BODY_BYTES)
      if (parsed.errorStatus) {
        return jsonReply({ ok: false, error: '请求格式无效。' }, parsed.errorStatus, corsHeaders)
      }
      const { action, shareId } = parsed.data
      if (action !== 'add' && action !== 'remove') {
        return jsonReply({ ok: false, error: '无效的同步操作。' }, 400, corsHeaders)
      }
      const resolved = await callDo(accountsStub, '/__reports/profile/resolve-share-id', { shareId })
      if (!resolved.data.ok || !resolved.data.found) {
        return jsonReply({ ok: false, error: '找不到对应的用户 ID。' }, 404, corsHeaders)
      }
      if (resolved.data.emailId === ownerId) {
        return jsonReply({ ok: false, error: '不能对自己开启自动同步。' }, 400, corsHeaders)
      }
      const setRes = await callDo(reportsStub, '/__reports/auto-sync/set', {
        accountId: ownerId,
        action,
        reader: resolved.data.emailId,
      })
      if (!setRes.data.ok) {
        return jsonReply(setRes.data, setRes.status, corsHeaders)
      }
      const autoSyncRecipients = await hydrateAutoSyncRecipients(accountsStub, setRes.data.readers ?? [])
      return jsonReply({ ok: true, autoSyncRecipients }, 200, corsHeaders)
    }

    if (request.method === 'GET' && subPath === '/inbox') {
      const beforeParam = url.searchParams.get('before')
      let before
      if (beforeParam !== null) {
        const parsedBefore = Number(beforeParam)
        if (!Number.isSafeInteger(parsedBefore) || parsedBefore < 1) {
          return jsonReply({ ok: false, error: '分页参数无效。' }, 400, corsHeaders)
        }
        before = parsedBefore
      }
      const listRes = await callDo(reportsStub, '/__reports/inbox/list', {
        accountId: ownerId,
        before,
      })
      if (!listRes.data.ok) {
        return jsonReply(listRes.data, listRes.status, corsHeaders)
      }
      const items = listRes.data.reports ?? []
      const authorIds = [...new Set(items.map((item) => item.author))]
      let profiles = {}
      if (authorIds.length) {
        const batchRes = await callDo(accountsStub, '/__reports/profile/batch', { emailIds: authorIds })
        profiles = batchRes.data.profiles ?? {}
      }
      return jsonReply(
        {
          ok: true,
          reports: items.map((item) => {
            const authorProfile = profiles[item.author]
            return {
              seq: item.seq,
              id: item.id,
              day: item.day,
              authorShareId: authorProfile?.shareId ?? '',
              authorName: authorProfile?.displayName ?? '',
              kind: item.kind,
              sharedAt: item.sharedAt,
            }
          }),
          next: listRes.data.next ?? null,
        },
        200,
        corsHeaders
      )
    }

    if (request.method === 'GET' && subPath.startsWith('/inbox/')) {
      const id = subPath.slice('/inbox/'.length)
      if (!SNAPSHOT_ID_RE.test(id)) {
        return jsonReply({ ok: false, error: '日报编号无效。' }, 404, corsHeaders)
      }
      const readRes = await callDo(reportsStub, '/__reports/inbox/read', {
        accountId: ownerId,
        id,
      })
      if (!readRes.data.ok) {
        return jsonReply(readRes.data, readRes.status, corsHeaders)
      }
      const batchRes = await callDo(accountsStub, '/__reports/profile/batch', {
        emailIds: [readRes.data.author],
      })
      const authorProfile = batchRes.data.profiles?.[readRes.data.author]
      return jsonReply(
        {
          ok: true,
          report: readRes.data.report,
          authorShareId: authorProfile?.shareId ?? '',
          authorName: authorProfile?.displayName ?? '',
          kind: readRes.data.kind,
          sharedAt: readRes.data.sharedAt,
        },
        200,
        corsHeaders
      )
    }

    return jsonReply({ ok: false, error: '请求不存在。' }, 404, corsHeaders)
  } catch {
    return jsonReply({ ok: false, error: '日报分享服务暂不可用。' }, 503, corsHeaders)
  }
}
