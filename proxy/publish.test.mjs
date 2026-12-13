import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createLocalPublishStore, serveLocalPublish } from './history/publish-local.mjs'
import { renderMarkdownHtml } from './history/publish-page.mjs'
import { createServer } from 'node:http'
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
          if (query.trimStart().startsWith('SELECT') || query.includes('RETURNING')) {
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
    }
  }

  return { env, signIn, advance }
}

test('deepseek-chat-web supports authenticated web & desktop publishing, public/passcode viewing, rate limits and expiry', async (t) => {
  const { env, signIn, advance } = setupWebWorker(t)
  const webUser = await signIn('alice@example.test', false)
  const desktopUser = await signIn('bob@example.test', true)
  assert.ok(desktopUser.token)

  // Unauthenticated /api/publish is rejected; cross-site origin is forbidden.
  assert.equal(
    (await worker.fetch(new Request(`${origin}/api/publish`), env)).status,
    401
  )
  assert.equal(
    (
      await worker.fetch(
        new Request(`${origin}/api/publish`, {
          headers: { Origin: 'https://evil.example', Cookie: webUser.cookie },
        }),
        env
      )
    ).status,
    403
  )

  // Desktop preflight & authenticated publish succeed with CORS.
  const preflight = await worker.fetch(
    new Request(`${origin}/api/publish`, {
      method: 'OPTIONS',
      headers: { Origin: desktopOrigin },
    }),
    env
  )
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), desktopOrigin)

  const deskCreate = await worker.fetch(
    new Request(`${origin}/api/publish`, {
      method: 'POST',
      headers: {
        Origin: desktopOrigin,
        Authorization: `Bearer ${desktopUser.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        kind: 'book',
        title: '伴读摘要',
        content: '# 第一章\n\n核心观点与思考。',
        visibility: 'public',
        expiresIn: '1d',
      }),
    }),
    env
  )
  assert.equal(deskCreate.status, 201)
  assert.equal(deskCreate.headers.get('Access-Control-Allow-Origin'), desktopOrigin)
  const { item: deskItem } = await deskCreate.json()
  assert.equal(deskItem.url, `${origin}/p/${deskItem.slug}`)

  // Anonymous reader can read public link on /p/:slug without app login.
  const anonView = await worker.fetch(new Request(deskItem.url), env)
  assert.equal(anonView.status, 200)
  assert.match(await anonView.text(), /核心观点与思考/)

  // After 24h+1s the link returns 410 Gone.
  advance(24 * 60 * 60 + 2)
  const expiredView = await worker.fetch(new Request(deskItem.url), env)
  assert.equal(expiredView.status, 410)
  assert.match(await expiredView.text(), /已过期/)

  // Alice cannot access Bob's publication.
  const aliceReadBob = await worker.fetch(
    new Request(`${origin}/api/publish/${deskItem.slug}`, {
      headers: { Cookie: webUser.cookie },
    }),
    env
  )
  assert.equal(aliceReadBob.status, 404)

  // Alice creates a passcode-protected chat share and tests brute-force rate limiting + lock.
  const aliceCreate = await worker.fetch(
    new Request(`${origin}/api/publish`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: webUser.cookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        kind: 'chat',
        title: '私密对话',
        content: '## 用户\n你好\n\n## 助手\n这是私密回复。',
        visibility: 'passcode',
        passcode: 'secret99',
      }),
    }),
    env
  )
  assert.equal(aliceCreate.status, 201)
  const { item: aliceItem } = await aliceCreate.json()

  for (let i = 0; i < 9; i++) {
    const bad = await worker.fetch(
      new Request(aliceItem.url, {
        method: 'POST',
        headers: {
          Origin: origin,
          'CF-Connecting-IP': '203.0.113.10',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'passcode=wrong',
      }),
      env
    )
    assert.equal(bad.status, 401)
  }
  const throttled = await worker.fetch(
    new Request(aliceItem.url, {
      method: 'POST',
      headers: {
        Origin: origin,
        'CF-Connecting-IP': '203.0.113.10',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'passcode=wrong',
    }),
    env
  )
  assert.equal(throttled.status, 429)

  // Another IP unlocks cleanly, reads, then locks session.
  const unlock = await worker.fetch(
    new Request(aliceItem.url, {
      method: 'POST',
      headers: {
        Origin: origin,
        'CF-Connecting-IP': '203.0.113.11',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'passcode=secret99',
    }),
    env
  )
  assert.equal(unlock.status, 303)
  const unlockCookie = unlock.headers.get('Set-Cookie').split(';')[0]
  assert.match(unlock.headers.get('Set-Cookie'), /__Secure-pub-/)
  const okPage = await worker.fetch(
    new Request(aliceItem.url, { headers: { Cookie: unlockCookie } }),
    env
  )
  assert.equal(okPage.status, 200)
  assert.match(await okPage.text(), /这是私密回复/)

  const locked = await worker.fetch(
    new Request(`${aliceItem.url}/lock`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: unlockCookie },
    }),
    env
  )
  assert.equal(locked.status, 303)
  assert.match(locked.headers.get('Set-Cookie'), /Max-Age=0/)

  // Alice revokes publication.
  const delRes = await worker.fetch(
    new Request(`${origin}/api/publish/${aliceItem.slug}`, {
      method: 'DELETE',
      headers: { Origin: origin, Cookie: webUser.cookie },
    }),
    env
  )
  assert.equal(delRes.status, 200)
  assert.equal((await worker.fetch(new Request(aliceItem.url), env)).status, 404)
})

test('local Node publish server persists publications, serves HTML, and handles updates and revocation', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'deepseek-local-publish-'))
  const storeFile = path.join(dir, 'pubs.json')
  const store = createLocalPublishStore(storeFile)
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    void serveLocalPublish(req, res, url, store)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    const created = await fetch(`${baseUrl}/api/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'notes',
        title: '本地笔记测试',
        content: '# 知识点\n\n- 要点 A\n- 要点 B',
        visibility: 'public',
      }),
    })
    assert.equal(created.status, 201)
    const { item } = await created.json()
    assert.equal(item.url, `${baseUrl}/p/${item.slug}`)

    const list = await (await fetch(`${baseUrl}/api/publish`)).json()
    assert.equal(list.items.length, 1)
    assert.equal(list.items[0].slug, item.slug)

    const pageRes = await fetch(item.url)
    assert.equal(pageRes.status, 200)
    assert.match(await pageRes.text(), /要点 A/)

    const patchRes = await fetch(`${baseUrl}/api/publish/${item.slug}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '本地笔记更新版', content: '# 新内容' }),
    })
    assert.equal(patchRes.status, 200)
    assert.match(await (await fetch(item.url)).text(), /新内容/)

    const delRes = await fetch(`${baseUrl}/api/publish/${item.slug}`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    assert.equal((await fetch(item.url)).status, 404)
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('robustness: fail-closed secret, HEAD probes, global slug rate limit, and chunk corruption detection', async (t) => {
  // 1. Fail-closed when signing secret is missing or too short on unauthenticated preview worker.
  const weakDb = new DatabaseSync(':memory:')
  t.after(() => weakDb.close())
  const makeStorage = (db) => ({
    sql: {
      exec(query, ...bindings) {
        if (!bindings.length) return db.exec(query)
        const statement = db.prepare(query)
        if (query.trimStart().startsWith('SELECT') || query.includes('RETURNING')) {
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
  })
  const weakEnv = {
    APP_ACCOUNT_AUTH: 'off',
    APP_AUTH_SECRET: 'too-short',
    ASSETS: { async fetch() { return new Response('ok') } },
  }
  const weakStore = new AppAuthStore({ storage: makeStorage(weakDb) }, weakEnv)
  weakEnv.APP_AUTH_STORE = {
    idFromName: (name) => name,
    get: () => ({ fetch: (url, init) => weakStore.fetch(new Request(url, init)) }),
  }
  const failClosedRes = await worker.fetch(
    new Request(`${origin}/api/publish`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'notes',
        title: '口令文档',
        content: '秘密',
        visibility: 'passcode',
        passcode: 'abcd1234',
      }),
    }),
    weakEnv
  )
  assert.equal(failClosedRes.status, 503)

  // 2. HEAD probes do not inflate view counts; invalid visibility and 405 return clean errors.
  const strongDb = new DatabaseSync(':memory:')
  t.after(() => strongDb.close())
  const strongEnv = {
    APP_ACCOUNT_AUTH: 'off',
    APP_AUTH_SECRET: 'a-very-strong-secret-key-at-least-32-chars-long',
    ASSETS: { async fetch() { return new Response('ok') } },
  }
  const strongStore = new AppAuthStore({ storage: makeStorage(strongDb) }, strongEnv)
  strongEnv.APP_AUTH_STORE = {
    idFromName: (name) => name,
    get: () => ({ fetch: (url, init) => strongStore.fetch(new Request(url, init)) }),
  }

  const badVis = await worker.fetch(
    new Request(`${origin}/api/publish`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'notes', title: 'X', content: 'Y', visibility: 'invalid' }),
    }),
    strongEnv
  )
  assert.equal(badVis.status, 400)

  const badMethod = await worker.fetch(
    new Request(`${origin}/api/publish`, { method: 'DELETE', headers: { Origin: origin } }),
    strongEnv
  )
  assert.equal(badMethod.status, 405)
  assert.match(badMethod.headers.get('Allow') ?? '', /POST/)

  const pubRes = await worker.fetch(
    new Request(`${origin}/api/publish`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'notes', title: '探测文档', content: '# 正文内容', visibility: 'public' }),
    }),
    strongEnv
  )
  assert.equal(pubRes.status, 201)
  const { item } = await pubRes.json()

  for (let i = 0; i < 3; i++) {
    const headRes = await worker.fetch(new Request(item.url, { method: 'HEAD' }), strongEnv)
    assert.equal(headRes.status, 200)
    assert.equal(await headRes.text(), '')
  }
  const detailAfterHead = await (
    await worker.fetch(new Request(`${origin}/api/publish/${item.slug}`), strongEnv)
  ).json()
  assert.equal(detailAfterHead.item.views, 0)

  // 3. Chunk corruption detection: deleting chunk triggers clean 503 on public view & 500 on owner read.
  strongDb.prepare('DELETE FROM publication_chunks WHERE slug = ?').run(item.slug)
  assert.equal((await worker.fetch(new Request(item.url), strongEnv)).status, 503)
  assert.equal((await worker.fetch(new Request(`${origin}/api/publish/${item.slug}`), strongEnv)).status, 500)

  // 4. Global per-slug rate limit stops distributed brute force across 50 distinct IPs.
  const lockedRes = await worker.fetch(
    new Request(`${origin}/api/publish`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'chat',
        title: '分布式爆破测试',
        content: '机密正文',
        visibility: 'passcode',
        passcode: 'correct-9999',
      }),
    }),
    strongEnv
  )
  const { item: lockedItem } = await lockedRes.json()
  for (let i = 0; i < 50; i++) {
    const res = await worker.fetch(
      new Request(lockedItem.url, {
        method: 'POST',
        headers: {
          Origin: origin,
          'CF-Connecting-IP': `198.51.100.${i + 1}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'passcode=wrong-guess',
      }),
      strongEnv
    )
    assert.equal(res.status, i === 49 ? 429 : 401)
  }
  const freshIpBlocked = await worker.fetch(
    new Request(lockedItem.url, {
      method: 'POST',
      headers: {
        Origin: origin,
        'CF-Connecting-IP': '198.51.100.250',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'passcode=correct-9999',
    }),
    strongEnv
  )
  assert.equal(freshIpBlocked.status, 429)
})

