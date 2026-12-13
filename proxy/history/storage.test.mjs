import worker from './worker.mjs'
import { signHex } from './auth.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

const path = (file) => fileURLToPath(new URL(file, import.meta.url))
const base = 'http://localhost/deepseek-history/v1'
const secret = randomBytes(32).toString('hex')
const personalKey = () =>
  execFileSync(process.execPath, [path('issue-key.mjs')], {
    env: { ...process.env, HISTORY_SIGNING_KEY: secret },
    encoding: 'utf8',
  }).trim()

const workerModules = [
  'worker.mjs',
  'auth.mjs',
  'reports.mjs',
  'report-page.mjs',
  'report-directory.mjs',
  'object-store.mjs',
  'publish.mjs',
  'publish-page.mjs',
].map((name) => ({
  type: 'ESModule',
  path: path(name),
}))

// A valid empty ZIP with a different archive comment for each revision.
function archive(comment) {
  const text = Buffer.from(comment)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(text.length, 20)
  return Buffer.concat([end, text])
}

for (const backend of ['R2', 'Durable Objects']) {
const storage = backend === 'R2' ? { r2Buckets: ['HISTORY'] } :
  { durableObjects: { PRIVATE_OBJECTS: { className: 'PrivateHistoryObject', useSQLite: true } } }

test(backend + ' private backups survive restarts and competing writers cannot overwrite a newer revision', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'deepseek-history-test-'))
  const createRuntime = () =>
    new Miniflare(
      convertV4MiniflareOptions({
        modules: workerModules,
        modulesRoot: path('.'),
        compatibilityDate: '2025-07-01',
        bindings: { HISTORY_SIGNING_KEY: secret },
        ...storage,
        resourcePersistencePath: directory,
        cf: false,
      })
    )
  let runtime = createRuntime()
  const first = personalKey()
  const second = personalKey()
  const read = (token, kind = 'chats') =>
    runtime.dispatchFetch(`${base}/${kind}`, {
      headers: { Authorization: 'Bearer ' + token },
    })
  const write = (token, kind, body, conditions) =>
    runtime.dispatchFetch(`${base}/${kind}`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/zip',
        ...conditions,
      },
      body,
    })
  const create = { 'If-None-Match': '*' }
  try {
    for (const route of ['/', '/ws', '/version', '/download', '/api/update_release']) {
      assert.equal((await runtime.dispatchFetch('http://localhost' + route)).status, 404)
    }
    assert.equal((await runtime.dispatchFetch(base + '/chats')).status, 401)
    const forged = first.slice(0, -1) + (first.endsWith('0') ? '1' : '0')
    assert.equal((await write(forged, 'chats', archive('wrong'), create)).status, 401)
    const preflight = await runtime.dispatchFetch(base + '/tasks', { method: 'OPTIONS' })
    assert.equal(preflight.status, 204)
    assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /If-Match/i)
    assert.equal((await read(first)).status, 404)
    const saved = await write(first, 'chats', archive('A'), create)
    assert.equal(saved.status, 204)
    const etag = saved.headers.get('ETag')
    assert.ok(etag)
    assert.equal((await read(second)).status, 404)
    assert.equal((await read(first, 'tasks')).status, 404)
    assert.equal((await write(first, 'chats', archive('invalid'), {})).status, 428)
    assert.equal((await write(first, 'chats', archive('repeat'), create)).status, 412)
    assert.equal((await write(second, 'chats', archive('B'), create)).status, 204)
    assert.equal((await write(first, 'tasks', archive('T'), create)).status, 204)
    const revisions = await Promise.all(
      ['A-2', 'A-3'].map((value) => write(first, 'chats', archive(value), { 'If-Match': etag }))
    )
    assert.deepEqual(revisions.map((result) => result.status).sort(), [204, 412])
    const winner = revisions[0].status === 204 ? 'A-2' : 'A-3'
    await runtime.dispose()
    runtime = createRuntime()
    for (const [token, kind, expected] of [
      [first, 'chats', winner],
      [first, 'tasks', 'T'],
      [second, 'chats', 'B'],
    ]) {
      const result = await read(token, kind)
      assert.equal(result.status, 200)
      assert.deepEqual(Buffer.from(await result.arrayBuffer()), archive(expected))
    }
  } finally {
    await runtime.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

test(backend + ' a published civil report is an immutable snapshot visible only to its signed-in recipient', async () => {
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    modulesRoot: path('.'),
    compatibilityDate: '2025-07-01',
    bindings: { HISTORY_SIGNING_KEY: secret },
    ...storage,
    cf: false,
  }))
  const endpoint = base + '/reports'
  const sender = personalKey()
  const reader = personalKey()
  const recipient = reader.split('.')[1]
  const report = { day: '2026-12-03', entries: [{ kind: 'paper', title: '资料分析模拟卷',
    question: '比较 <甲> 与 <乙> 的增长率。', time: '19:30', score: { earned: 0, total: 100 },
    turns: [{ time: '19:30', action: 'mock-grade', learner: '选 B', tutor: '正确选项是 A。' }] }] }
  const publish = (to, token, content = report) => runtime.dispatchFetch(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ recipient: to, report: content }),
  })
  const login = (url, token, origin = 'http://localhost') => runtime.dispatchFetch(url, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ key: token }).toString(), redirect: 'manual',
  })
  const view = (url, cookie) => runtime.dispatchFetch(url, { headers: cookie ? { Cookie: cookie } : {} })
  try {
    const lookupUrl = endpoint + '/account/id'
    const lookup = (token) => runtime.dispatchFetch(lookupUrl, {
      method: 'POST', headers: { Origin: 'https://app.example', Authorization: 'Bearer ' + token },
    })
    const preflight = await runtime.dispatchFetch(lookupUrl, {
      method: 'OPTIONS', headers: { 'Access-Control-Request-Headers': 'authorization' },
    })
    assert.equal(preflight.status, 204)
    assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Authorization/i)
    const rejected = await lookup('h1.' + recipient + '.' + '0'.repeat(64))
    assert.equal(rejected.status, 401)
    assert.equal(rejected.headers.get('Access-Control-Allow-Origin'), '*')
    const accountId = await lookup(reader)
    assert.equal(accountId.status, 200)
    assert.equal(accountId.headers.get('Access-Control-Allow-Origin'), '*')
    assert.match(accountId.headers.get('Cache-Control'), /no-store/)
    assert.equal(accountId.headers.get('Set-Cookie'), null)
    assert.deepEqual(await accountId.json(), { id: recipient })
    assert.equal((await view(lookupUrl)).status, 405)

    assert.equal((await publish(recipient, 'invalid')).status, 401)
    assert.equal((await publish(reader, sender)).status, 400)
    assert.equal((await publish(recipient, sender, { ...report, entries: [] })).status, 400)
    const published = await publish(recipient, sender)
    assert.equal(published.status, 201)
    const { id } = await published.json()
    assert.match(id, /^[a-f0-9]{64}$/)
    assert.equal((await (await publish(recipient, sender)).json()).id, id)
    const url = endpoint + '/' + id
    const loginForm = await view(url)
    assert.equal(loginForm.headers.get('Referrer-Policy'), 'same-origin')
    const signedOut = await loginForm.text()
    assert.match(signedOut, /登录查看考公日报/)
    assert.doesNotMatch(signedOut, /资料分析模拟卷|增长率|19:30/)
    assert.equal((await login(url, 'invalid')).status, 401)
    assert.equal((await login(url, reader, 'https://example.invalid')).status, 403)
    const signedIn = await login(url, reader)
    assert.equal(signedIn.status, 303)
    const setCookie = signedIn.headers.get('Set-Cookie')
    for (const attr of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/deepseek-history/v1/reports/']) {
      assert.ok(setCookie.includes(attr))
    }
    assert.ok(!setCookie.includes(reader))
    const cookie = setCookie.split(';')[0]
    const duplicate = await view(endpoint + '/account', cookie + '; ' + cookie)
    assert.match(await duplicate.text(), /登录查看考公日报/)
    const account = await (await view(endpoint + '/account', cookie)).text()
    assert.ok(account.includes(recipient) && !account.includes(reader))
    const stranger = (await login(url, sender)).headers.get('Set-Cookie').split(';')[0]
    const denied = await view(url, stranger)
    assert.equal(denied.status, 404)
    assert.doesNotMatch(await denied.text(), /资料分析模拟卷|增长率|19:30/)
    const response = await view(url, cookie)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('Cache-Control'), /no-store/)
    assert.match(response.headers.get('Content-Security-Policy'), /default-src 'none'/)
    const content = await response.text()
    assert.match(content, /资料分析模拟卷/)
    assert.match(content, /0 \/ 100 分/)
    assert.match(content, /&lt;甲&gt;/)
    assert.ok(!content.includes(sender) && !content.includes(reader))
    assert.equal((await view(base + '/chats', cookie)).status, 401)
    for (const method of ['PUT', 'DELETE']) {
      assert.equal((await runtime.dispatchFetch(url, { method, headers: { Cookie: cookie } })).status, 405)
    }
    assert.notEqual((await (await publish(sender.split('.')[1], sender)).json()).id, id)
    assert.notEqual((await (await publish(recipient, sender, { ...report, day: '2026-12-04' })).json()).id, id)
    assert.equal((await view(url, cookie)).status, 200)
    const logout = await login(endpoint + '/logout', '')
    assert.match(logout.headers.get('Set-Cookie'), /Max-Age=0/)
  } finally {
    await runtime.dispose()
  }
})

