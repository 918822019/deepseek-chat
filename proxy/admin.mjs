import {
  accountAuthEnabled,
  resolveAccountSessionInfo,
  resolveEnvAdminIds,
} from './app-auth.mjs'
import { hmac } from './app-auth-crypto.mjs'
import { SHARE_ID_RE, ensureUserProfile, syncAuthenticatorProfiles } from './daily-reports.mjs'

export const ADMIN_API_PREFIX = '/api/admin'

const DESKTOP_ORIGIN = 'https://desktop.chat-demo.localhost'
const MAX_SMALL_BODY_BYTES = 8 * 1024
const DAY_SECONDS = 24 * 60 * 60
const DAY_MS = DAY_SECONDS * 1000
const QUOTA_WINDOW_SECONDS = 31 * DAY_SECONDS
const DAILY_EMAIL_LIMIT = 80
const MONTHLY_EMAIL_LIMIT = 2400
const ANALYTICS_RETENTION_DAYS = 90
const SLUG_RE = /^[a-z0-9]{12,32}$/

const TRACKED_METRICS = [
  'login_success',
  'login_register',
  'email_sent',
  'nvidia_chat',
  'nvidia_parse',
  'zlibrary_req',
  'publish_create',
  'publish_view',
  'report_share',
]

const ALLOWED_METRICS = new Set(TRACKED_METRICS)

export const isAdminPath = (pathname) =>
  pathname === ADMIN_API_PREFIX || pathname.startsWith(ADMIN_API_PREFIX + '/')

function jsonReply(data, status = 200, corsHeaders = {}) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', ...corsHeaders },
  })
}

function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}

function shiftUtcDay(dayStr, deltaDays) {
  const base = Date.parse(`${dayStr}T00:00:00Z`)
  return utcDay(base + deltaDays * DAY_MS)
}

function clampDays(raw) {
  const n = Number(raw)
  if (n === 7 || n === 14 || n === 30) return n
  return 14
}

function escapeLike(value) {
  return value.replace(/[%_\\]/g, '\\$&')
}

function ensureAnalyticsTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_metrics (
      day TEXT NOT NULL,
      metric TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, metric)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS daily_active_users (
      day TEXT NOT NULL,
      account_id TEXT NOT NULL,
      PRIMARY KEY (day, account_id)
    ) WITHOUT ROWID;
  `)
}

function ensureAdminAccountTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_roles (
      email_id TEXT PRIMARY KEY,
      granted_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_meta (
      email_id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL,
      login_count INTEGER NOT NULL DEFAULT 0
    );
  `)
  syncAuthenticatorProfiles(db)
}

export function recordAnalyticsEvent(env, ctx, { metrics, metric, accountId } = {}) {
  if (!env?.APP_AUTH_STORE) return
  const list = Array.isArray(metrics) ? metrics : metric ? [metric] : []
  const validMetrics = list.filter((item) => typeof item === 'string' && ALLOWED_METRICS.has(item))
  const validAccount = typeof accountId === 'string' && accountId ? accountId : ''
  if (!validMetrics.length && !validAccount) return

  const stub = env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('analytics'))
  const work = stub
    .fetch('https://analytics.internal/__analytics/record', {
      method: 'POST',
      body: JSON.stringify({
        day: utcDay(Date.now()),
        metrics: validMetrics,
        accountId: validAccount,
      }),
    })
    .catch(() => {})

  if (typeof ctx?.waitUntil === 'function') {
    ctx.waitUntil(work)
  }
}

