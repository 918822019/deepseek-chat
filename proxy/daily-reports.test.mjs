import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { SHARE_ID_RE } from './daily-reports.mjs'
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

function setupWebWorker(t) {
  const stores = new Map()
  const env = {
    APP_ACCOUNT_AUTH: 'on',
    APP_AUTH_SECRET: 'local-test-secret-used-only-with-no-network',
    RESEND_API_KEY: 'test-mail-key',
    APP_AUTH_EMAIL_FROM: 'app@example.test',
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

  let currentTime = new Date('2026-12-13T08:00:00Z').valueOf()
  t.mock.method(Date, 'now', () => currentTime)
  const advance = (seconds) => {
    currentTime += seconds * 1000
  }

  const emails = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails')
    const data = JSON.parse(init.body)
    emails.push({ email: data.to[0], code: /\d{6}/.exec(data.text)[0] })
    return Response.json({ id: 'mail-1' })
  })

  async function signIn(email, asDesktop = false) {
    const reqOrigin = asDesktop ? desktopOrigin : origin
    const post = (action, body) =>
      worker.fetch(
        new Request(`${origin}/api/app-auth/${action}`, {
          method: 'POST',
          headers: { Origin: reqOrigin, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        env
      )
    const sent = await (await post('email/send', { email })).json()
    assert.equal(sent.ok, true)
    const code = emails.at(-1).code
    const verified = await (await post('email/verify', { challenge: sent.challenge, code })).json()
    assert.equal(verified.ok, true)
    const done = await post('totp/verify', {
      challenge: verified.challenge,
      code: totpCode(verified.setupKey, currentTime / 1000),
    })
    const payload = await done.json()
    assert.equal(payload.ok, true)
    return {
      cookie: done.headers.get('Set-Cookie').split(';')[0],
      token: payload.token ?? '',
      asDesktop,
    }
  }

  async function api(user, path, body) {
    const headers = {
      Origin: user.asDesktop ? desktopOrigin : origin,
    }
    if (user.asDesktop) {
      headers.Authorization = `Bearer ${user.token}`
    } else {
      headers.Cookie = user.cookie
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    const response = await worker.fetch(
      new Request(`${origin}/api/reports${path}`, {
        method: body !== undefined ? 'POST' : 'GET',
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      env
    )
    const json = await response.json()
    return { status: response.status, json }
  }

  return { env, signIn, api, advance }
}

function makeReport(day, question = '行测资料分析专项') {
  return {
    day,
    entries: [
      {
        kind: 'practice',
        title: '',
        question,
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
  }
}

test('daily reports support app-account profiles, email/short-ID search, direct share, auto-sync, and rate limits', async (t) => {
  const { env, signIn, api, advance } = setupWebWorker(t)

  // 1. Unauthenticated access is rejected.
  const unauth = await worker.fetch(new Request(`${origin}/api/reports/me`), env)
  assert.equal(unauth.status, 401)

  // 2. Alice signs in -> /me auto-creates an 8-char shareId.
  const alice = await signIn('alice@example.test', false)
  const me1 = await api(alice, '/me')
  assert.equal(me1.status, 200)
  assert.equal(me1.json.ok, true)
  assert.match(me1.json.profile.shareId, SHARE_ID_RE)
  assert.equal(me1.json.profile.displayName, '')
  assert.deepEqual(me1.json.autoSyncRecipients, [])

  // 3. Alice updates displayName.
  const profRes = await api(alice, '/profile', { displayName: '上岸冲刺Alice' })
  assert.equal(profRes.status, 200)
  assert.equal(profRes.json.profile.displayName, '上岸冲刺Alice')
  const me2 = await api(alice, '/me')
  assert.equal(me2.json.profile.displayName, '上岸冲刺Alice')

  // 4. Bob registers (desktop) without ever calling /api/reports/me.
  const bob = await signIn('bob@example.test', true)

  // 5. Alice searches Bob by login email -> finds Bob's shareId without leaking emailId/email.
  const searchByEmail = await api(alice, '/search', { query: '  BOB@EXAMPLE.TEST ' })
  assert.equal(searchByEmail.status, 200)
  assert.equal(searchByEmail.json.found, true)
  assert.equal(searchByEmail.json.user.isSelf, false)
  assert.equal(searchByEmail.json.user.autoSyncEnabled, false)
  assert.match(searchByEmail.json.user.shareId, SHARE_ID_RE)
  assert.equal('emailId' in searchByEmail.json.user, false)
  assert.equal('email' in searchByEmail.json.user, false)
  const bobShareId = searchByEmail.json.user.shareId

  // 6. Alice searches Bob by lowercase short ID with whitespace.
  const searchById = await api(alice, '/search', { query: ` ${bobShareId.toLowerCase()} ` })
  assert.equal(searchById.status, 200)
  assert.equal(searchById.json.found, true)
  assert.equal(searchById.json.user.shareId, bobShareId)

  // 7. Alice searches herself -> isSelf=true; sharing to self returns 400.
  const searchSelf = await api(alice, '/search', { query: me1.json.profile.shareId })
  assert.equal(searchSelf.status, 200)
  assert.equal(searchSelf.json.found, true)
  assert.equal(searchSelf.json.user.isSelf, true)
  const selfShare = await api(alice, '/share', {
    report: makeReport('2026-12-13'),
    recipientShareId: me1.json.profile.shareId,
  })
  assert.equal(selfShare.status, 400)

  // 8. Unknown email or ID returns found=false.
  const notFoundEmail = await api(alice, '/search', { query: 'nobody@example.test' })
  assert.equal(notFoundEmail.status, 200)
  assert.equal(notFoundEmail.json.found, false)
  const notFoundId = await api(alice, '/search', { query: '23456789' })
  assert.equal(notFoundId.status, 200)
  if (notFoundId.json.found) {
    assert.notEqual(notFoundId.json.user.shareId, bobShareId)
  }

  // 9. Alice shares report directly to Bob with enableAutoSync=true.
  const day1 = makeReport('2026-12-13', '第一天言语理解')
  const shareDirect = await api(alice, '/share', {
    report: day1,
    recipientShareId: bobShareId,
    enableAutoSync: true,
  })
  assert.equal(shareDirect.status, 200)
  assert.equal(shareDirect.json.deliveredCount, 1)
  assert.equal(shareDirect.json.autoSyncRecipients.length, 1)
  assert.equal(shareDirect.json.autoSyncRecipients[0].shareId, bobShareId)

  // 10. Bob checks inbox and reads the shared report.
  const bobInbox1 = await api(bob, '/inbox')
  assert.equal(bobInbox1.status, 200)
  assert.equal(bobInbox1.json.reports.length, 1)
  assert.equal(bobInbox1.json.reports[0].day, '2026-12-13')
  assert.equal(bobInbox1.json.reports[0].authorShareId, me1.json.profile.shareId)
  assert.equal(bobInbox1.json.reports[0].authorName, '上岸冲刺Alice')
  assert.equal(bobInbox1.json.reports[0].kind, 'direct')

  const snap1Id = bobInbox1.json.reports[0].id
  const bobRead1 = await api(bob, `/inbox/${snap1Id}`)
  assert.equal(bobRead1.status, 200)
  assert.deepEqual(bobRead1.json.report, day1)
  assert.equal(bobRead1.json.authorShareId, me1.json.profile.shareId)

  // 11. Charlie cannot read Alice's report shared to Bob.
  const charlie = await signIn('charlie@example.test', false)
  const charlieRead = await api(charlie, `/inbox/${snap1Id}`)
  assert.equal(charlieRead.status, 404)

  // 12. Alice publishes a second day's report with syncToAll=true -> Bob receives it as kind='sync'.
  const day2 = makeReport('2026-12-14', '第二天判断推理')
  const shareSync = await api(alice, '/share', {
    report: day2,
    syncToAll: true,
  })
  assert.equal(shareSync.status, 200)
  assert.equal(shareSync.json.deliveredCount, 1)

  const bobInbox2 = await api(bob, '/inbox')
  assert.equal(bobInbox2.json.reports.length, 2)
  assert.equal(bobInbox2.json.reports[0].day, '2026-12-14')
  assert.equal(bobInbox2.json.reports[0].kind, 'sync')

  // 13. Alice removes Bob from auto-sync -> subsequent syncToAll returns 400.
  const removeRes = await api(alice, '/auto-sync', { action: 'remove', shareId: bobShareId })
  assert.equal(removeRes.status, 200)
  assert.deepEqual(removeRes.json.autoSyncRecipients, [])

  const syncAfterRemove = await api(alice, '/share', {
    report: makeReport('2026-12-15', '第三天数量关系'),
    syncToAll: true,
  })
  assert.equal(syncAfterRemove.status, 400)

  // 14. Search rate limit (> 30 searches within 5 minutes returns 429).
  // Alice already performed 5 searches above; 25 more reach the 30-request limit.
  for (let i = 0; i < 25; i++) {
    const res = await api(alice, '/search', { query: `missing${i}@example.test` })
    assert.equal(res.status, 200)
  }
  const limited = await api(alice, '/search', { query: 'overflow@example.test' })
  assert.equal(limited.status, 429)

  // Advancing past 5 minutes restores search quota.
  advance(301)
  const afterWindow = await api(alice, '/search', { query: bobShareId })
  assert.equal(afterWindow.status, 200)
  assert.equal(afterWindow.json.found, true)
})
