import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'

const source = new URL('../../src/', import.meta.url).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(source) && specifier.startsWith('.') && specifier.endsWith('.js')) {
      const ts = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
      if (existsSync(ts)) return nextResolve(ts.href, context)
    }
    return nextResolve(specifier, context)
  },
})

globalThis.location = new URL('https://pages.example.test/')
globalThis.window = new EventTarget()
const official = 'https://integrate.api.nvidia.com/v1'
const relay = 'https://project-relay.example.test/v1'
globalThis.__NVIDIA_RELAY_BASE_URL__ = relay
const { detectNvidiaRoute, invalidateNvidiaRoute } = await import('../../src/services/api/nvidiaRoute.ts')
const response = (status) => Response.json({ error: { message: 'A model or API key is required.' } }, { status })
const probes = []
let directResponse = () => { throw new TypeError('Cross-origin request blocked') }
let relayResponse = () => response(401)
globalThis.fetch = async (url, init) => {
  probes.push(url)
  assert.equal(init.method, 'POST')
  assert.equal(init.credentials, 'omit')
  assert.equal(init.redirect, 'error')
  assert.equal(new Headers(init.headers).get('Authorization'), '')
  assert.equal(new Headers(init.headers).get('Content-Type'), 'application/json')
  assert.equal(init.body, '{}')
  return url === official + '/chat/completions' ? directResponse() : relayResponse()
}

const expectedRelay = { kind: 'relay', baseUrl: relay }
assert.deepEqual(await Promise.all([detectNvidiaRoute(), detectNvidiaRoute()]), [expectedRelay, expectedRelay])
assert.deepEqual(probes, [official + '/chat/completions', relay + '/chat/completions'])
invalidateNvidiaRoute('https://custom.example.test/v1/models')
assert.deepEqual(await detectNvidiaRoute(), expectedRelay)
assert.equal(probes.length, 2)

invalidateNvidiaRoute(relay + '/chat/completions')
directResponse = () => response(400)
assert.deepEqual(await detectNvidiaRoute(), { kind: 'direct', baseUrl: official })
assert.equal(probes.length, 3)

invalidateNvidiaRoute()
directResponse = () => response(503)
relayResponse = () => new Response('<html>Static host</html>')
assert.equal(await detectNvidiaRoute(), null)
invalidateNvidiaRoute()
globalThis.__NVIDIA_RELAY_BASE_URL__ = 'http://untrusted.example.test/v1'
assert.equal(await detectNvidiaRoute(), null)
assert.ok(probes.every((url) => [official, relay].some((base) => url === base + '/chat/completions')))

invalidateNvidiaRoute()
let finish
directResponse = () => new Promise((resolve) => { finish = resolve })
const controller = new AbortController()
const waiting = detectNvidiaRoute(controller.signal)
const second = detectNvidiaRoute()
controller.abort()
await assert.rejects(waiting, { name: 'AbortError' })
finish(response(400))
assert.deepEqual(await second, { kind: 'direct', baseUrl: official })

globalThis.__NVIDIA_RELAY_BASE_URL__ = relay
const values = new Map([['chat-demo:provider', 'nvidia'], ['chat-demo:api-key:nvidia', 'nvapi-test-only']])
globalThis.localStorage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, val) => values.set(key, val),
  removeItem: (key) => values.delete(key),
}
const prefs = await import('../../src/services/modelPreferences.ts')
assert.equal(prefs.initialConnection.providerBaseUrl, official)
assert.equal((await prefs.restoreModelPreferences()).connection.providerBaseUrl, official)
await prefs.saveModelConnection({ provider: 'nvidia', providerBaseUrl: '', providerModel: 'test-model' })
const reloaded = await import('../../src/services/modelPreferences.ts?reload')
assert.equal(reloaded.initialConnection.providerBaseUrl, '')
assert.equal((await reloaded.restoreModelPreferences()).connection.providerBaseUrl, '')
const { resolveProvider } = await import('../../src/services/api/providers.ts')
for (const baseUrl of [official, relay, 'https://custom.example.test/v1']) {
  const provider = resolveProvider('nvidia', { baseUrl, model: 'test-model' })
  assert.equal(provider.baseUrl, baseUrl)
  assert.equal(provider.autoNvidia, undefined)
}
assert.equal(resolveProvider('nvidia', { baseUrl: '', model: 'test-model' }).autoNvidia, true)
console.log('PASS NVIDIA route detection, credential-free probes, cancellation, pinned addresses and saved-key migration')

const { nvidiaChatIssue } = await import('../../src/services/api/nvidiaEndpoint.ts')
assert.equal(nvidiaChatIssue(503, '{"type":"Overloaded","details":{"limit_kind":"max_wait_ms"}}'), 'nvidiaModelBusy')
assert.equal(nvidiaChatIssue(503, 'Worker unavailable'), null)
assert.equal(nvidiaChatIssue(404, 'Not Found'), 'nvidiaTestModelUnavailable')
assert.equal(nvidiaChatIssue(429, ''), 'nvidiaRateLimited')