export async function handleAnalyticsStoreRequest(db, storage, request) {
  ensureAnalyticsTables(db)
  const { pathname } = new URL(request.url)
  const body = await request.json().catch(() => ({}))

  if (pathname === '/__analytics/record') {
    const day =
      typeof body.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.day)
        ? body.day
        : utcDay(Date.now())
    const metrics = Array.isArray(body.metrics)
      ? body.metrics.filter((item) => typeof item === 'string' && ALLOWED_METRICS.has(item))
      : []
    const accountId = typeof body.accountId === 'string' ? body.accountId : ''
    const cutoff = shiftUtcDay(day, -ANALYTICS_RETENTION_DAYS)

    storage.transactionSync(() => {
      for (const metric of metrics) {
        db.exec(
          `INSERT INTO daily_metrics (day, metric, count) VALUES (?, ?, 1)
           ON CONFLICT(day, metric) DO UPDATE SET count = daily_metrics.count + 1`,
          day,
          metric
        )
      }
      if (accountId) {
        db.exec(
          'INSERT OR IGNORE INTO daily_active_users (day, account_id) VALUES (?, ?)',
          day,
          accountId
        )
      }
      db.exec('DELETE FROM daily_metrics WHERE day < ?', cutoff)
      db.exec('DELETE FROM daily_active_users WHERE day < ?', cutoff)
    })
    return jsonReply({ ok: true })
  }

  if (pathname === '/__analytics/summary') {
    const days = clampDays(body.days)
    const today = utcDay(Date.now())
    const startDay = shiftUtcDay(today, -(days - 1))
    const wauStart = shiftUtcDay(today, -6)
    const mauStart = shiftUtcDay(today, -29)

    const dauTodayRow = db
      .exec('SELECT count(*) AS total FROM daily_active_users WHERE day = ?', today)
      .toArray()[0]
    const wauRow = db
      .exec('SELECT count(DISTINCT account_id) AS total FROM daily_active_users WHERE day >= ?', wauStart)
      .toArray()[0]
    const mauRow = db
      .exec('SELECT count(DISTINCT account_id) AS total FROM daily_active_users WHERE day >= ?', mauStart)
      .toArray()[0]

    const metricRows = db
      .exec('SELECT day, metric, count FROM daily_metrics WHERE day >= ?', startDay)
      .toArray()
    const dauRows = db
      .exec(
        'SELECT day, count(*) AS total FROM daily_active_users WHERE day >= ? GROUP BY day',
        startDay
      )
      .toArray()

    const dauByDay = new Map()
    for (const row of dauRows) {
      dauByDay.set(row.day, Number(row.total ?? 0))
    }

    const metricsByDay = new Map()
    for (const row of metricRows) {
      let bucket = metricsByDay.get(row.day)
      if (!bucket) {
        bucket = {}
        metricsByDay.set(row.day, bucket)
      }
      bucket[row.metric] = Number(row.count ?? 0)
    }

    const series = []
    const totals = {
      loginSuccess: 0,
      loginRegister: 0,
      emailSent: 0,
      nvidiaChat: 0,
      nvidiaParse: 0,
      zlibraryReq: 0,
      publishCreate: 0,
      publishView: 0,
      reportShare: 0,
    }

    for (let i = 0; i < days; i++) {
      const day = shiftUtcDay(startDay, i)
      const m = metricsByDay.get(day) ?? {}
      const entry = {
        day,
        dau: dauByDay.get(day) ?? 0,
        emailSent: m.email_sent ?? 0,
        loginSuccess: m.login_success ?? 0,
        loginRegister: m.login_register ?? 0,
        nvidiaChat: m.nvidia_chat ?? 0,
        nvidiaParse: m.nvidia_parse ?? 0,
        zlibraryReq: m.zlibrary_req ?? 0,
        publishCreate: m.publish_create ?? 0,
        publishView: m.publish_view ?? 0,
        reportShare: m.report_share ?? 0,
      }
      series.push(entry)
      totals.loginSuccess += entry.loginSuccess
      totals.loginRegister += entry.loginRegister
      totals.emailSent += entry.emailSent
      totals.nvidiaChat += entry.nvidiaChat
      totals.nvidiaParse += entry.nvidiaParse
      totals.zlibraryReq += entry.zlibraryReq
      totals.publishCreate += entry.publishCreate
      totals.publishView += entry.publishView
      totals.reportShare += entry.reportShare
    }

    return jsonReply({
      ok: true,
      dauToday: Number(dauTodayRow?.total ?? 0),
      wau7d: Number(wauRow?.total ?? 0),
      mau30d: Number(mauRow?.total ?? 0),
      totals,
      series,
    })
  }

  return jsonReply({ ok: false, error: '请求不存在。' }, 404)
}