test(backend + ' ongoing reading access lists published reports and can be revoked', async () => {
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    modulesRoot: path('.'),
    compatibilityDate: '2025-07-01',
    bindings: { HISTORY_SIGNING_KEY: secret },
    ...storage,
    durableObjects: {
      ...storage.durableObjects,
      REPORT_DIRECTORY: { className: 'ReportDirectory', useSQLite: true },
    },
    cf: false,
  }))
  const publisher = personalKey()
  const reader = personalKey()
  const stranger = personalKey()
  const readerId = reader.split('.')[1]
  const endpoint = base + '/reports/'
  const send = (path, key, data = {}) => runtime.dispatchFetch(endpoint + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify(data),
  })
  const report = {
    day: '2026-12-09',
    entries: [{
      kind: 'practice', title: '', question: '资料分析', time: '21:30', score: null,
      turns: [{ action: 'bank-answer', time: '21:30', learner: 'B', tutor: '参考解析' }],
    }],
  }
  const inbox = async (key) => (await send('inbox', key)).json()
  try {
    assert.equal((await send('inbox', 'invalid')).status, 401)
    assert.equal((await send('inbox', reader, [])).status, 400)
    assert.equal((await send('inbox', reader, { before: -1 })).status, 400)
    assert.equal((await send('inbox', reader, { before: 1.2 })).status, 400)
    const invalidBody = (body) => runtime.dispatchFetch(endpoint + 'grants', {
      method: 'POST', headers: { Authorization: 'Bearer ' + reader }, body,
    })
    assert.equal((await invalidBody('{')).status, 400)
    assert.equal((await invalidBody(' '.repeat(1025))).status, 413)
    const session = await (await send('account/session', reader)).json()
    assert.equal(session.id, readerId)
    assert.equal(session.maxAge, 8 * 60 * 60)
    assert.match(session.token, /^r1\.[a-f0-9]{32}\.\d{10}\.[a-f0-9]{64}$/)
    assert.equal((await send('account/session', session.token)).status, 401)
    assert.equal((await runtime.dispatchFetch(base + '/chats', {
      method: 'HEAD', headers: { Authorization: 'Bearer ' + session.token },
    })).status, 401)
    assert.equal((await send('grants', reader, { action: 'add', reader: readerId })).status, 400)
    assert.equal((await send('shared', publisher, { report })).status, 204)
    assert.deepEqual(await inbox(reader), { reports: [], next: null })

    const grant = await send('grants', publisher, { action: 'add', reader: readerId })
    assert.deepEqual(await grant.json(), [readerId])
    assert.deepEqual(await (await send('grants', publisher, { action: 'add', reader: readerId })).json(), [readerId])
    const { reports: [first] } = await inbox(session.token)
    assert.equal(first.day, report.day)
    assert.equal(first.author, publisher.split('.')[1])
    assert.deepEqual(await (await send('inbox/' + first.id, session.token)).json(), report)
    assert.equal((await send('inbox/' + first.id, stranger)).status, 404)
    assert.deepEqual(await inbox(stranger), { reports: [], next: null })
    assert.deepEqual(await inbox(publisher), { reports: [], next: null })

    const next = { ...report, day: '2026-12-10' }
    assert.equal((await send('shared', publisher, { report: next })).status, 204)
    assert.equal((await send('shared', publisher, { report: next })).status, 204)
    assert.deepEqual((await inbox(reader)).reports.map((entry) => entry.day), [next.day, report.day])
    assert.equal((await send('shared', stranger, { report })).status, 204)
    assert.equal((await inbox(reader)).reports.length, 2)

    assert.deepEqual(await (await send('grants', publisher, { action: 'remove', reader: readerId })).json(), [])
    assert.deepEqual(await inbox(reader), { reports: [], next: null })
    assert.equal((await send('inbox/' + first.id, session.token)).status, 404)
  } finally {
    await runtime.dispose()
  }
})

