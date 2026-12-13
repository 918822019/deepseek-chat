import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { matchTotp } from './app-auth-crypto.mjs'
import { sendQqSmtpEmail } from './app-auth-smtp.mjs'
import worker, { AppAuthStore } from './web-worker.mjs'

const origin = 'https://chat.example.test'
const wrongCode = (code) => (code === '000000' ? '000001' : '000000')
const email = 'owner@example.test'

function authenticatorCode(setupKey, seconds = Date.now() / 1000) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bits = [...setupKey]
    .map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0'))
    .join('')
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => Number.parseInt(byte, 2)))
  const message = Buffer.alloc(8)
  message.writeBigUInt64BE(BigInt(Math.floor(seconds / 30)))
  const digest = createHmac('sha1', key).update(message).digest()
  const offset = digest.at(-1) & 15
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

function setup(t, nvidiaFetch) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const storage = {
    sql: {
      exec(query, ...bindings) {
        if (!bindings.length) return db.exec(query)
        const statement = db.prepare(query)
        if (query.startsWith('SELECT') || query.includes('RETURNING')) {
          return { toArray: () => statement.all(...bindings) }
        }
        statement.run(...bindings)
      },
    },
    transactionSync(callback) {
      db.exec('BEGIN')
      try {
        const result = callback()
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  }
  const env = {
    APP_ACCOUNT_AUTH: 'on',
    APP_AUTH_SECRET: 'local-test-secret-used-only-with-no-network',
    APP_ACCESS_KEY: 'legacy-password',
    RESEND_API_KEY: 'test-mail-key',
    APP_AUTH_EMAIL_FROM: 'app@example.test',
    ASSETS: {
      async fetch() {
        return new Response('app')
      },
    },
  }
  const store = new AppAuthStore({ storage }, env)
  env.APP_AUTH_STORE = {
    idFromName: (name) => name,
    get: () => ({ fetch: (url, init) => store.fetch(new Request(url, init)) }),
  }

  const emails = []
  let quotaError
  t.mock.method(Date, 'now', () => currentTime)
  let currentTime = new Date('2026-12-09T00:00:00Z').valueOf()
  const advance = (seconds) => {
    currentTime += seconds * 1000
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (nvidiaFetch && url.startsWith('https://integrate.api.nvidia.com/')) {
      return nvidiaFetch(url, init)
    }
    assert.equal(url, 'https://api.resend.com/emails')
    const data = JSON.parse(init.body)
    emails.push({ email: data.to[0], code: /\d{6}/.exec(data.text)[0] })
    if (quotaError) return Response.json({ name: quotaError }, { status: 429 })
    return Response.json({ id: 'test-email' })
  })

  function seedSends(count, recent) {
    db.prepare(
      `WITH RECURSIVE requests(number) AS (
        SELECT 1 UNION ALL SELECT number + 1 FROM requests WHERE number < ?
      )
      INSERT INTO sends (bucket, sent_at)
      SELECT 'email', ? - CASE WHEN ? THEN 10 ELSE (((number - 1) / 80 + 1) * 86400 + 10) END
      FROM requests`
    ).run(count, Math.floor(Date.now() / 1000), recent ? 1 : 0)
  }

  async function request(path, { body, cookie, site = origin, ...extraHeaders } = {}) {
    const headers = new Headers(extraHeaders)
    if (body) {
      headers.set('Origin', site)
      headers.set('Content-Type', 'application/json')
    }
    if (cookie) headers.set('Cookie', cookie)
    return worker.fetch(
      new Request(origin + path, {
        headers,
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      }),
      env
    )
  }

  const call = (action, body, options) => request('/api/app-auth/' + action, { ...options, body })
  const status = async (cookie) => (await request('/api/app-auth/status', { cookie })).json()

  async function verifyEmail(email) {
    const sent = await call('email/send', { email })
    assert.equal(sent.status, 200)
    const { challenge } = await sent.json()
    const checked = await call('email/verify', { challenge, code: emails.at(-1).code })
    assert.equal(checked.status, 200)
    return checked.json()
  }

  async function enroll() {
    const { challenge, setupKey } = await verifyEmail(email)
    assert.match(setupKey, /^[A-Z2-7]{32}$/)
    const response = await call('totp/verify', { challenge, code: authenticatorCode(setupKey) })
    assert.equal(response.status, 200)
    const { recoveryCodes } = await response.json()
    assert.equal(new Set(recoveryCodes).size, 8)
    return { setupKey, recoveryCodes, cookie: response.headers.get('Set-Cookie').split(';')[0] }
  }

  return {
    advance,
    call,
    emails,
    env,
    request,
    status,
    verifyEmail,
    enroll,
    seedSends,
    setQuotaError: (error) => {
      quotaError = error
    },
  }
}

