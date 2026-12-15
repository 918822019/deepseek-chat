import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import worker, { AppAuthStore } from './web-worker.mjs'

const origin = 'https://chat.example.test'
const desktopOrigin = 'https://desktop.chat-demo.localhost'

function totpCode(setupKey, seconds = Date.now() / 1000) {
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

function setupAdminWorker(t) {
  const stores = new Map()
  const kvMap = new Map([
    ['account:user-1', '{}'],
    ['account:user-2', '{}'],
    ['other:key', '{}'],
  ])
  const env = {
    APP_ACCOUNT_AUTH: 'on',
    APP_AUTH_SECRET: 'local-test-secret-used-only-with-no-network',
    APP_ADMIN_EMAILS: ' Admin@Example.Test , second-admin@example.test ',
    RESEND_API_KEY: 'test-mail-key',
    APP_AUTH_EMAIL_FROM: 'app@example.test',
    ZLIB_STORE: {
      async get() {
        return null
      },
      async put() {},
      async delete() {},
      async list({ prefix = '' } = {}) {
        const keys = [...kvMap.keys()]
          .filter((name) => name.startsWith(prefix))
          .map((name) => ({ name }))
        return { keys, list_complete: true }
      },
    },
    ASSETS: {
      async fetch() {
        return new Response('spa-asset')
      },
    },
  }

  const createDo = (name) => {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    const storage = {
      sql: {
        exec(query, ...bindings) {
          const trimmed = query.trimStart()
          if (!bindings.length && !/^(SELECT|WITH|PRAGMA)\b/i.test(trimmed)) {
            return db.exec(query)
          }
          const statement = db.prepare(query)
          if (/^(SELECT|WITH|PRAGMA)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed)) {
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
    const instance = new AppAuthStore({ storage }, env)
    stores.set(name, instance)
    return instance
  }

  env.APP_AUTH_STORE = {
    idFromName: (name) => name,
    get: (name) => {
      const instance = stores.get(name) ?? createDo(name)
      return { fetch: (url, init) => instance.fetch(new Request(url, init)) }
    },
  }

  let currentTime = new Date('2026-12-13T10:00:00Z').valueOf()
  t.mock.method(Date, 'now', () => currentTime)
  const advance = (seconds) => {
    currentTime += seconds * 1000
  }

  const emails = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.startsWith('https://integrate.api.nvidia.com/')) {
      return Response.json({ id: 'chat-1', choices: [] })
    }
    assert.equal(url, 'https://api.resend.com/emails')
    const data = JSON.parse(init.body)
    emails.push({ email: data.to[0], code: /\d{6}/.exec(data.text)[0] })
    return Response.json({ id: 'mail-1' })
  })

  const pendingWaitUntils = []
  const ctx = {
    waitUntil(promise) {
      pendingWaitUntils.push(promise)
    },
  }
  async function flushTelemetry() {
    while (pendingWaitUntils.length) {
      const batch = pendingWaitUntils.splice(0, pendingWaitUntils.length)
      await Promise.all(batch)
    }
  }

  async function rawFetch(path, { method = 'GET', body, cookie, token, site = origin, ...extra } = {}) {
    const headers = new Headers(extra)
    if (site) headers.set('Origin', site)
    if (cookie) headers.set('Cookie', cookie)
    if (token) headers.set('Authorization', `Bearer ${token}`)
    if (body !== undefined) {
      headers.set('Content-Type', 'application/json')
      if (method === 'GET') method = 'POST'
    }
    const response = await worker.fetch(
      new Request(`${origin}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      env,
      ctx
    )
    await flushTelemetry()
    return response
  }

  async function signIn(email, asDesktop = false) {
    const reqOrigin = asDesktop ? desktopOrigin : origin
    const sent = await (
      await rawFetch('/api/app-auth/email/send', { body: { email }, site: reqOrigin })
    ).json()
    assert.equal(sent.ok, true)
    const code = emails.at(-1).code
    const verified = await (
      await rawFetch('/api/app-auth/email/verify', {
        body: { challenge: sent.challenge, code },
        site: reqOrigin,
      })
    ).json()
    assert.equal(verified.ok, true)
    const done = await rawFetch('/api/app-auth/totp/verify', {
      body: {
        challenge: verified.challenge,
        code: totpCode(verified.setupKey, currentTime / 1000),
      },
      site: reqOrigin,
    })
    const payload = await done.json()
    assert.equal(payload.ok, true)
    return {
      cookie: done.headers.get('Set-Cookie').split(';')[0],
      token: payload.token ?? '',
      isAdmin: payload.isAdmin,
      asDesktop,
    }
  }

  return { advance, env, rawFetch, signIn }
}

test('enforces admin authorization, collects overview telemetry, manages roles/sessions, and moderates publications', async (t) => {
  const { rawFetch, signIn } = setupAdminWorker(t)

  // 1. Unauthenticated access must fail with 401
  assert.equal((await rawFetch('/api/admin/overview')).status, 401)
  assert.equal((await rawFetch('/api/admin/users')).status, 401)
  assert.equal((await rawFetch('/api/admin/publications')).status, 401)
  assert.equal(
    (await rawFetch('/api/admin/roles', { body: { action: 'grant', target: 'x' } })).status,
    401
  )

  // 2. Regular user logs in -> not admin, receives 403 on all admin routes
  const regularUser = await signIn('user@example.test')
  assert.equal(regularUser.isAdmin, false)

  const userStatus = await (await rawFetch('/api/app-auth/status', { cookie: regularUser.cookie })).json()
  assert.equal(userStatus.authenticated, true)
  assert.equal(userStatus.isAdmin, false)

  assert.equal((await rawFetch('/api/admin/overview', { cookie: regularUser.cookie })).status, 403)
  assert.equal((await rawFetch('/api/admin/users', { cookie: regularUser.cookie })).status, 403)
  assert.equal((await rawFetch('/api/admin/publications', { cookie: regularUser.cookie })).status, 403)
  assert.equal(
    (
      await rawFetch('/api/admin/roles', {
        cookie: regularUser.cookie,
        body: { action: 'grant', target: 'user@example.test' },
      })
    ).status,
    403
  )

  // 3. Env-configured admin logs in (desktop Bearer mode) -> isAdmin true
  const envAdmin = await signIn('admin@example.test', true)
  assert.equal(envAdmin.isAdmin, true)
  assert.ok(envAdmin.token)

  const adminStatus = await (
    await rawFetch('/api/app-auth/status', { token: envAdmin.token, site: desktopOrigin })
  ).json()
  assert.equal(adminStatus.authenticated, true)
  assert.equal(adminStatus.isAdmin, true)

  // Foreign origin must be blocked
  assert.equal(
    (await rawFetch('/api/admin/overview', { token: envAdmin.token, site: 'https://evil.test' }))
      .status,
    403
  )

  // 4. Generate activity across features as regularUser
  const meRes = await (await rawFetch('/api/reports/me', { cookie: regularUser.cookie })).json()
  assert.equal(meRes.ok, true)
  const regularShareId = meRes.profile.shareId

  const adminMeRes = await (
    await rawFetch('/api/reports/me', { token: envAdmin.token, site: desktopOrigin })
  ).json()
  assert.equal(adminMeRes.ok, true)
  const adminShareId = adminMeRes.profile.shareId

  const pubRes = await rawFetch('/api/publish', {
    cookie: regularUser.cookie,
    body: {
      kind: 'notes',
      title: 'Public Study Note',
      content: '# Hello Admin\n\nSome markdown body.',
      visibility: 'public',
    },
  })
  assert.equal(pubRes.status, 201)
  const createdPub = (await pubRes.json()).item

  // View published page
  const viewRes = await rawFetch(`/p/${createdPub.slug}`)
  assert.equal(viewRes.status, 200)

  // Share a daily report
  const shareRes = await rawFetch('/api/reports/share', {
    cookie: regularUser.cookie,
    body: {
      recipientShareId: adminShareId,
      report: {
        day: '2026-12-13',
        entries: [
          {
            kind: 'practice',
            title: '',
            question: '行测资料分析专项',
            time: '09:30',
            score: null,
            turns: [
              {
                time: '09:30',
                action: 'study',
                learner: '请出题练习增长率计算',
                tutor: '题目：2025年营收120亿元，同比增长20%…',
              },
            ],
          },
        ],
      },
    },
  })
  assert.equal(shareRes.status, 200)

  // NVIDIA chat relay call
  const chatRes = await rawFetch('/proxy/nvidia/v1/chat/completions', {
    cookie: regularUser.cookie,
    Authorization: 'Bearer nvapi-test-key',
    body: { model: 'deepseek-ai/deepseek-v3', messages: [] },
  })
  assert.equal(chatRes.status, 200)

  // 5. Fetch overview and verify aggregated metrics
  const overviewRes = await rawFetch('/api/admin/overview?days=7', {
    token: envAdmin.token,
    site: desktopOrigin,
  })
  assert.equal(overviewRes.status, 200)
  const overview = await overviewRes.json()
  assert.equal(overview.ok, true)
  assert.equal(overview.days, 7)
  assert.equal(overview.accounts.totalUsers, 2)
  assert.equal(overview.accounts.newUsers7d, 2)
  assert.equal(overview.accounts.activeSessions, 2)
  assert.equal(overview.accounts.adminCount, 2)
  assert.equal(overview.accounts.envAdminCount, 2)
  assert.equal(overview.accounts.emailQuota.dailyUsed, 2)
  assert.equal(overview.publications.total, 1)
  assert.equal(overview.publications.totalViews, 1)
  assert.equal(overview.publications.byKind.notes, 1)
  assert.equal(overview.reports.totalSnapshots, 1)
  assert.equal(overview.reports.totalDeliveries, 1)
  assert.equal(overview.reports.directDeliveries, 1)
  assert.equal(overview.activity.dauToday, 2)
  assert.equal(overview.activity.totals.nvidiaChat, 1)
  assert.equal(overview.activity.totals.publishCreate, 1)
  assert.equal(overview.activity.totals.publishView, 1)
  assert.equal(overview.activity.totals.reportShare, 1)
  assert.equal(overview.activity.totals.loginRegister, 2)
  assert.equal(overview.activity.series.length, 7)
  assert.equal(overview.zlibrary.configured, true)
  assert.equal(overview.zlibrary.boundAccounts, 2)

  // 6. Users listing & search
  const usersRes = await (
    await rawFetch('/api/admin/users', { token: envAdmin.token, site: desktopOrigin })
  ).json()
  assert.equal(usersRes.ok, true)
  assert.equal(usersRes.total, 2)
  const foundRegular = usersRes.users.find((u) => u.shareId === regularShareId)
  const foundAdmin = usersRes.users.find((u) => u.shareId === adminShareId)
  assert.equal(foundRegular.isAdmin, false)
  assert.equal(foundRegular.adminSource, null)
  assert.equal(foundAdmin.isAdmin, true)
  assert.equal(foundAdmin.adminSource, 'env')
  assert.equal(foundAdmin.isSelf, true)

  const searchByEmail = await (
    await rawFetch('/api/admin/users?q=user@example.test', {
      token: envAdmin.token,
      site: desktopOrigin,
    })
  ).json()
  assert.equal(searchByEmail.total, 1)
  assert.equal(searchByEmail.users[0].shareId, regularShareId)

  // 7. Dynamic role grant & revoke
  const unknownGrant = await rawFetch('/api/admin/roles', {
    token: envAdmin.token,
    site: desktopOrigin,
    body: { action: 'grant', target: 'nobody@example.test' },
  })
  assert.equal(unknownGrant.status, 404)

  const grantRes = await rawFetch('/api/admin/roles', {
    token: envAdmin.token,
    site: desktopOrigin,
    body: { action: 'grant', target: regularShareId },
  })
  assert.equal(grantRes.status, 200)
  const grantBody = await grantRes.json()
  assert.equal(grantBody.user.isAdmin, true)
  assert.equal(grantBody.user.adminSource, 'db')

  // Regular user is now admin
  const promotedStatus = await (
    await rawFetch('/api/app-auth/status', { cookie: regularUser.cookie })
  ).json()
  assert.equal(promotedStatus.isAdmin, true)
  assert.equal((await rawFetch('/api/admin/overview', { cookie: regularUser.cookie })).status, 200)

  // Cannot revoke env admin or self
  assert.equal(
    (
      await rawFetch('/api/admin/roles', {
        cookie: regularUser.cookie,
        body: { action: 'revoke', target: adminShareId },
      })
    ).status,
    400
  )
  assert.equal(
    (
      await rawFetch('/api/admin/roles', {
        cookie: regularUser.cookie,
        body: { action: 'revoke', target: regularShareId },
      })
    ).status,
    400
  )

  // Env admin revokes regular user's dynamic admin role
  const revokeRoleRes = await rawFetch('/api/admin/roles', {
    token: envAdmin.token,
    site: desktopOrigin,
    body: { action: 'revoke', target: regularShareId },
  })
  assert.equal(revokeRoleRes.status, 200)
  assert.equal((await rawFetch('/api/admin/overview', { cookie: regularUser.cookie })).status, 403)

  // 8. Force logout sessions
  assert.equal(
    (
      await rawFetch('/api/admin/users/revoke-sessions', {
        token: envAdmin.token,
        site: desktopOrigin,
        body: { shareId: adminShareId },
      })
    ).status,
    400
  )
  const logoutRes = await rawFetch('/api/admin/users/revoke-sessions', {
    token: envAdmin.token,
    site: desktopOrigin,
    body: { shareId: regularShareId },
  })
  assert.equal(logoutRes.status, 200)
  assert.equal((await logoutRes.json()).revokedCount, 1)

  const afterLogoutStatus = await (
    await rawFetch('/api/app-auth/status', { cookie: regularUser.cookie })
  ).json()
  assert.equal(afterLogoutStatus.authenticated, false)

  // 9. Publications listing & admin deletion
  const pubsList = await (
    await rawFetch('/api/admin/publications?kind=notes', {
      token: envAdmin.token,
      site: desktopOrigin,
    })
  ).json()
  assert.equal(pubsList.ok, true)
  assert.equal(pubsList.total, 1)
  assert.equal(pubsList.items[0].slug, createdPub.slug)
  assert.equal(pubsList.items[0].ownerShareId, regularShareId)

  const delRes = await rawFetch(`/api/admin/publications/${createdPub.slug}`, {
    method: 'DELETE',
    token: envAdmin.token,
    site: desktopOrigin,
  })
  assert.equal(delRes.status, 200)
  assert.equal((await rawFetch(`/p/${createdPub.slug}`)).status, 404)
})


test('ingests redacted client logs, merges duplicates, rate-limits, and exposes them only to admins', async (t) => {
  const { rawFetch, signIn } = setupAdminWorker(t)
  const entry = (overrides = {}) => ({
    level: 'error',
    source: 'zlibrary.fetch',
    message: 'Load failed',
    platform: 'mac',
    version: '0.7.9',
    ...overrides,
  })

  // Anonymous users may report (login failures need diagnosing), foreign origins may not
  assert.equal(
    (await rawFetch('/api/logs', { body: { entries: [entry()] }, site: 'https://evil.test' })).status,
    403
  )
  assert.equal((await rawFetch('/api/logs', { body: { entries: [] } })).status, 400)
  assert.equal((await rawFetch('/api/logs', { body: { entries: [{ level: 'info', message: 'x' }] } })).status, 400)

  const secret = await rawFetch('/api/logs', {
    body: {
      entries: [
        entry({
          message:
            'POST https://x.test/api/zlibrary/login?token=abc123 failed password=hunter2 for me@example.test Bearer abc.def.ghi',
          stack: 'at C:\\Users\\alice\\app\\main.js:1',
          context: { status: 502, cf_token: 'zzz', note: 'see /Users/bob/file' },
          page: 'https://x.test/library?email=me@example.test',
        }),
      ],
    },
  })
  assert.equal(secret.status, 202)

  // Duplicates merge into one row and bump the counter
  for (let i = 0; i < 2; i++) {
    assert.equal((await rawFetch('/api/logs', { body: { entries: [entry()] } })).status, 202)
  }
  assert.equal(
    (await rawFetch('/api/logs', { body: { entries: [entry({ level: 'warn', source: 'api.nvidia', message: 'timeout 3000ms' })] } })).status,
    202
  )

  // Non-admins cannot read or clear
  assert.equal((await rawFetch('/api/admin/logs')).status, 401)
  const regular = await signIn('user@example.test')
  assert.equal((await rawFetch('/api/admin/logs', { cookie: regular.cookie })).status, 403)
  assert.equal((await rawFetch('/api/admin/logs', { cookie: regular.cookie, method: 'DELETE' })).status, 403)

  const admin = await signIn('admin@example.test', true)
  const adminOpts = { token: admin.token, site: desktopOrigin }
  const listed = await (await rawFetch('/api/admin/logs', adminOpts)).json()
  assert.equal(listed.ok, true)
  assert.equal(listed.total, 3)
  assert.equal(listed.stats.error24h, 3)
  assert.equal(listed.stats.warn24h, 1)

  const redacted = listed.items.find((item) => item.message.includes('POST'))
  const serialized = JSON.stringify(redacted)
  for (const leaked of ['abc123', 'hunter2', 'me@example.test', 'abc.def.ghi', 'alice', 'bob', 'zzz']) {
    assert.ok(!serialized.includes(leaked), `leaked ${leaked}`)
  }
  assert.ok(redacted.message.includes('https://x.test/api/zlibrary/login'))
  assert.equal(redacted.context.status, 502)
  assert.equal(redacted.page, 'https://x.test/library')

  const merged = listed.items.find((item) => item.message === 'Load failed')
  assert.equal(merged.count, 2)

  const warnOnly = await (await rawFetch('/api/admin/logs?level=warn', adminOpts)).json()
  assert.equal(warnOnly.total, 1)
  const searched = await (await rawFetch('/api/admin/logs?q=nvidia', adminOpts)).json()
  assert.equal(searched.total, 1)

  // Every report has a log ID the user can quote; merged rows stay findable by any of them
  const withId = await rawFetch('/api/logs', {
    body: { entries: [entry({ message: 'Load failed', id: 'L-7K2P9XQF' })] },
  })
  assert.deepEqual((await withId.json()).ids, ['L-7K2P9XQF'])
  const byId = await (await rawFetch('/api/admin/logs?q=l-7k2p9xqf', adminOpts)).json()
  assert.equal(byId.total, 1)
  assert.equal(byId.items[0].message, 'Load failed')
  assert.equal(byId.items[0].count, 3)
  assert.ok(byId.items[0].logIds.includes('L-7K2P9XQF'))
  const badId = await (
    await rawFetch('/api/logs', { body: { entries: [entry({ message: 'bad id', id: 'nope' })] } })
  ).json()
  assert.match(badId.ids[0], /^L-[2-9A-HJ-NP-Z]{8}$/)

  // Per-IP rate limit: 60 accepted entries per minute
  const flood = Array.from({ length: 20 }, (_, i) => entry({ message: `flood ${String.fromCharCode(97 + i)}` }))
  let throttled = 0
  for (let i = 0; i < 5; i++) {
    const res = await rawFetch('/api/logs', { body: { entries: flood } })
    if (res.status === 429) throttled++
  }
  assert.ok(throttled >= 1)

  const cleared = await rawFetch('/api/admin/logs', { ...adminOpts, method: 'DELETE' })
  assert.equal(cleared.status, 200)
  assert.equal((await (await rawFetch('/api/admin/logs', adminOpts)).json()).total, 0)
})