export async function handleAdminAccountsStoreRequest(db, _storage, request, env) {
  ensureAdminAccountTables(db)
  const { pathname } = new URL(request.url)
  const body = await request.json().catch(() => ({}))
  const now = Math.floor(Date.now() / 1000)
  const envAdminIds = Array.isArray(body.envAdminIds) ? body.envAdminIds : []
  const envAdminSet = new Set(envAdminIds)

  if (pathname === '/__admin/accounts/stats') {
    const days = clampDays(body.days)
    const today = utcDay(Date.now())
    const startDay = shiftUtcDay(today, -(days - 1))
    const startSec = Math.floor(Date.parse(`${startDay}T00:00:00Z`) / 1000)

    const totalUsers = Number(
      db.exec('SELECT count(*) AS total FROM authenticators WHERE email_id != ?', '').toArray()[0]
        ?.total ?? 0
    )
    const activeSessions = Number(
      db
        .exec('SELECT count(*) AS total FROM account_sessions WHERE expires > ?', now)
        .toArray()[0]?.total ?? 0
    )
    const activeUsers = Number(
      db
        .exec('SELECT count(DISTINCT email_id) AS total FROM account_sessions WHERE expires > ?', now)
        .toArray()[0]?.total ?? 0
    )
    const pendingChallenges = Number(
      db.exec('SELECT count(*) AS total FROM challenges WHERE expires > ?', now).toArray()[0]
        ?.total ?? 0
    )
    const newUsers7d = Number(
      db
        .exec('SELECT count(*) AS total FROM account_meta WHERE created_at > ?', now - 7 * DAY_SECONDS)
        .toArray()[0]?.total ?? 0
    )

    const dbAdmins = db
      .exec('SELECT email_id FROM admin_roles WHERE email_id != ?', '')
      .toArray()
      .map((row) => row.email_id)
    const allAdmins = new Set([...envAdminSet, ...dbAdmins])

    const dailyUsed = Number(
      db
        .exec('SELECT count(*) AS total FROM sends WHERE bucket = ? AND sent_at > ?', 'email', now - DAY_SECONDS)
        .toArray()[0]?.total ?? 0
    )
    const monthlyUsed = Number(
      db
        .exec(
          'SELECT count(*) AS total FROM sends WHERE bucket = ? AND sent_at > ?',
          'email',
          now - QUOTA_WINDOW_SECONDS
        )
        .toArray()[0]?.total ?? 0
    )
    const pausedRow = db
      .exec('SELECT resumes_at FROM email_quota_pause WHERE id = 1 AND resumes_at > ?', now)
      .toArray()[0]

    const sendRows = db
      .exec('SELECT sent_at FROM sends WHERE bucket = ? AND sent_at >= ?', 'email', startSec)
      .toArray()
    const emailSendSeries = {}
    for (const row of sendRows) {
      const day = utcDay(Number(row.sent_at) * 1000)
      emailSendSeries[day] = (emailSendSeries[day] ?? 0) + 1
    }

    return jsonReply({
      ok: true,
      stats: {
        totalUsers,
        activeSessions,
        activeUsers,
        pendingChallenges,
        newUsers7d,
        adminCount: allAdmins.size,
        envAdminCount: envAdminSet.size,
        mailProvider: env.APP_AUTH_MAIL_PROVIDER === 'qq-smtp' ? 'qq-smtp' : 'resend',
        emailQuota: {
          dailyUsed,
          dailyLimit: DAILY_EMAIL_LIMIT,
          monthlyUsed,
          monthlyLimit: MONTHLY_EMAIL_LIMIT,
          pausedUntil: pausedRow ? Number(pausedRow.resumes_at) : null,
        },
        emailSendSeries,
      },
    })
  }

  if (pathname === '/__admin/accounts/users') {
    const q = typeof body.q === 'string' ? body.q.trim() : ''
    const limit = Math.min(100, Math.max(1, Number(body.limit) || 30))
    const offset = Math.max(0, Number(body.offset) || 0)
    const selfAccountId = typeof body.selfAccountId === 'string' ? body.selfAccountId : ''

    const conditions = []
    const params = []
    if (q) {
      if (q.includes('@')) {
        const email = q.toLowerCase()
        if (
          email.length > 254 ||
          /[\x00-\x1f\x7f]/.test(email) ||
          !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)
        ) {
          return jsonReply({ ok: true, total: 0, users: [] })
        }
        const targetId = await hmac(env.APP_AUTH_SECRET, `email:${email}`)
        conditions.push('a.email_id = ?')
        params.push(targetId)
      } else {
        const cleanCode = escapeLike(q.toUpperCase().replace(/[\s-]+/g, ''))
        const cleanName = escapeLike(q.toLowerCase())
        conditions.push(
          "(UPPER(COALESCE(p.share_id, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(p.display_name, '')) LIKE ? ESCAPE '\\')"
        )
        params.push(`%${cleanCode}%`, `%${cleanName}%`)
      }
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const fromClause = `
      FROM authenticators a
      LEFT JOIN user_profiles p ON p.email_id = a.email_id
      LEFT JOIN account_meta m ON m.email_id = a.email_id
      LEFT JOIN admin_roles r ON r.email_id = a.email_id
    `
    const totalRow =
      params.length > 0
        ? db.exec(`SELECT count(*) AS total ${fromClause} ${where}`, ...params).toArray()[0]
        : db
            .exec(`SELECT count(*) AS total ${fromClause} WHERE a.email_id != ?`, '')
            .toArray()[0]

    const rows = db
      .exec(
        `SELECT
          a.email_id,
          p.share_id,
          p.display_name,
          m.created_at AS meta_created_at,
          m.last_login_at,
          m.login_count,
          r.created_at AS role_created_at
        ${fromClause}
        ${where}
        ORDER BY COALESCE(m.last_login_at, 0) DESC, a.email_id ASC
        LIMIT ? OFFSET ?`,
        ...params,
        limit,
        offset
      )
      .toArray()

    const sessionCounts = new Map()
    const recoveryCounts = new Map()
    if (rows.length > 0) {
      const placeholders = rows.map(() => '?').join(', ')
      const ids = rows.map((row) => row.email_id)
      for (const sRow of db
        .exec(
          `SELECT email_id, count(*) AS total FROM account_sessions WHERE expires > ? AND email_id IN (${placeholders}) GROUP BY email_id`,
          now,
          ...ids
        )
        .toArray()) {
        sessionCounts.set(sRow.email_id, Number(sRow.total ?? 0))
      }
      for (const rRow of db
        .exec(
          `SELECT email_id, count(*) AS total FROM recovery_codes WHERE email_id IN (${placeholders}) GROUP BY email_id`,
          ...ids
        )
        .toArray()) {
        recoveryCounts.set(rRow.email_id, Number(rRow.total ?? 0))
      }
    }

    const users = rows.map((row) => {
      const profile = row.share_id
        ? { shareId: row.share_id, displayName: row.display_name || '' }
        : ensureUserProfile(db, row.email_id)
      const isEnvAdmin = envAdminSet.has(row.email_id)
      const isDbAdmin = row.role_created_at != null
      return {
        shareId: profile.shareId,
        displayName: profile.displayName,
        isAdmin: isEnvAdmin || isDbAdmin,
        adminSource: isEnvAdmin ? 'env' : isDbAdmin ? 'db' : null,
        activeSessions: sessionCounts.get(row.email_id) ?? 0,
        recoveryCodesRemaining: recoveryCounts.get(row.email_id) ?? 0,
        createdAt: row.meta_created_at ?? null,
        lastLoginAt: row.last_login_at ?? null,
        loginCount: Number(row.login_count ?? 0),
        isSelf: row.email_id === selfAccountId,
      }
    })

    return jsonReply({
      ok: true,
      total: Number(totalRow?.total ?? 0),
      users,
    })
  }

  if (pathname === '/__admin/accounts/role') {
    const action = body.action
    const target = typeof body.target === 'string' ? body.target.trim() : ''
    const actorAccountId = typeof body.actorAccountId === 'string' ? body.actorAccountId : ''
    if (action !== 'grant' && action !== 'revoke') {
      return jsonReply({ ok: false, error: '无效的权限操作。' }, 400)
    }
    if (!target) {
      return jsonReply({ ok: false, error: '请输入目标用户邮箱或短 ID。' }, 400)
    }

    let targetEmailId = ''
    if (target.includes('@')) {
      const email = target.toLowerCase()
      if (
        email.length > 254 ||
        /[\x00-\x1f\x7f]/.test(email) ||
        !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)
      ) {
        return jsonReply({ ok: false, error: '请输入有效的邮箱地址。' }, 400)
      }
      targetEmailId = await hmac(env.APP_AUTH_SECRET, `email:${email}`)
    } else {
      const code = target.toUpperCase().replace(/[\s-]+/g, '')
      if (!SHARE_ID_RE.test(code)) {
        return jsonReply({ ok: false, error: '请输入有效的用户短 ID 或邮箱。' }, 400)
      }
      const row = db
        .exec('SELECT email_id FROM user_profiles WHERE share_id = ?', code)
        .toArray()[0]
      targetEmailId = row?.email_id ?? ''
    }

    if (!targetEmailId) {
      return jsonReply({ ok: false, error: '找不到该已注册用户。' }, 404)
    }
    const authRow = db
      .exec('SELECT email_id FROM authenticators WHERE email_id = ?', targetEmailId)
      .toArray()[0]
    if (!authRow) {
      return jsonReply({ ok: false, error: '找不到该已注册用户。' }, 404)
    }

    if (action === 'revoke') {
      if (envAdminSet.has(targetEmailId)) {
        return jsonReply({ ok: false, error: '环境变量配置的管理员无法在此移除。' }, 400)
      }
      if (targetEmailId === actorAccountId) {
        return jsonReply({ ok: false, error: '不能撤销当前登录账号自身的管理员权限。' }, 400)
      }
      db.exec('DELETE FROM admin_roles WHERE email_id = ?', targetEmailId)
    } else {
      db.exec(
        'INSERT OR IGNORE INTO admin_roles (email_id, granted_by, created_at) VALUES (?, ?, ?)',
        targetEmailId,
        actorAccountId,
        now
      )
    }

    const profile = ensureUserProfile(db, targetEmailId)
    const isEnvAdmin = envAdminSet.has(targetEmailId)
    const isDbAdmin = Boolean(
      db.exec('SELECT 1 AS ok FROM admin_roles WHERE email_id = ?', targetEmailId).toArray()[0]
    )

    return jsonReply({
      ok: true,
      user: {
        shareId: profile.shareId,
        displayName: profile.displayName,
        isAdmin: isEnvAdmin || isDbAdmin,
        adminSource: isEnvAdmin ? 'env' : isDbAdmin ? 'db' : null,
      },
    })
  }

  if (pathname === '/__admin/accounts/revoke-sessions') {
    const code =
      typeof body.shareId === 'string'
        ? body.shareId.trim().toUpperCase().replace(/[\s-]+/g, '')
        : ''
    const actorAccountId = typeof body.actorAccountId === 'string' ? body.actorAccountId : ''
    if (!SHARE_ID_RE.test(code)) {
      return jsonReply({ ok: false, error: '找不到该已注册用户。' }, 404)
    }
    const profileRow = db
      .exec('SELECT email_id FROM user_profiles WHERE share_id = ?', code)
      .toArray()[0]
    if (!profileRow) {
      return jsonReply({ ok: false, error: '找不到该已注册用户。' }, 404)
    }
    const targetEmailId = profileRow.email_id
    const authRow = db
      .exec('SELECT email_id FROM authenticators WHERE email_id = ?', targetEmailId)
      .toArray()[0]
    if (!authRow) {
      return jsonReply({ ok: false, error: '找不到该已注册用户。' }, 404)
    }
    if (targetEmailId === actorAccountId) {
      return jsonReply(
        { ok: false, error: '不能在此强制下线当前登录账号，请使用退出登录。' },
        400
      )
    }
    const activeCount = Number(
      db
        .exec(
          'SELECT count(*) AS total FROM account_sessions WHERE email_id = ? AND expires > ?',
          targetEmailId,
          now
        )
        .toArray()[0]?.total ?? 0
    )
    db.exec('DELETE FROM account_sessions WHERE email_id = ?', targetEmailId)
    return jsonReply({ ok: true, revokedCount: activeCount })
  }

  return jsonReply({ ok: false, error: '请求不存在。' }, 404)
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
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let parsed
  try {
    const raw = decoder.decode(merged)
    parsed = raw ? JSON.parse(raw) : {}
  } catch {
    return { errorStatus: 400 }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { errorStatus: 400 }
  }
  return { data: parsed }
}