test('matches the RFC 6238 SHA-1 test vector at six digits', async () => {
  const seed = new TextEncoder().encode('12345678901234567890')
  assert.equal(await matchTotp(seed, '287082', 59), 1)
  assert.equal(await matchTotp(seed, '287082', 120), null)
})

test('a logged-in browser can probe the relay, list models, and chat with its NVIDIA key', async (t) => {
  const forwarded = []
  const { enroll, request } = setup(t, async (url, init) => {
    forwarded.push({
      path: new URL(url).pathname,
      authorization: init.headers.get('Authorization'),
      cookie: init.headers.get('Cookie'),
    })
    if (init.body === '{}') return Response.json({ error: { message: 'Invalid body' } }, { status: 400 })
    return Response.json({ ok: true })
  })
  const { cookie } = await enroll()
  const models = '/proxy/nvidia/v1/models'
  const chat = '/proxy/nvidia/v1/chat/completions'
  const authorization = 'Bearer nvapi-test-key'

  const probe = await request(chat, { cookie, body: {} })
  assert.equal(probe.status, 400)
  assert.equal((await probe.json()).error.message, 'NVIDIA received the connection probe.')
  assert.equal((await request(models, { cookie, Authorization: authorization })).status, 200)
  assert.equal((await request(chat, { cookie, Authorization: authorization, body: { model: 'test' } })).status, 200)
  assert.deepEqual(forwarded, [
    { path: '/v1/chat/completions', authorization: null, cookie: null },
    { path: '/v1/models', authorization, cookie: null },
    { path: '/v1/chat/completions', authorization, cookie: null },
  ])
})

test('requires email and a verified authenticator, and rejects duplicate completion and code reuse', async (t) => {
  const { advance, call, emails, request, status, verifyEmail } = setup(t)
  const denied = await request('/proxy/nvidia/v1/models', { 'X-App-Key': 'legacy-password' })
  assert.equal(denied.status, 401)
  assert.equal((await denied.json()).error.code, 'app_session_required')
  assert.equal((await call('email/send', { email }, { site: 'https://other.test' })).status, 403)
  assert.equal(emails.length, 0)

  const start = await call('email/send', { email: ' Owner@Example.Test ' })
  const { challenge: beforeEmail } = await start.json()
  assert.equal(emails[0].email, email)
  assert.equal((await call('totp/verify', { challenge: beforeEmail, code: '123456' })).status, 400)
  const verified = await call('email/verify', { challenge: beforeEmail, code: emails[0].code })
  const { challenge, setupKey } = await verified.json()
  assert.equal(verified.headers.has('Set-Cookie'), false)
  assert.equal((await status()).authenticated, false)

  const code = authenticatorCode(setupKey)
  const completed = await Promise.all([
    call('totp/verify', { challenge, code }),
    call('totp/verify', { challenge, code }),
  ])
  assert.deepEqual(completed.map((result) => result.status).sort(), [200, 400])
  const duplicate = completed.find((result) => !result.ok)
  assert.equal((await duplicate.json()).errorCode, 'challenge_inactive')
  const response = completed.find((result) => result.ok)
  const header = response.headers.get('Set-Cookie')
  assert.match(
    header,
    /^__Host-deepseek-account=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Lax; Secure;/
  )
  const cookie = header.split(';')[0]
  assert.equal((await response.json()).recoveryCodes.length, 8)
  assert.equal((await status(cookie)).authenticated, true)
  assert.equal((await request('/api/zlibrary/status', { cookie })).status, 200)
  assert.equal((await call('logout', {}, { cookie })).status, 200)
  assert.equal((await status(cookie)).authenticated, false)

  advance(61)
  const returning = await verifyEmail(email)
  assert.equal(returning.setupKey, undefined)
  advance(61)
  const concurrent = await verifyEmail(email)
  const loginCode = authenticatorCode(setupKey)
  const result = await call('totp/verify', {
    challenge: returning.challenge,
    code: loginCode,
  })
  assert.equal(result.status, 200)
  const reused = await call('totp/verify', { challenge: concurrent.challenge, code: loginCode })
  assert.equal(reused.status, 400)
  assert.equal((await reused.json()).errorCode, 'totp_used')
  assert.equal((await result.json()).recoveryCodes, undefined)
  const returningCookie = result.headers.get('Set-Cookie').split(';')[0]
  assert.equal((await status(returningCookie)).authenticated, true)
  advance(7 * 24 * 60 * 60 + 1)
  assert.equal((await status(returningCookie)).authenticated, false)
})