test(backend + ' remote publications support public pages, passcode rotation, chunked content and revocation', async () => {
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    modulesRoot: path('.'),
    compatibilityDate: '2025-07-01',
    bindings: { HISTORY_SIGNING_KEY: secret },
    ...storage,
    durableObjects: {
      ...storage.durableObjects,
      REPORT_DIRECTORY: { className: 'ReportDirectory', useSQLite: true },
    },
    cf: false,
  }))
  const author = personalKey()
  const other = personalKey()
  const api = base + '/publications'
  const callApi = (suffix, method, token, body) =>
    runtime.dispatchFetch(api + suffix, {
      method,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  try {
    const preflight = await runtime.dispatchFetch(api, { method: 'OPTIONS' })
    assert.equal(preflight.status, 204)
    assert.match(preflight.headers.get('Access-Control-Allow-Methods'), /DELETE/)
    assert.equal((await callApi('', 'GET')).status, 401)

    const longBody = [
      '# 远程发布测试',
      '',
      '安全测试：<script>alert(1)</script> [恶意](javascript:alert(1)) [正常](https://example.com)',
      '',
      '- [x] 已完成任务',
      '- [ ] 待办任务',
      '',
      '| 列 A | 列 B |',
      '| --- | ---: |',
      '| 值 1 | 42 |',
      '',
      '```ts',
      'const x = 1 < 2',
      '```',
      '',
      'A'.repeat(300 * 1024),
    ].join('\n')

    const createdRes = await callApi('', 'POST', author, {
      kind: 'task',
      title: '季度报告 <v1>',
      content: longBody,
      visibility: 'public',
      sourceRef: 'task:run-1',
    })
    assert.equal(createdRes.status, 201)
    const { item } = await createdRes.json()
    assert.match(item.slug, /^[a-z0-9]{16}$/)
    assert.equal(item.url, `http://localhost/deepseek-history/v1/p/${item.slug}`)
    assert.equal(item.sourceRef, 'task:run-1')

    // Public viewer renders safely with strict CSP and escapes raw HTML + unsafe links.
    const viewRes = await runtime.dispatchFetch(item.url)
    assert.equal(viewRes.status, 200)
    assert.match(viewRes.headers.get('Content-Security-Policy'), /default-src 'none'/)
    assert.match(viewRes.headers.get('X-Robots-Tag'), /noindex/)
    const pageHtml = await viewRes.text()
    assert.match(pageHtml, /季度报告 &lt;v1&gt;/)
    assert.match(pageHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
    assert.doesNotMatch(pageHtml, /<script>/)
    assert.doesNotMatch(pageHtml, /href="javascript:/)
    assert.match(pageHtml, /href="https:\/\/example\.com\/"/)
    assert.match(pageHtml, /<table>/)
    assert.ok(pageHtml.includes('A'.repeat(1024)))

    // Owner isolation: another user cannot list, inspect, modify, or revoke.
    assert.deepEqual((await (await callApi('', 'GET', other)).json()).items, [])
    assert.equal((await callApi('/' + item.slug, 'GET', other)).status, 404)
    assert.equal((await callApi('/' + item.slug, 'PATCH', other, { title: 'hijack' })).status, 404)
    assert.equal((await callApi('/' + item.slug, 'DELETE', other)).status, 404)

    // In-place update switches to passcode protection while keeping the exact same slug.
    const updatedRes = await callApi('/' + item.slug, 'PATCH', author, {
      title: '季度报告 v2',
      content: '# 第二版秘密内容',
      visibility: 'passcode',
      passcode: 'pass-1234',
    })
    assert.equal(updatedRes.status, 200)
    const { item: updated } = await updatedRes.json()
    assert.equal(updated.slug, item.slug)
    assert.equal(updated.visibility, 'passcode')
    assert.equal(updated.views, 1)

    const lockedRes = await runtime.dispatchFetch(item.url)
    assert.equal(lockedRes.status, 200)
    const lockedHtml = await lockedRes.text()
    assert.match(lockedHtml, /受保护的远程发布内容/)
    assert.doesNotMatch(lockedHtml, /季度报告|第二版秘密内容/)

    const wrongOrigin = await runtime.dispatchFetch(item.url, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'passcode=pass-1234',
    })
    assert.equal(wrongOrigin.status, 403)

    const wrongPass = await runtime.dispatchFetch(item.url, {
      method: 'POST',
      headers: { Origin: 'http://localhost', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'passcode=wrong',
    })
    assert.equal(wrongPass.status, 401)

    const unlockRes = await runtime.dispatchFetch(item.url, {
      method: 'POST',
      headers: { Origin: 'http://localhost', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'passcode=pass-1234',
      redirect: 'manual',
    })
    assert.equal(unlockRes.status, 303)
    const cookie = unlockRes.headers.get('Set-Cookie').split(';')[0]
    const unlockedPage = await runtime.dispatchFetch(item.url, { headers: { Cookie: cookie } })
    assert.equal(unlockedPage.status, 200)
    assert.match(await unlockedPage.text(), /第二版秘密内容/)

    // Rotating the passcode invalidates the existing reader cookie immediately.
    assert.equal(
      (await callApi('/' + item.slug, 'PATCH', author, { visibility: 'passcode', passcode: 'pass-5678' })).status,
      200
    )
    const staleCookiePage = await runtime.dispatchFetch(item.url, { headers: { Cookie: cookie } })
    assert.doesNotMatch(await staleCookiePage.text(), /第二版秘密内容/)

    // Revoking immediately deletes content and disables the share link.
    assert.equal((await callApi('/' + item.slug, 'DELETE', author)).status, 200)
    assert.equal((await runtime.dispatchFetch(item.url)).status, 404)
    assert.deepEqual((await (await callApi('', 'GET', author)).json()).items, [])
  } finally {
    await runtime.dispose()
  }
})

}

test('a multi-chunk SQLite download keeps its revision while a replacement is committed', async () => {
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules, modulesRoot: path('.'), compatibilityDate: '2025-07-01',
    bindings: { HISTORY_SIGNING_KEY: secret },
    durableObjects: { PRIVATE_OBJECTS: { className: 'PrivateHistoryObject', useSQLite: true } }, cf: false,
  }))
  const url = base + '/chats'
  const auth = { Authorization: 'Bearer ' + personalKey() }
  const put = (data, conditions) => runtime.dispatchFetch(url, { method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/zip', ...conditions }, body: data })
  try {
    const original = randomBytes(1024 * 1024 + 77)
    const saved = await put(original, { 'If-None-Match': '*' })
    assert.equal(saved.status, 204)
    const before = await runtime.dispatchFetch(url, { headers: auth })
    const reader = before.body.getReader()
    const first = await reader.read()
    assert.ok(first.value?.byteLength)
    const replacement = randomBytes(256 * 1024 + 1)
    assert.equal((await put(replacement, { 'If-Match': saved.headers.get('etag') })).status, 204)
    const pieces = [Buffer.from(first.value)]
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      pieces.push(Buffer.from(value))
    }
    assert.deepEqual(Buffer.concat(pieces), original)
    const after = await runtime.dispatchFetch(url, { headers: auth })
    assert.deepEqual(Buffer.from(await after.arrayBuffer()), replacement)
  } finally { await runtime.dispose() }
})

