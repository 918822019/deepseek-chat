import assert from 'node:assert/strict'
import test from 'node:test'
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