test('reports a mismatched authenticator code, exhausted attempts, and an expired setup separately', async (t) => {
  const { advance, call, verifyEmail } = setup(t)
  const { challenge, setupKey } = await verifyEmail(email)
  const seconds = Date.now() / 1000
  const acceptedCodes = [-30, 0, 30].map((offset) => authenticatorCode(setupKey, seconds + offset))
  const wrong = ['000000', '000001', '000002', '000003'].find(
    (code) => !acceptedCodes.includes(code)
  )

  for (let attempt = 1; attempt <= 5; attempt++) {
    const response = await call('totp/verify', { challenge, code: wrong })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).errorCode, attempt < 5 ? 'totp_mismatch' : 'attempt_limit')
  }
  const blocked = await call('totp/verify', { challenge, code: authenticatorCode(setupKey) })
  assert.equal(blocked.status, 400)
  assert.equal((await blocked.json()).errorCode, 'attempt_limit')

  advance(61)
  const fresh = await verifyEmail(email)
  advance(300)
  const expired = await call('totp/verify', {
    challenge: fresh.challenge,
    code: authenticatorCode(fresh.setupKey),
  })
  assert.equal(expired.status, 400)
  assert.equal((await expired.json()).errorCode, 'challenge_expired')
})

test('a recovery code is single use and completing replacement revokes old sessions and codes', async (t) => {
  const { advance, call, enroll, status, verifyEmail } = setup(t)
  const first = await enroll()
  advance(61)
  const { challenge } = await verifyEmail(email)
  const recovered = await call('totp/recover', {
    challenge,
    code: first.recoveryCodes[0].toLowerCase().replaceAll('-', ' '),
  })
  assert.equal(recovered.status, 200)
  assert.equal(recovered.headers.has('Set-Cookie'), false)
  const replacement = await recovered.json()
  assert.notEqual(replacement.setupKey, first.setupKey)
  assert.equal((await status(first.cookie)).authenticated, true)

  advance(61)
  const another = await verifyEmail(email)
  assert.equal(
    (
      await call('totp/recover', {
        challenge: another.challenge,
        code: first.recoveryCodes[0],
      })
    ).status,
    400
  )

  const response = await call('totp/verify', {
    challenge: replacement.challenge,
    code: authenticatorCode(replacement.setupKey),
  })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).recoveryCodes.length, 8)
  assert.equal((await status(first.cookie)).authenticated, false)
  assert.equal(
    (
      await call('totp/recover', {
        challenge: another.challenge,
        code: first.recoveryCodes[1],
      })
    ).status,
    400
  )
})

test('limits email sends and verification attempts, expires codes, and fails closed when misconfigured', async (t) => {
  const { advance, call, emails, env, request, status } = setup(t)
  const body = { email }
  const sent = await call('email/send', body)
  const { challenge } = await sent.json()
  assert.equal((await call('email/send', body)).status, 429)
  const emailCode = emails[0].code
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal(
      (await call('email/verify', { challenge, code: wrongCode(emailCode) })).status,
      400
    )
  }
  assert.equal((await call('email/verify', { challenge, code: emailCode })).status, 400)

  advance(61)
  const fresh = await call('email/send', body)
  const { challenge: expiring } = await fresh.json()
  advance(301)
  assert.equal(
    (await call('email/verify', { challenge: expiring, code: emails[1].code })).status,
    400
  )

  delete env.RESEND_API_KEY
  assert.equal((await request('/api/app-auth/status')).status, 503)
  assert.equal((await request('/api/zlibrary/status')).status, 401)
  env.APP_ACCOUNT_AUTH = 'off'
  assert.equal((await status()).enabled, false)
  assert.equal((await request('/api/zlibrary/status')).status, 200)
})

test('enforces rolling daily and monthly budgets before sending to Resend', async (t) => {
  const { advance, call, emails, seedSends } = setup(t)
  seedSends(79, true)
  const daily = await Promise.all([
    call('email/send', { email: 'a@example.test' }),
    call('email/send', { email: 'b@example.test' }),
  ])
  assert.deepEqual(daily.map((response) => response.status).sort(), [200, 429])
  assert.equal(emails.length, 1)

  advance(31 * 86400)
  seedSends(2400, false)
  const monthly = await call('email/send', { email: 'c@example.test' })
  assert.equal(monthly.status, 429)
  assert.match((await monthly.json()).error, /免费发送额度/)
  assert.equal(emails.length, 1)
  advance(86400)
  assert.equal((await call('email/send', { email: 'c@example.test' })).status, 200)
})