test('robustness: adversarial Markdown inputs render safely and swiftly, and local store recovers from partial corruption', async () => {
  const start = performance.now()
  const nulAttack = '前缀 \x00CODE0\x00 \x00LINK0\x00 `safe` [ok](https://example.com) <img src=x onerror=alert(1)>'
  const nulHtml = renderMarkdownHtml(nulAttack)
  assert.doesNotMatch(nulHtml, /<img\b/)
  assert.match(nulHtml, /<code>safe<\/code>/)
  assert.match(nulHtml, /href="https:\/\/example\.com\/"/)

  const redosLine = '*'.repeat(20_000) + '['.repeat(10_000) + ']'
  const redosHtml = renderMarkdownHtml(redosLine)
  assert.ok(redosHtml.includes('*'.repeat(100)))

  const hugeLines = Array.from({ length: 21_000 }, (_, i) => `line ${i}`).join('\n')
  const hugeHtml = renderMarkdownHtml(hugeLines)
  assert.ok(hugeHtml.includes('line 0'))
  assert.ok(hugeHtml.includes('line 20999'))
  assert.ok(performance.now() - start < 2000)

  // Local store recovers valid entries while discarding malformed entries and leaves no .tmp files.
  const dir = await mkdtemp(path.join(tmpdir(), 'deepseek-local-recover-'))
  const file = path.join(dir, 'pubs.json')
  try {
    await writeFile(
      file,
      JSON.stringify({
        secret: 'a'.repeat(64),
        items: {
          badslug: { ownerId: 'local', kind: 'notes', title: 'bad', content: 'x' },
          abcdefgh12345678: { ownerId: 'local', kind: 'unknown', title: 'badkind', content: 'x' },
          validslug1234567: {
            ownerId: 'local',
            kind: 'notes',
            title: '幸存文档',
            summary: '摘要',
            content: '# 幸存内容',
            visibility: 'public',
            createdAt: 1700000000000,
            updatedAt: 1700000000000,
            views: 2,
          },
        },
      }),
      'utf8'
    )
    const recovered = createLocalPublishStore(file)
    const listRes = await recovered.stub.fetch('https://publish.internal/__publish/list', {
      method: 'POST',
      body: JSON.stringify({ ownerId: 'local' }),
    })
    const { items } = await listRes.json()
    assert.equal(items.length, 1)
    assert.equal(items[0].slug, 'validslug1234567')

    // Concurrent creates persist cleanly with zero orphaned .tmp files.
    await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        recovered.stub.fetch('https://publish.internal/__publish/create', {
          method: 'POST',
          body: JSON.stringify({
            ownerId: 'local',
            payload: { kind: 'notes', title: `并发-${idx}`, content: `内容 ${idx}`, visibility: 'public' },
          }),
        })
      )
    )
    const filesOnDisk = await readdir(dir)
    assert.deepEqual(filesOnDisk, ['pubs.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