async function callDo(stub, originHost, action, body = {}) {
  const response = await stub.fetch(`https://${originHost}${action}`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => ({ ok: false, error: '服务响应无效。' }))
  return { status: response.status, data }
}

export async function handleAdminApi(request, env) {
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
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '600',
      },
    })
  }
  if (!accountAuthEnabled(env)) {
    return jsonReply({ ok: false, error: '账号登录尚未启用。' }, 404, corsHeaders)
  }
  if (
    !env.APP_AUTH_STORE ||
    typeof env.APP_AUTH_SECRET !== 'string' ||
    env.APP_AUTH_SECRET.length < 32
  ) {
    return jsonReply({ ok: false, error: '管理服务暂不可用。' }, 503, corsHeaders)
  }

  const session = await resolveAccountSessionInfo(request, env)
  if (!session) {
    return jsonReply({ ok: false, error: '请先登录。' }, 401, corsHeaders)
  }
  if (!session.isAdmin) {
    return jsonReply({ ok: false, error: '需要管理员权限才能访问后台数据面板。' }, 403, corsHeaders)
  }

  const accountsStub = env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('accounts'))
  const publishStub = env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('publications'))
  const reportsStub = env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('daily-reports'))
  const analyticsStub = env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('analytics'))
  const logsStub = env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('logs'))
  const subPath = url.pathname.slice(ADMIN_API_PREFIX.length)
  const envAdminIds = [...(await resolveEnvAdminIds(env))]

  try {
    if (request.method === 'GET' && subPath === '/overview') {
      const days = clampDays(url.searchParams.get('days'))
      const [accountsRes, publishRes, reportsRes, analyticsRes, zlibrary] = await Promise.all([
        callDo(accountsStub, 'app-auth.internal', '/__admin/accounts/stats', { envAdminIds, days }),
        callDo(publishStub, 'publish.internal', '/__publish/admin-stats', {}),
        callDo(reportsStub, 'daily-reports.internal', '/__reports/admin-stats', {}),
        callDo(analyticsStub, 'analytics.internal', '/__analytics/summary', { days }),
        (async () => {
          if (!env.ZLIB_STORE || typeof env.ZLIB_STORE.list !== 'function') {
            return { configured: Boolean(env.ZLIB_STORE), boundAccounts: 0, truncated: false }
          }
          try {
            const listed = await env.ZLIB_STORE.list({ prefix: 'account:', limit: 1000 })
            return {
              configured: true,
              boundAccounts: Array.isArray(listed?.keys) ? listed.keys.length : 0,
              truncated: Boolean(listed && listed.list_complete === false),
            }
          } catch {
            return { configured: true, boundAccounts: 0, truncated: false }
          }
        })(),
      ])

      if (!accountsRes.data.ok) return jsonReply(accountsRes.data, accountsRes.status, corsHeaders)
      if (!publishRes.data.ok) return jsonReply(publishRes.data, publishRes.status, corsHeaders)
      if (!reportsRes.data.ok) return jsonReply(reportsRes.data, reportsRes.status, corsHeaders)
      if (!analyticsRes.data.ok) return jsonReply(analyticsRes.data, analyticsRes.status, corsHeaders)

      const accStats = accountsRes.data.stats
      const sendsByDay = accStats.emailSendSeries ?? {}
      const mergedSeries = (analyticsRes.data.series ?? []).map((item) => ({
        ...item,
        emailSent: Math.max(item.emailSent ?? 0, sendsByDay[item.day] ?? 0),
      }))
      const mergedEmailSentTotal = mergedSeries.reduce((sum, item) => sum + item.emailSent, 0)

      return jsonReply(
        {
          ok: true,
          generatedAt: Date.now(),
          days,
          accounts: {
            totalUsers: accStats.totalUsers,
            activeSessions: accStats.activeSessions,
            activeUsers: accStats.activeUsers,
            pendingChallenges: accStats.pendingChallenges,
            newUsers7d: accStats.newUsers7d,
            adminCount: accStats.adminCount,
            envAdminCount: accStats.envAdminCount,
            mailProvider: accStats.mailProvider,
            emailQuota: accStats.emailQuota,
          },
          publications: publishRes.data.stats,
          reports: reportsRes.data.stats,
          activity: {
            dauToday: analyticsRes.data.dauToday ?? 0,
            wau7d: analyticsRes.data.wau7d ?? 0,
            mau30d: analyticsRes.data.mau30d ?? 0,
            totals: {
              ...(analyticsRes.data.totals ?? {}),
              emailSent: Math.max(analyticsRes.data.totals?.emailSent ?? 0, mergedEmailSentTotal),
            },
            series: mergedSeries,
          },
          zlibrary,
        },
        200,
        corsHeaders
      )
    }

    if (request.method === 'GET' && subPath === '/users') {
      const q = url.searchParams.get('q') ?? ''
      const limit = Number(url.searchParams.get('limit')) || 30
      const offset = Number(url.searchParams.get('offset')) || 0
      const res = await callDo(accountsStub, 'app-auth.internal', '/__admin/accounts/users', {
        envAdminIds,
        selfAccountId: session.accountId,
        q,
        limit,
        offset,
      })
      return jsonReply(res.data, res.status, corsHeaders)
    }

    if (request.method === 'POST' && subPath === '/roles') {
      const parsed = await readJsonBody(request, MAX_SMALL_BODY_BYTES)
      if (parsed.errorStatus) {
        return jsonReply({ ok: false, error: '请求格式无效。' }, parsed.errorStatus, corsHeaders)
      }
      const res = await callDo(accountsStub, 'app-auth.internal', '/__admin/accounts/role', {
        action: parsed.data.action,
        target: parsed.data.target,
        actorAccountId: session.accountId,
        envAdminIds,
      })
      return jsonReply(res.data, res.status, corsHeaders)
    }

    if (request.method === 'POST' && subPath === '/users/revoke-sessions') {
      const parsed = await readJsonBody(request, MAX_SMALL_BODY_BYTES)
      if (parsed.errorStatus) {
        return jsonReply({ ok: false, error: '请求格式无效。' }, parsed.errorStatus, corsHeaders)
      }
      const res = await callDo(
        accountsStub,
        'app-auth.internal',
        '/__admin/accounts/revoke-sessions',
        {
          shareId: parsed.data.shareId,
          actorAccountId: session.accountId,
        }
      )
      return jsonReply(res.data, res.status, corsHeaders)
    }

    if (request.method === 'GET' && subPath === '/publications') {
      const kind = url.searchParams.get('kind') ?? ''
      const q = url.searchParams.get('q') ?? ''
      const limit = Number(url.searchParams.get('limit')) || 30
      const offset = Number(url.searchParams.get('offset')) || 0
      const listRes = await callDo(publishStub, 'publish.internal', '/__publish/admin-list', {
        kind,
        q,
        limit,
        offset,
      })
      if (!listRes.data.ok) {
        return jsonReply(listRes.data, listRes.status, corsHeaders)
      }
      const items = listRes.data.items ?? []
      const ownerIds = [
        ...new Set(
          items
            .map((item) => item.ownerId)
            .filter((id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id))
        ),
      ]
      let profiles = {}
      if (ownerIds.length > 0) {
        const batchRes = await callDo(accountsStub, 'app-auth.internal', '/__reports/profile/batch', {
          emailIds: ownerIds,
        })
        profiles = batchRes.data.profiles ?? {}
      }
      return jsonReply(
        {
          ok: true,
          total: Number(listRes.data.total ?? items.length),
          items: items.map((item) => {
            const ownerProfile = profiles[item.ownerId]
            return {
              slug: item.slug,
              kind: item.kind,
              title: item.title,
              summary: item.summary,
              visibility: item.visibility,
              expiresAt: item.expiresAt,
              createdAt: item.createdAt,
              updatedAt: item.updatedAt,
              views: item.views,
              size: item.size,
              sourceRef: item.sourceRef,
              ownerShareId: ownerProfile?.shareId ?? (item.ownerId || ''),
              ownerName: ownerProfile?.displayName ?? '',
              url: `${url.origin}/p/${item.slug}`,
            }
          }),
        },
        200,
        corsHeaders
      )
    }

    if (request.method === 'DELETE' && subPath.startsWith('/publications/')) {
      const slug = subPath.slice('/publications/'.length)
      if (!SLUG_RE.test(slug)) {
        return jsonReply({ ok: false, error: '发布记录不存在。' }, 404, corsHeaders)
      }
      const res = await callDo(publishStub, 'publish.internal', '/__publish/admin-delete', { slug })
      return jsonReply(res.data, res.status, corsHeaders)
    }

    if (request.method === 'GET' && subPath === '/logs') {
      const res = await callDo(logsStub, 'logs.internal', '/__logs/list', {
        level: url.searchParams.get('level') ?? '',
        platform: url.searchParams.get('platform') ?? '',
        q: url.searchParams.get('q') ?? '',
        limit: Number(url.searchParams.get('limit')) || 30,
        offset: Number(url.searchParams.get('offset')) || 0,
      })
      if (!res.data.ok) return jsonReply(res.data, res.status, corsHeaders)
      const items = res.data.items ?? []
      const accountIds = [
        ...new Set(items.map((item) => item.accountId).filter((id) => /^[a-f0-9]{64}$/.test(id))),
      ]
      let profiles = {}
      if (accountIds.length > 0) {
        const batchRes = await callDo(accountsStub, 'app-auth.internal', '/__reports/profile/batch', {
          emailIds: accountIds,
        })
        profiles = batchRes.data.profiles ?? {}
      }
      return jsonReply(
        {
          ok: true,
          total: res.data.total,
          stats: res.data.stats,
          items: items.map(({ accountId, ...item }) => ({
            ...item,
            userShareId: profiles[accountId]?.shareId ?? '',
            userName: profiles[accountId]?.displayName ?? '',
          })),
        },
        200,
        corsHeaders
      )
    }

    if (request.method === 'DELETE' && subPath === '/logs') {
      const res = await callDo(logsStub, 'logs.internal', '/__logs/clear', {})
      return jsonReply(res.data, res.status, corsHeaders)
    }

    return jsonReply({ ok: false, error: '请求不存在。' }, 404, corsHeaders)
  } catch {
    return jsonReply({ ok: false, error: '管理服务暂不可用。' }, 503, corsHeaders)
  }
}