test('holds email when Resend reports a team quota exhausted and resumes at reset', async (t) => {
  const { advance, call, emails, setQuotaError } = setup(t)
  setQuotaError('daily_quota_exceeded')
  assert.equal((await call('email/send', { email })).status, 429)
  assert.equal((await call('email/send', { email: 'other@example.test' })).status, 429)
  assert.equal(emails.length, 1)
  advance(86400)
  setQuotaError('monthly_quota_exceeded')
  assert.equal((await call('email/send', { email })).status, 429)
  advance(86400)
  assert.equal((await call('email/send', { email: 'other@example.test' })).status, 429)
  assert.equal(emails.length, 2)
  advance(30 * 86400)
  setQuotaError(null)
  assert.equal((await call('email/send', { email })).status, 200)
  assert.equal(emails.length, 3)
})

test('preserves leading zeroes in email verification codes', async (t) => {
  const { call, emails } = setup(t)
  const random = crypto.getRandomValues.bind(crypto)
  t.mock.method(crypto, 'getRandomValues', (buffer) => {
    if (buffer instanceof Uint32Array && buffer.length === 1) {
      buffer[0] = 12345
      return buffer
    }
    return random(buffer)
  })
  const response = await call('email/send', { email })
  assert.equal(response.status, 200)
  assert.equal(emails[0].code, '012345')
  const { challenge } = await response.json()
  assert.equal((await call('email/verify', { challenge, code: '12345' })).status, 400)
  assert.equal((await call('email/verify', { challenge, code: '012345' })).status, 200)
})

test('enables QQ SMTP without a Resend configuration', async (t) => {
  const { call, env, status } = setup(t)
  delete env.RESEND_API_KEY
  delete env.APP_AUTH_EMAIL_FROM
  env.APP_AUTH_MAIL_PROVIDER = 'qq-smtp'
  env.APP_AUTH_QQ_EMAIL = 'sender@qq.com'
  env.APP_AUTH_QQ_SMTP_CODE = 'mock-authorization'
  assert.equal((await status()).enabled, true)
  assert.equal((await call('email/send', { email: 'a:b@example.test' })).status, 400)
})

test('QQ SMTP authenticates with the configured sender, delivers a UTF-8 message and closes the socket', async () => {
  const encoder = new TextEncoder()
  const writes = []
  let input
  let closed = false
  const commandReplies = [
    '250-smtp.qq.com\r\n250 AUTH LOGIN PLAIN\r\n',
    '334 VXNlcm5hbWU6\r\n',
    '334 UGFzc3dvcmQ6\r\n',
    '235 authenticated\r\n',
    '250 OK\r\n',
    '250 OK\r\n',
    '354 End data with <CRLF>.<CRLF>\r\n',
    '250 Queued\r\n',
  ]
  const socket = {
    opened: Promise.resolve(),
    closed: Promise.resolve(),
    readable: new ReadableStream({
      start(controller) {
        input = controller
        input.enqueue(encoder.encode('220 smtp.qq.com\r\n'))
      },
    }),
    writable: new WritableStream({
      write(bytes) {
        writes.push(new TextDecoder().decode(bytes))
        const reply = commandReplies.shift()
        input.enqueue(encoder.encode(reply.slice(0, 7)))
        input.enqueue(encoder.encode(reply.slice(7)))
      },
    }),
    async close() {
      closed = true
    },
  }
  const text = '登录验证码：234567'
  assert.equal(
    await sendQqSmtpEmail(socket, {
      from: 'sender@qq.com',
      to: 'user@example.test',
      subject: '登录验证',
      text,
      password: 'mock-authorization',
    }),
    'sent'
  )
  assert.deepEqual(writes.slice(1, 7), [
    'AUTH LOGIN\r\n',
    Buffer.from('sender@qq.com').toString('base64') + '\r\n',
    Buffer.from('mock-authorization').toString('base64') + '\r\n',
    'MAIL FROM:<sender@qq.com>\r\n',
    'RCPT TO:<user@example.test>\r\n',
    'DATA\r\n',
  ])
  const [headers, body] = writes[7].split('\r\n\r\n')
  assert.match(headers, /Content-Transfer-Encoding: base64/)
  assert.equal(Buffer.from(body.split('\r\n.')[0], 'base64').toString('utf8'), text)
  assert.equal(closed, true)
})
