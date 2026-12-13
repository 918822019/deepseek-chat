import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { createWebServer } from '../../proxy/server.mjs'
import web from '../../proxy/web-worker.mjs'
import worker from '../../proxy/nvidia-worker.mjs'

const env = { PAGES_ORIGIN: 'https://pages.example', WEB_ORIGIN: 'https://app.example' }
const base = 'https://relay.example/v1'
const req = (route, method, headers = {}, body) =>
  new Request(base + route, {
    method,
    headers: { Origin: env.PAGES_ORIGIN, 'Content-Type': 'application/json', ...headers },
    body,
  })

test('CORS and public probes reach NVIDIA; only authenticated chat messages are forwarded', async () => {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    const text = init.body ? await new Response(init.body).text() : null
    calls.push({ url, auth: init.headers.get('Authorization'), text, redirect: init.redirect })
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'fixture' }] })
    if (text === '{}')
      return Response.json({ error: { message: 'model field is required' } }, { status: 400 })
    return new Response('data: test\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
  }
  try {
    const pre = await worker.fetch(req('/chat/completions', 'OPTIONS'), env)
    assert.equal(pre.status, 204)
    assert.equal(pre.headers.get('access-control-allow-origin'), env.PAGES_ORIGIN)
    assert.equal((await worker.fetch(req('/models', 'GET'), env)).status, 200)
    assert.equal(
      (await worker.fetch(req('/models', 'GET', { Origin: 'https://not-allowed.example' }), env))
        .status,
      403
    )
    assert.equal(
      (await worker.fetch(req('/chat/completions', 'POST', {}, '{"messages":[]}'), env)).status,
      401
    )
    const probe = await worker.fetch(req('/chat/completions', 'POST', {}, '{}'), env)
    assert.equal(probe.status, 400)
    assert.ok((await probe.json()).error.message)
    const fixture = await worker.fetch(
      req(
        '/chat/completions',
        'POST',
        { Authorization: 'Bearer nvapi-fixture', Cookie: 'must-not-forward=1' },
        '{"model":"fixture"}'
      ),
      env
    )
    assert.equal(await fixture.text(), 'data: test\n\n')
    assert.deepEqual(
      calls.map((c) => [c.url, c.auth, c.text, c.redirect]),
      [
        ['https://integrate.api.nvidia.com/v1/models', null, null, 'manual'],
        ['https://integrate.api.nvidia.com/v1/chat/completions', null, '{}', 'manual'],
        [
          'https://integrate.api.nvidia.com/v1/chat/completions',
          'Bearer nvapi-fixture',
          '{"model":"fixture"}',
          'manual',
        ],
      ]
    )
  } finally {
    globalThis.fetch = original
  }
})

test('Nemotron Parse relays the authenticated multipart body and rejects anonymous requests', async () => {
  const original = globalThis.fetch
  const parse = (headers, body) => worker.fetch(req('/document/parse', 'POST', headers, body), env)
  const page = new Uint8Array([255, 216, 255, 217])
  const form = new FormData()
  form.set('document', new Blob([page], { type: 'image/jpeg' }), 'page.jpg')
  const calls = []
  globalThis.fetch = async (url, init) => {
    const multipart = await new Response(init.body, { headers: init.headers }).formData()
    const document = multipart.get('document')
    calls.push({
      url,
      method: init.method,
      auth: init.headers.get('authorization'),
      redirect: init.redirect,
      page: new Uint8Array(await document.arrayBuffer()),
    })
    return Response.json({ content: 'recognized', finish_reason: 'stop' })
  }
  try {
    const headers = { Authorization: 'Bearer nvapi-fixture' }
    assert.equal((await parse({}, '{}')).status, 401)
    assert.equal((await parse(headers, '{}')).status, 415)
    assert.equal((await worker.fetch(req('/document/parse', 'OPTIONS'), env)).status, 204)
    const multipart = new Response(form)
    const response = await parse(
      { ...headers, 'Content-Type': multipart.headers.get('content-type') },
      await multipart.arrayBuffer()
    )
    assert.equal((await response.json()).content, 'recognized')
    assert.deepEqual(calls, [
      {
        url: 'https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3.5-parse/parse',
        method: 'POST',
        auth: headers.Authorization,
        redirect: 'manual',
        page,
      },
    ])
  } finally {
    globalThis.fetch = original
  }
})

test('probe read errors, missing bodies and malformed multipart fail before forwarding', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  const broken = new Request(base + '/chat/completions', {
    method: 'POST', duplex: 'half',
    headers: { Origin: env.PAGES_ORIGIN, 'Content-Type': 'application/json' },
    body: new ReadableStream({ start(c) { c.error(new Error('broken stream')) } }),
  })
  const response = await worker.fetch(broken, env)
  assert.equal(response.status, 400)
  assert.equal(broken.body.locked, false)
  const headers = { Authorization: 'Bearer nvapi-test' }
  assert.equal((await worker.fetch(req('/chat/completions', 'POST', headers), env)).status, 400)
  headers['Content-Type'] = 'multipart/form-data; boundary='
  assert.equal((await worker.fetch(req('/document/parse', 'POST', headers, 'x'), env)).status, 415)
  assert.equal(upstream.mock.callCount(), 0)
})

