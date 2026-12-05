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

const workerModules = ['worker.mjs', 'auth.mjs', 'reports.mjs', 'report-page.mjs', 'object-store.mjs'].map((name) => ({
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