test('history handles failed storage, interrupted uploads and expired signed report sessions', async () => {
  const token = personalKey()
  const headers = { Authorization: 'bearer ' + token }
  const env = {
    HISTORY_SIGNING_KEY: secret,
    HISTORY: { get() { throw new Error('private storage detail') } },
  }
  const result = await worker.fetch(new Request(base + '/chats', { headers }), env)
  assert.equal(result.status, 503)
  assert.equal(await result.text(), '')
  assert.equal(result.headers.get('access-control-allow-origin'), '*')
  assert.match(result.headers.get('cache-control'), /no-store/)
  const body = new ReadableStream({ start(controller) { controller.error(new Error('closed')) } })
  const upload = new Request(base + '/reports', {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body, duplex: 'half',
  })
  assert.equal((await worker.fetch(upload, env)).status, 400)
  assert.equal(upload.body.locked, false)
  const data = token.split('.')[1] + '.' + Math.floor(Date.now() / 1000)
  const mac = await signHex(secret, 'deepseek-report/app-session/v1/' + data)
  const lookup = new Request(base + '/reports/account/id', {
    method: 'POST', headers: { Authorization: 'Bearer r1.' + data + '.' + mac },
  })
  assert.equal((await worker.fetch(lookup, env)).status, 401)
})
