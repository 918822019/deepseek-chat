import {
  createAuthenticator,
  createRecoveryCodes,
  equalCode,
  hmac,
  matchTotp,
  normalizeRecoveryCode,
  openAuthenticator,
  sha256,
} from './app-auth-crypto.mjs'
import {
  acceptsEmailRecipient,
  emailDeliveryConfigured,
  sendLoginEmail,
} from './app-auth-delivery.mjs'
import { ensureUserProfile, handleDailyReportsStoreRequest } from './daily-reports.mjs'
import { handlePublishStoreRequest } from './history/publish.mjs'
import {
  handleAdminAccountsStoreRequest,
  handleAnalyticsStoreRequest,
  recordAnalyticsEvent,
} from './admin.mjs'
import { handleClientLogsStoreRequest } from './client-logs.mjs'

const pathPrefix = '/api/app-auth/'
const sessionCookie = '__Host-deepseek-account'
const otpLifetime = 5 * 60
const maxAttempts = 5
const sessionLifetime = 7 * 24 * 60 * 60
const day = 24 * 60 * 60
const quotaWindow = 31 * day
const dailyEmailLimit = 80
const monthlyEmailLimit = 2400
const nowSeconds = () => Math.floor(Date.now() / 1000)
const opaqueToken = () =>
  crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '')
const validToken = (token) => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)
const validCode = (code) => typeof code === 'string' && /^\d{6}$/.test(code)
const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
const ok = (data = {}) => json({ ok: true, ...data })
const fail = (error, status, errorCode) => json({ ok: false, error, errorCode }, status)
const inactiveChallenge = () =>
  fail('本次验证已失效，请点击「重新开始」。', 400, 'challenge_inactive')
const expired = () => fail('本次验证已超时，请点击「重新开始」。', 400, 'challenge_expired')
const attemptLimit = () => fail('验证次数已用完，请点击「重新开始」。', 400, 'attempt_limit')
const throttled = () => fail('发送次数达到限制，请稍后重试。', 429)
const emailQuotaReached = () => fail('验证码邮件已达到免费发送额度，请稍后重试。', 429)
const invalidCode = () => fail('验证码错误或已失效。', 400)
const totpMismatch = () =>
  fail('动态码未匹配。请核对验证器中的账号，等新码出现后再试。', 400, 'totp_mismatch')
const totpUsed = () =>
  fail('此动态码已使用或早于上次通过的动态码，请等待下一组动态码。', 400, 'totp_used')
const authenticatorChanged = () =>
  fail('验证器绑定已变化，请点击「重新开始」。', 409, 'authenticator_changed')
const failedAttempt = (current, failure) =>
  current.attempts >= maxAttempts ? attemptLimit() : failure()
const unavailable = () => fail('登录服务暂不可用，请稍后重试。', 503)

function createCode() {
  const buffer = new Uint32Array(1)
  do {
    crypto.getRandomValues(buffer)
  } while (buffer[0] >= 4_294_000_000)
  return String(buffer[0] % 1_000_000).padStart(6, '0')
}

function readSession(request) {
  const bearer = /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get('Authorization') || '')
  if (bearer) return bearer[1].toLowerCase()
  const cookies = (request.headers.get('Cookie') ?? '').split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(sessionCookie + '='))
  if (cookies.length !== 1) return undefined
  const token = cookies[0].slice(sessionCookie.length + 1)
  return validToken(token) ? token : undefined
}

const desktopOrigin = 'https://desktop.chat-demo.localhost'

const withAuthCors = (response, request) => {
  const origin = request.headers.get('Origin')
  if (origin !== desktopOrigin) return response
  const headers = new Headers(response.headers)
  headers.set('Access-Control-Allow-Origin', desktopOrigin)
  headers.append('Vary', 'Origin')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

const cookieValue = (value, age) =>
  `${sessionCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${age}`

export const accountAuthEnabled = (env) => env.APP_ACCOUNT_AUTH === 'on'
export const isAccountAuthPath = (path) => path.startsWith(pathPrefix)

export function parseAdminEmails(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const seen = new Set()
  const out = []
  for (const part of raw.split(/[\s,;]+/)) {
    const email = part.trim().toLowerCase()
    if (
      email &&
      email.length <= 254 &&
      !/[\x00-\x1f\x7f]/.test(email) &&
      /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email) &&
      !seen.has(email)
    ) {
      seen.add(email)
      out.push(email)
    }
  }
  return out
}

