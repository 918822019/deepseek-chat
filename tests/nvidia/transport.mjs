import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'

// Resolve the app's emitted .js import names against the TypeScript source in Node.
const source = new URL('../../src/', import.meta.url).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(source) && specifier.startsWith('.') && specifier.endsWith('.js')) {
      const candidate = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
      if (existsSync(candidate)) {
        return nextResolve(candidate.href, context)
      }
    }
    return nextResolve(specifier, context)
  },
})

const { NVIDIA_BASE_URL, NVIDIA_LOCAL_PATH } = await import('../../src/services/api/nvidiaEndpoint.ts')
const { fetchWithDesktopNvidia } = await import('../../src/services/api/webview2.ts')
const webRequests = []
globalThis.fetch = async (url, init) => {
  webRequests.push({ url, init })
  return new Response('web response')
}

const nativeRequests = []
const messages = new EventTarget()
const send = (data) => messages.dispatchEvent(new MessageEvent('message', { data }))
globalThis.location = {
  origin: 'https://desktop.chat-demo.localhost',
  hostname: 'desktop.chat-demo.localhost',
  protocol: 'https:',
}
globalThis.window = {
  chrome: {
    webview: {
      postMessage: (request) => nativeRequests.push(request),
      addEventListener: messages.addEventListener.bind(messages),
      removeEventListener: messages.removeEventListener.bind(messages),
    },
  },
}
const model = 'stepfun-ai/step-5-preview'
const authorization = 'Bearer fixture-nvidia-key'
const get = { method: 'GET', headers: { Authorization: authorization } }
const sendHeaders = (id, contentType, status = 200) =>
  send({ id, type: 'headers', status, contentType })
const sendBody = (id, body) => {
  send({ id, type: 'chunk', data: Buffer.from(body).toString('base64') })
  send({ id, type: 'end' })
}

const catalogue = fetchWithDesktopNvidia(NVIDIA_BASE_URL + '/models', get)
const listing = nativeRequests.at(-1)
assert.equal(listing.Route, 'models')
assert.equal(listing.Authorization, authorization)
assert.equal(listing.Body, null)
sendHeaders(listing.Id, 'application/json')
sendBody(listing.Id, JSON.stringify({ data: [{ id: model }] }))
assert.equal((await (await catalogue).json()).data[0].id, model)

const denied = fetchWithDesktopNvidia(NVIDIA_LOCAL_PATH + '/models', get)
const deniedId = nativeRequests.at(-1).Id
assert.equal(nativeRequests.at(-1).Route, 'models')
sendHeaders(deniedId, 'application/json', 401)
sendBody(deniedId, '{"error":{"message":"Unauthorized"}}')
assert.equal((await denied).status, 401)
assert.equal(webRequests.length, 0)

const body = JSON.stringify({ model, stream: true, messages: [{ role: 'user', content: 'fixture' }] })
const abort = new AbortController()
const post = { method: 'POST', headers: { Authorization: authorization }, body }
const chat = fetchWithDesktopNvidia(NVIDIA_BASE_URL + '/chat/completions', { ...post, signal: abort.signal })
const generation = nativeRequests.at(-1)
assert.equal(generation.Route, 'chat')
assert.equal(generation.Authorization, authorization)
assert.equal(generation.Body, body)
sendHeaders(generation.Id, 'text/event-stream')
const reader = (await chat).body.getReader()
send({ id: generation.Id, type: 'chunk', data: Buffer.from('data: fixture\n\n').toString('base64') })
assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: fixture\n\n')
const canceled = new Error('fixture canceled')
abort.abort(canceled)
await assert.rejects(reader.read(), (error) => error === canceled)
assert.deepEqual(nativeRequests.at(-1), { Id: generation.Id, Type: 'cancel' })

const gateway = 'https://gateway.example.invalid/v1'
await fetchWithDesktopNvidia(gateway + '/models', get)
await fetchWithDesktopNvidia(NVIDIA_BASE_URL + '/embeddings', post)
assert.equal(webRequests.at(-2).url, gateway + '/models')
assert.equal(webRequests.at(-1).url, NVIDIA_BASE_URL + '/embeddings')

globalThis.__NVIDIA_RELAY_BASE_URL__ = NVIDIA_LOCAL_PATH
globalThis.localStorage = { getItem: () => null }
const { normalizeModelConnection, apiKeyScope } = await import('../../src/services/modelPreferences.ts')
const old = { provider: 'nvidia', providerBaseUrl: NVIDIA_LOCAL_PATH + '/', providerModel: model }
assert.deepEqual(normalizeModelConnection(old), { ...old, providerBaseUrl: '' })
assert.equal(apiKeyScope(old), apiKeyScope({ ...old, providerBaseUrl: '' }))
assert.notEqual(apiKeyScope({ ...old, providerBaseUrl: gateway }), apiKeyScope(old))

globalThis.location = { origin: 'http://127.0.0.1:4312', hostname: '127.0.0.1', protocol: 'http:' }
globalThis.window = { webkit: { messageHandlers: { workspace: {} } } }
await fetchWithDesktopNvidia(NVIDIA_BASE_URL + '/models', get)
await fetchWithDesktopNvidia(NVIDIA_BASE_URL + '/chat/completions', post)
assert.equal(webRequests.at(-2).url, NVIDIA_LOCAL_PATH + '/models')
const mac = webRequests.at(-1)
assert.equal(mac.url, NVIDIA_LOCAL_PATH + '/chat/completions')
assert.equal(mac.init.headers.get('X-Workspace-Relay'), '1')
assert.equal(mac.init.headers.get('Authorization'), authorization)
assert.equal(mac.init.credentials, 'omit')
assert.equal(mac.init.redirect, 'error')
assert.equal(mac.init.body, body)

globalThis.location = { origin: 'https://example.org', hostname: 'example.org', protocol: 'https:' }
globalThis.window = {}
await fetchWithDesktopNvidia(NVIDIA_BASE_URL + '/models', get)
assert.equal(webRequests.at(-1).url, NVIDIA_BASE_URL + '/models')
assert.deepEqual(normalizeModelConnection(old), old)
console.log('PASS NVIDIA native listing and streaming, auth errors, cancellation, legacy settings, and browser or gateway routing')