test('redirects release the response body and header timeouts abort the upstream', async (t) => {
  let cancelled = false
  const fake = t.mock.method(globalThis, 'fetch', async () => new Response(
    new ReadableStream({ cancel() { cancelled = true } }), { status: 307 }
  ))
  const redirect = await worker.fetch(req('/models', 'GET'), env)
  assert.equal(redirect.status, 502)
  assert.equal(cancelled, true)
  fake.mock.mockImplementation((url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
  }))
  const schedule = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (fn, delay, ...args) =>
    schedule(fn, delay === 120000 ? 1 : delay, ...args))
  const timeout = await worker.fetch(req('/models', 'GET'), env)
  assert.equal(timeout.status, 504)
  assert.match((await timeout.json()).error.message, /timed out/)
})

test('Node flushes SSE headers before data and aborts the upstream on disconnect',
  { timeout: 10000 }, async (t) => {
    const client = globalThis.fetch
    let signal
    let forwarded
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      signal = init.signal
      forwarded = await new Response(init.body).text()
      return new Response(new ReadableStream({}), {
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      })
    })
    const server = createWebServer()
    server.listen(0, '127.0.0.1')
    t.after(() => { server.closeAllConnections(); server.close() })
    await once(server, 'listening')
    const root = 'http://127.0.0.1:' + server.address().port
    const path = root + '/proxy/nvidia/v1/chat/completions'
    const response = await client(path, {
      method: 'POST', body: '{"model":"test"}',
      headers: { Origin: root, Authorization: 'Bearer nvapi-test', 'Content-Type': 'application/json' },
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('x-accel-buffering'), 'no')
    assert.equal(forwarded, '{"model":"test"}')
    const disconnected = once(signal, 'abort')
    await response.body.cancel()
    await disconnected
    assert.equal((await client(root + '/proxy/nvidia/other')).status, 404)
    assert.equal((await client(root + '/bad%ZZ')).status, 400)
    assert.equal((await client(root + '/bad%5Cpath')).status, 403)
    const login = root + '/api/zlibrary/login'
    const post = (body) => client(login, { method: 'POST', body })
    assert.equal((await post('{')).status, 400)
    assert.equal((await post('x'.repeat(256 * 1024 + 1))).status, 413)
    assert.equal((await post('{"cf_url":"https://untrusted.invalid"}')).status, 400)
  })

test('Web proxy rejects unsafe origins, invalid parameters and untrusted download redirects', async (t) => {
  const root = 'https://app.example/api/zlibrary/'
  const call = (data, origin = env.WEB_ORIGIN) => web.fetch(new Request(root + 'download', {
    method: 'POST', body: JSON.stringify(data), headers: { Origin: origin, 'Content-Type': 'application/json' },
  }), {})
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(url)
    assert.equal(init.redirect, 'manual')
    if (url.endsWith('/profile')) {
      return Response.json({ success: true, user: { id: 1, remix_userkey: 'test' } })
    }
    if (url.endsWith('/file')) {
      return Response.json({ file: { downloadLink: 'https://cdn.zlib.bz/fixture' } })
    }
    return Response.redirect('https://untrusted.invalid/file')
  })
  const denied = await call({}, 'https://untrusted.invalid')
  assert.equal(denied.status, 403)
  assert.equal(denied.headers.has('access-control-allow-origin'), false)
  assert.equal((await call({ credentials: { domain: 'untrusted.invalid' } })).status, 400)
  assert.equal((await call({ book_id: '../other' })).status, 400)
  assert.equal((await call({ data: 'x'.repeat(256 * 1024) })).status, 413)
  assert.equal(calls.length, 0)
  const result = await call({ remix_userid: '1', remix_userkey: 'test', book_id: 1, hash: 'abc' })
  assert.equal(result.status, 502)
  assert.deepEqual(calls, [
    'https://zlib.bz/eapi/user/profile',
    'https://zlib.bz/eapi/book/1/abc/file',
    'https://cdn.zlib.bz/fixture',
  ])
})

test('saved library accounts are encrypted, readable across refreshes and reject tampering', async (t) => {
  const records = new Map()
  const ZLIB_STORE = {
    put: (key, value) => records.set(key, value),
    get: (key) => JSON.parse(records.get(key) ?? 'null'),
    delete: (key) => records.delete(key),
  }
  const call = (path, credentials) => web.fetch(new Request(env.WEB_ORIGIN + '/api/zlibrary/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credentials }),
  }), { ZLIB_STORE })
  const user = { id: 12, remix_userkey: 'fixture-private-key' }
  const upstream = t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/profile') && !init.headers.Cookie.includes(user.remix_userkey)) {
      return Response.json({ success: false })
    }
    return Response.json({ success: true, user })
  })
  const password = 'fixture-private-password'
  const response = await call('cf-account/save', { email: 'test@example.org', password })
  assert.equal(response.status, 200)
  const { cf_token } = await response.json()
  const [key] = records.keys()
  const sealed = records.get(key)
  for (const secret of [password, user.remix_userkey, cf_token]) {
    assert.ok(!sealed.includes(secret))
  }
  assert.equal((await call('login', { cf_token })).status, 200)
  const original = JSON.parse(sealed)
  original.iv[0] ^= 1
  records.set(key, JSON.stringify(original))
  const count = upstream.mock.callCount()
  assert.equal((await call('login', { cf_token })).status, 503)
  assert.equal(upstream.mock.callCount(), count)
  records.set(key, JSON.stringify({
    email: 'test@example.org', password, remix_userid: '12', remix_userkey: 'expired',
  }))
  assert.equal((await call('login', { cf_token })).status, 200)
  assert.equal(JSON.parse(records.get(key)).version, 1)
  assert.ok(!records.get(key).includes(password))
  assert.equal((await call('login', { cf_token })).status, 200)
  assert.equal((await call('cf-account/delete', { cf_token })).status, 200)
  assert.equal((await call('login', { cf_token })).status, 401)
})