export async function resolveEnvAdminIds(env) {
  const secret = env?.APP_AUTH_SECRET
  if (typeof secret !== 'string' || secret.length < 32) return new Set()
  const emails = parseAdminEmails(env?.APP_ADMIN_EMAILS)
  if (!emails.length) return new Set()
  const ids = await Promise.all(emails.map((email) => hmac(secret, `email:${email}`)))
  return new Set(ids)
}

const store = (env) => env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('accounts'))

function isConfigured(env) {
  return env.APP_AUTH_STORE && env.APP_AUTH_SECRET?.length >= 32 && emailDeliveryConfigured(env)
}

async function callStore(env, action, body) {
  return store(env).fetch(`https://app-auth.internal/${action}`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export async function resolveAccountSessionInfo(request, env) {
  const token = readSession(request)
  if (!token || !isConfigured(env)) return null
  try {
    const envAdminIds = [...(await resolveEnvAdminIds(env))]
    const result = await callStore(env, 'session', { token, envAdminIds })
    if (!result.ok) return null
    const data = await result.json()
    if (data.authenticated === true && typeof data.accountId === 'string' && data.accountId) {
      return { accountId: data.accountId, isAdmin: Boolean(data.isAdmin) }
    }
    return null
  } catch {
    return null
  }
}

export async function resolveAccountSession(request, env) {
  return (await resolveAccountSessionInfo(request, env))?.accountId ?? null
}

export async function verifyAccountSession(request, env) {
  return Boolean(await resolveAccountSession(request, env))
}

async function readBody(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json' || !request.body)
    return null
  const reader = request.body.getReader()
  const buffer = new Uint8Array(2048)
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (length + value.length > buffer.length) {
        void reader.cancel().catch(() => {})
        return null
      }
      buffer.set(value, length)
      length += value.length
    }
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)))
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

export async function handleAccountAuth(request, env, ctx) {
  const url = new URL(request.url)
  const origin = request.headers.get('Origin')
  if (request.method === 'OPTIONS' && origin === desktopOrigin) {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': desktopOrigin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      },
    })
  }
  const action = url.pathname.slice(pathPrefix.length)
  if (action === 'status' && request.method === 'GET') {
    if (!accountAuthEnabled(env)) return withAuthCors(ok({ enabled: false }), request)
    if (!isConfigured(env)) return withAuthCors(unavailable(), request)
    const session = await resolveAccountSessionInfo(request, env)
    return withAuthCors(
      ok({
        enabled: true,
        authenticated: Boolean(session),
        ...(session ? { isAdmin: session.isAdmin } : {}),
      }),
      request
    )
  }
  if (!accountAuthEnabled(env)) return withAuthCors(fail('账号登录尚未启用。', 404), request)
  if (!isConfigured(env)) return withAuthCors(unavailable(), request)
  if (request.method !== 'POST' || (origin !== url.origin && origin !== desktopOrigin)) {
    return withAuthCors(fail('请求来源无效。', 403), request)
  }
  if (!['email/send', 'email/verify', 'totp/verify', 'totp/recover', 'logout'].includes(action)) {
    return withAuthCors(fail('请求不存在。', 404), request)
  }
  const body = await readBody(request)
  if (!body) return withAuthCors(fail('请求内容无效。', 400), request)
  try {
    if (action === 'logout') {
      const token = readSession(request)
      if (token) {
        const result = await callStore(env, action, { token })
        if (!result.ok) return withAuthCors(unavailable(), request)
      }
      return withAuthCors(json({ ok: true }, 200, { 'Set-Cookie': cookieValue('', 0) }), request)
    }
    body.ip = request.headers.get('CF-Connecting-IP') || 'unknown'
    const result = await callStore(env, action, body)
    if (action === 'email/send' && result.ok) {
      recordAnalyticsEvent(env, ctx, { metric: 'email_sent' })
    }
    if (action !== 'totp/verify' || !result.ok) return withAuthCors(result, request)
    const { token, recoveryCodes, isAdmin, accountId } = await result.json()
    if (!validToken(token)) return withAuthCors(unavailable(), request)
    recordAnalyticsEvent(env, ctx, {
      metrics: recoveryCodes ? ['login_register', 'login_success'] : ['login_success'],
      accountId,
    })
    return withAuthCors(
      json(
        {
          ok: true,
          recoveryCodes,
          isAdmin: Boolean(isAdmin),
          ...(origin === desktopOrigin ? { token } : {}),
        },
        200,
        { 'Set-Cookie': cookieValue(token, sessionLifetime) }
      ),
      request
    )
  } catch {
    return withAuthCors(unavailable(), request)
  }
}

export class AppAuthStore {
  constructor(ctx, env) {
    this.db = ctx.storage.sql
    this.storage = ctx.storage
    this.env = env
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS authenticators (
        email_id TEXT PRIMARY KEY, sealed TEXT NOT NULL, last_counter INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS challenges (
        id TEXT PRIMARY KEY, email_id TEXT NOT NULL, stage TEXT NOT NULL,
        expires INTEGER NOT NULL, code_hash TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS authenticator_setup (
        challenge_id TEXT PRIMARY KEY, sealed TEXT NOT NULL, replaces TEXT
      );
      CREATE TABLE IF NOT EXISTS recovery_codes (
        email_id TEXT NOT NULL, code_hash TEXT NOT NULL, PRIMARY KEY (email_id, code_hash)
      );
      CREATE TABLE IF NOT EXISTS account_sessions (
        id TEXT PRIMARY KEY, email_id TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sends (bucket TEXT NOT NULL, sent_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS email_quota_pause (
        id INTEGER PRIMARY KEY CHECK (id = 1), resumes_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_roles (
        email_id TEXT PRIMARY KEY, granted_by TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS account_meta (
        email_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, last_login_at INTEGER NOT NULL,
        login_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS app_auth_send_limit ON sends (bucket, sent_at);
      CREATE INDEX IF NOT EXISTS app_auth_send_expiry ON sends (sent_at);
      CREATE INDEX IF NOT EXISTS app_auth_challenge_expiry ON challenges (expires);
      CREATE INDEX IF NOT EXISTS account_session_expiry ON account_sessions (expires);
      CREATE INDEX IF NOT EXISTS account_session_owner ON account_sessions (email_id);
    `)
  }

  async fetch(request) {
    const action = new URL(request.url).pathname
    if (action.startsWith('/__publish/')) {
      return handlePublishStoreRequest(this.db, this.storage, request, this.env.APP_AUTH_SECRET || '')
    }
    if (action.startsWith('/__reports/')) {
      return handleDailyReportsStoreRequest(
        this.db,
        this.storage,
        request,
        this.env.APP_AUTH_SECRET || ''
      )
    }
    if (action.startsWith('/__admin/')) {
      return handleAdminAccountsStoreRequest(this.db, this.storage, request, this.env)
    }
    if (action.startsWith('/__analytics/')) {
      return handleAnalyticsStoreRequest(this.db, this.storage, request)
    }
    if (action.startsWith('/__logs/')) {
      return handleClientLogsStoreRequest(this.db, this.storage, request)
    }
    const body = await request.json()
    switch (action) {
      case '/email/send':
        return this.sendEmail(body)
      case '/email/verify':
        return this.verifyEmail(body)
      case '/totp/verify':
        return this.verifyTotp(body)
      case '/totp/recover':
        return this.recover(body)
      case '/session': {
        const row = this.row(
          'SELECT email_id FROM account_sessions WHERE id = ? AND expires > ?',
          await sha256(body.token),
          nowSeconds()
        )
        const envAdminIds = Array.isArray(body.envAdminIds) ? body.envAdminIds : []
        const isAdmin = row ? this.isAccountAdmin(row.email_id, envAdminIds) : false
        return ok({
          authenticated: Boolean(row),
          accountId: row?.email_id ?? null,
          isAdmin,
        })
      }
      case '/logout':
        this.db.exec('DELETE FROM account_sessions WHERE id = ?', await sha256(body.token))
        return ok()
      default:
        return fail('请求不存在。', 404)
    }
  }

  row(query, ...bindings) {
    return this.db.exec(query, ...bindings).toArray()[0]
  }

  isAccountAdmin(emailId, envAdminIds = []) {
    if (envAdminIds.includes(emailId)) return true
    return Boolean(this.row('SELECT 1 AS ok FROM admin_roles WHERE email_id = ?', emailId))
  }

  reserveEmailSend(target, ip, now) {
    const paused = this.row(
      'SELECT resumes_at FROM email_quota_pause WHERE id = 1 AND resumes_at > ?',
      now
    )
    if (
      paused ||
      this.reachedSendLimit('email', now - day, dailyEmailLimit) ||
      this.reachedSendLimit('email', now - quotaWindow, monthlyEmailLimit)
    ) {
      return 'quota'
    }
    const destination = `email:target:${target}`
    const limits = [
      [destination, now - 60, 1],
      [destination, now - day, 5],
      [`email:ip:${ip}`, now - day, 15],
    ]
    if (limits.some(([bucket, since, limit]) => this.reachedSendLimit(bucket, since, limit)))
      return 'rate'
    for (const bucket of [destination, `email:ip:${ip}`, 'email']) {
      this.db.exec('INSERT INTO sends (bucket, sent_at) VALUES (?, ?)', bucket, now)
    }
    return 'reserved'
  }

  reachedSendLimit(bucket, since, limit) {
    return (
      this.row(
        'SELECT count(*) AS total FROM sends WHERE bucket = ? AND sent_at > ?',
        bucket,
        since
      ).total >= limit
    )
  }

  pauseEmailUntilQuotaResets(result) {
    const date = new Date(Date.now())
    const year = date.getUTCFullYear()
    const month = date.getUTCMonth()
    const reset =
      result === 'daily-quota'
        ? Date.UTC(year, month, date.getUTCDate() + 1)
        : Date.UTC(year, month + 1, 1)
    this.db.exec(
      `INSERT INTO email_quota_pause (id, resumes_at) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET resumes_at = MAX(resumes_at, excluded.resumes_at)`,
      reset / 1000
    )
  }

  emailCodeHash(challenge, code) {
    return hmac(this.env.APP_AUTH_SECRET, `code:${challenge}:email:${code}`)
  }

  recoveryHash(emailId, code) {
    return hmac(this.env.APP_AUTH_SECRET, `recovery:${emailId}:${code}`)
  }

  challengeError(id, stage) {
    const current = this.row('SELECT * FROM challenges WHERE id = ?', id)
    if (!current || current.stage !== stage) return inactiveChallenge()
    if (current.expires <= nowSeconds()) return expired()
    return null
  }

  reserveAttempt(id, stages) {
    const current = this.row('SELECT * FROM challenges WHERE id = ?', id)
    if (!current || !stages.includes(current.stage)) return { error: inactiveChallenge() }
    if (current.expires <= nowSeconds()) return { error: expired() }
    if (current.attempts >= maxAttempts) return { error: attemptLimit() }
    this.db.exec('UPDATE challenges SET attempts = attempts + 1 WHERE id = ?', id)
    return { current: { ...current, attempts: current.attempts + 1 } }
  }

  async sendEmail({ email, ip }) {
    email = typeof email === 'string' ? email.trim().toLowerCase() : ''
    if (
      email.length > 254 ||
      /[\x00-\x1f\x7f]/.test(email) ||
      !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email) ||
      !acceptsEmailRecipient(this.env, email)
    ) {
      return fail('请输入有效的邮箱地址。', 400)
    }
    const challenge = opaqueToken()
    const code = createCode()
    const [emailId, ipId, hash] = await Promise.all([
      hmac(this.env.APP_AUTH_SECRET, `email:${email}`),
      hmac(this.env.APP_AUTH_SECRET, `ip:${ip}`),
      this.emailCodeHash(challenge, code),
    ])
    const now = nowSeconds()
    const reserved = this.storage.transactionSync(() => {
      this.db.exec('DELETE FROM sends WHERE sent_at <= ?', now - quotaWindow)
      this.db.exec('DELETE FROM challenges WHERE expires <= ?', now)
      this.db.exec(
        'DELETE FROM authenticator_setup WHERE challenge_id NOT IN (SELECT id FROM challenges)'
      )
      this.db.exec('DELETE FROM account_sessions WHERE expires <= ?', now)
      return this.reserveEmailSend(emailId, ipId, now)
    })
    if (reserved === 'quota') return emailQuotaReached()
    if (reserved === 'rate') return throttled()
    let delivery
    try {
      delivery = await sendLoginEmail(this.env, email, code)
    } catch {
      return fail('邮箱验证码发送失败，请稍后重试。', 502)
    }
    if (delivery === 'daily-quota' || delivery === 'monthly-quota') {
      this.pauseEmailUntilQuotaResets(delivery)
      return emailQuotaReached()
    }
    if (delivery === 'rate-limit') return throttled()
    this.db.exec(
      "INSERT INTO challenges (id, email_id, stage, expires, code_hash) VALUES (?, ?, 'email', ?, ?)",
      challenge,
      emailId,
      nowSeconds() + otpLifetime,
      hash
    )
    return ok({ challenge })
  }

  async verifyEmail({ challenge, code }) {
    if (!validToken(challenge) || !validCode(code)) return invalidCode()
    const hash = await this.emailCodeHash(challenge, code)
    const { current, error } = this.storage.transactionSync(() =>
      this.reserveAttempt(challenge, ['email'])
    )
    if (error) return error
    if (!equalCode(current.code_hash, hash)) return failedAttempt(current, invalidCode)

    const setup = await createAuthenticator(this.env.APP_AUTH_SECRET, current.email_id)
    return this.storage.transactionSync(() => {
      const error = this.challengeError(challenge, 'email')
      if (error) return error
      const account = this.authenticator(current.email_id)
      return this.advanceChallenge(challenge, account ? null : setup)
    })
  }

  authenticator(emailId) {
    return this.row('SELECT * FROM authenticators WHERE email_id = ?', emailId)
  }

  advanceChallenge(challenge, setup, replaces = null) {
    const next = opaqueToken()
    this.db.exec(
      "UPDATE challenges SET id = ?, stage = ?, expires = ?, code_hash = '', attempts = 0 WHERE id = ?",
      next,
      setup ? 'setup' : 'totp',
      nowSeconds() + otpLifetime,
      challenge
    )
    if (setup) {
      this.db.exec(
        'INSERT INTO authenticator_setup (challenge_id, sealed, replaces) VALUES (?, ?, ?)',
        next,
        setup.sealed,
        replaces
      )
    }
    return ok({ challenge: next, setupKey: setup?.setupKey })
  }

  async recover({ challenge, code }) {
    const normalized = normalizeRecoveryCode(code)
    if (!validToken(challenge) || !normalized) return invalidCode()
    const { current, error } = this.storage.transactionSync(() =>
      this.reserveAttempt(challenge, ['totp'])
    )
    if (error) return error
    const [hash, setup] = await Promise.all([
      this.recoveryHash(current.email_id, normalized),
      createAuthenticator(this.env.APP_AUTH_SECRET, current.email_id),
    ])
    return this.storage.transactionSync(() => {
      const error = this.challengeError(challenge, 'totp')
      if (error) return error
      const account = this.authenticator(current.email_id)
      const unused = this.row(
        'DELETE FROM recovery_codes WHERE email_id = ? AND code_hash = ? RETURNING code_hash',
        current.email_id,
        hash
      )
      if (!account || !unused) return failedAttempt(current, invalidCode)
      return this.advanceChallenge(challenge, setup, account.sealed)
    })
  }

  async verifyTotp({ challenge, code }) {
    if (!validToken(challenge) || !validCode(code)) return invalidCode()
    const { current, error } = this.storage.transactionSync(() =>
      this.reserveAttempt(challenge, ['setup', 'totp'])
    )
    if (error) return error
    const isSetup = current.stage === 'setup'
    const factor = isSetup
      ? this.row('SELECT * FROM authenticator_setup WHERE challenge_id = ?', challenge)
      : this.authenticator(current.email_id)
    if (!factor) return authenticatorChanged()

    const seed = await openAuthenticator(this.env.APP_AUTH_SECRET, current.email_id, factor.sealed)
    const counter = await matchTotp(seed, code, nowSeconds())
    if (counter === null) return failedAttempt(current, totpMismatch)
    const token = opaqueToken()
    const tokenId = await sha256(token)
    const recoveryCodes = isSetup ? createRecoveryCodes() : []
    const recoveryHashes = await Promise.all(
      recoveryCodes.map((value) =>
        this.recoveryHash(current.email_id, normalizeRecoveryCode(value))
      )
    )

    const envAdminIds = [...(await resolveEnvAdminIds(this.env))]

    return this.storage.transactionSync(() => {
      const error = this.challengeError(challenge, current.stage)
      if (error) return error
      const emailId = current.email_id
      const account = this.authenticator(emailId)
      if (isSetup) {
        if ((account?.sealed ?? null) !== factor.replaces) return authenticatorChanged()
        this.installAuthenticator(emailId, factor.sealed, counter, recoveryHashes)
        this.db.exec('DELETE FROM authenticator_setup WHERE challenge_id = ?', challenge)
      } else {
        if (!account || account.sealed !== factor.sealed) return authenticatorChanged()
        if (counter <= account.last_counter) return failedAttempt(current, totpUsed)
        this.db.exec(
          'UPDATE authenticators SET last_counter = ? WHERE email_id = ?',
          counter,
          emailId
        )
      }
      const now = nowSeconds()
      this.db.exec('DELETE FROM challenges WHERE id = ?', challenge)
      this.db.exec(
        'INSERT INTO account_sessions (id, email_id, expires) VALUES (?, ?, ?)',
        tokenId,
        emailId,
        now + sessionLifetime
      )
      this.db.exec(
        `INSERT INTO account_meta (email_id, created_at, last_login_at, login_count)
         VALUES (?, ?, ?, 1)
         ON CONFLICT(email_id) DO UPDATE SET
           last_login_at = excluded.last_login_at,
           login_count = account_meta.login_count + 1`,
        emailId,
        now,
        now
      )
      const isAdmin = this.isAccountAdmin(emailId, envAdminIds)
      return ok({
        token,
        recoveryCodes: isSetup ? recoveryCodes : undefined,
        isAdmin,
        accountId: emailId,
      })
    })
  }

  installAuthenticator(emailId, sealed, counter, recoveryHashes) {
    this.db.exec(
      `INSERT INTO authenticators (email_id, sealed, last_counter) VALUES (?, ?, ?)
       ON CONFLICT(email_id) DO UPDATE SET sealed = excluded.sealed, last_counter = excluded.last_counter`,
      emailId,
      sealed,
      counter
    )
    this.db.exec('DELETE FROM account_sessions WHERE email_id = ?', emailId)
    this.db.exec('DELETE FROM recovery_codes WHERE email_id = ?', emailId)
    for (const hash of recoveryHashes) {
      this.db.exec('INSERT INTO recovery_codes (email_id, code_hash) VALUES (?, ?)', emailId, hash)
    }
    ensureUserProfile(this.db, emailId)
  }
}
