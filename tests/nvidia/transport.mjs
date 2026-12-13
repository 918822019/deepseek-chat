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

const parseForm = new FormData()
parseForm.set(
  'document',
  new Blob([Uint8Array.of(255, 216, 255, 217)], { type: 'image/jpeg' }),
  'page.jpg'
)
const parseUrl = 'https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3.5-parse/parse'
const bridge = globalThis.window.chrome.webview
const originalPost = bridge.postMessage
const posted = Promise.withResolvers()
bridge.postMessage = (message) => {
  originalPost(message)
  posted.resolve(message)
}
const parseResponse = fetchWithDesktopNvidia(parseUrl, {
  ...post,
  body: parseForm,
  signal: AbortSignal.timeout(3000),
})
const ocr = await Promise.race([posted.promise, parseResponse])
bridge.postMessage = originalPost
assert.equal(ocr.Route, 'parse')
assert.equal(ocr.Authorization, authorization)
const multipart = await new Response(Buffer.from(ocr.Body, 'base64'), {
  headers: { 'Content-Type': ocr.ContentType },
}).formData()
const page = multipart.get('document')
assert.equal(page.name, 'page.jpg')
assert.equal(page.type, 'image/jpeg')
assert.deepEqual(new Uint8Array(await page.arrayBuffer()), Uint8Array.of(255, 216, 255, 217))
sendHeaders(ocr.Id, 'application/json')
sendBody(ocr.Id, '{"content":"recognized","finish_reason":"stop"}')
assert.equal((await (await parseResponse).json()).content, 'recognized')

const gateway = 'https://gateway.example.invalid/v1'
await fetchWithDesktopNvidia(gateway + '/models', get)
await fetchWithDesktopNvidia(NVIDIA_BASE_URL + '/embeddings', post)
assert.equal(webRequests.at(-2).url, gateway + '/models')
assert.equal(webRequests.at(-1).url, NVIDIA_BASE_URL + '/embeddings')

globalThis.__NVIDIA_RELAY_BASE_URL__ = NVIDIA_LOCAL_PATH
globalThis.localStorage = { getItem: () => null }
const { normalizeModelConnection, apiKeyScope } = await import('../../src/services/modelPreferences.ts')
const old = { provider: 'nvidia', providerBaseUrl: NVIDIA_LOCAL_PATH + '/', providerModel: model }
assert.deepEqual(normalizeModelConnection(old), { ...old, providerBaseUrl: NVIDIA_BASE_URL })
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
await fetchWithDesktopNvidia(parseUrl, { ...post, body: parseForm })
const macParse = webRequests.at(-1)
assert.equal(macParse.url, NVIDIA_LOCAL_PATH + '/document/parse')
assert.equal(macParse.init.headers.get('X-Workspace-Relay'), '1')
assert.equal(macParse.init.body, parseForm)

globalThis.location = { origin: 'https://example.org', hostname: 'example.org', protocol: 'https:' }
globalThis.window = {}
await fetchWithDesktopNvidia(NVIDIA_BASE_URL + '/models', get)
assert.equal(webRequests.at(-1).url, NVIDIA_BASE_URL + '/models')
assert.deepEqual(normalizeModelConnection(old), old)

const omitCookies = { credentials: 'omit', redirect: 'error' }
for (const [url, options] of [
  [NVIDIA_LOCAL_PATH + '/models', get],
  [location.origin + NVIDIA_LOCAL_PATH + '/models', get],
  [NVIDIA_LOCAL_PATH + '/chat/completions', post],
  [NVIDIA_LOCAL_PATH + '/chat/completions', { ...post, headers: {}, body: '{}' }],
]) {
  await fetchWithDesktopNvidia(url, { ...options, ...omitCookies })
  const forwarded = webRequests.at(-1)
  assert.equal(forwarded.url, url)
  assert.equal(forwarded.init.credentials, 'same-origin')
  assert.equal(forwarded.init.redirect, 'error')
  assert.deepEqual(forwarded.init.headers, options.headers)
  assert.equal(forwarded.init.body, options.body)
}
for (const url of [NVIDIA_BASE_URL + '/models', gateway.replace('/v1', NVIDIA_LOCAL_PATH) + '/models']) {
  await fetchWithDesktopNvidia(url, { ...get, ...omitCookies })
  assert.equal(webRequests.at(-1).init.credentials, 'omit')
}

// A regular browser may use the official endpoint through its own local app server.
// Probe without a key. A static page or a custom gateway must keep its selected route.
const savedFetch = globalThis.fetch
globalThis.location = { origin: 'http://localhost:8080', hostname: 'localhost', protocol: 'http:' }
let probes = 0
let advertisesLocalApp = false
globalThis.fetch = async (url, init) => {
  if (url === '/') {
    probes++
    assert.equal(init.method, 'HEAD')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).has('Authorization'), false)
    return new Response(null, { headers: advertisesLocalApp ? { 'X-Chat-Demo-Web': '1' } : {} })
  }
  return savedFetch(url, init)
}
await fetchWithDesktopNvidia(gateway + '/models', get)
assert.equal(probes, 0)
await fetchWithDesktopNvidia(NVIDIA_BASE_URL + '/models', get)
assert.equal(probes, 1)
assert.equal(webRequests.at(-1).url, NVIDIA_BASE_URL + '/models')

advertisesLocalApp = true
const localApp = await import('../../src/services/api/webview2.ts?local-app')
await Promise.all([
  localApp.fetchWithDesktopNvidia(NVIDIA_BASE_URL + '/models', get),
  localApp.fetchWithDesktopNvidia(NVIDIA_BASE_URL + '/chat/completions', post),
])
assert.equal(probes, 2)
const [localModels, localChat] = webRequests.slice(-2)
assert.equal(localModels.url, NVIDIA_LOCAL_PATH + '/models')
assert.equal(localChat.url, NVIDIA_LOCAL_PATH + '/chat/completions')
assert.equal(new Headers(localChat.init.headers).get('Authorization'), authorization)
assert.equal(localChat.init.body, body)
assert.equal(localChat.init.credentials, 'omit')
assert.equal(localChat.init.redirect, 'error')
globalThis.fetch = savedFetch
globalThis.location = { origin: 'https://example.org', hostname: 'example.org', protocol: 'https:' }
console.log('PASS direct model listing and chat through the verified loopback app')

const { resolveProvider } = await import('../../src/services/api/providers.ts')
const { streamOpenAI } = await import('../../src/services/api/openai.ts')
const reasoningCases = [
  [model, '', false, 'none', {}],
  ['nvidia/nemotron-3.5-lightning-30b-a3b', '', true, 3072, { chat_template_kwargs: { enable_thinking: true }, reasoning_budget: 3072 }],
  ['nvidia/nemotron-3-super-120b-a12b', '', false, 'none', { chat_template_kwargs: { enable_thinking: false } }],
  ['nvidia/nemotron-3-ultra-550b-a55b', NVIDIA_LOCAL_PATH + '/', true, 'medium', {
    chat_template_kwargs: { enable_thinking: true, medium_effort: true },
  }],
  ['mistralai/mistral-large-4-1t-a52b', '', false, 'none', {}],
  ['mistralai/mistral-large-4-1t-a52b', '', true, 'low', { reasoning_effort: 'low' }],
  ['moonshotai/kimi-k3.1-pro', '', true, 'max', { reasoning_effort: 'max' }],
  ['moonshotai/kimi-k3.1-pro', '', false, 'none', {}],
  ['openai/gpt-oss-20b', '', true, 'low', { reasoning_effort: 'low' }],
  ['openai/gpt-oss-20b', gateway, true, 'low', {}],
  ['unlisted/model', '', true, 'high', {}],
]
for (const [id, baseUrl, enabled, effort, expected] of reasoningCases) {
  const provider = resolveProvider('nvidia', { baseUrl, model: id })
  const request = {
    system: '',
    messages: [{ role: 'user', content: 'Sample question' }],
    thinking: { type: enabled ? 'enabled' : 'disabled' },
  }
  const events = streamOpenAI(provider, 'fixture', request, new AbortController().signal, async (url, init) => {
    assert.equal(url, (baseUrl.replace(/\/+$/, '') || NVIDIA_BASE_URL) + '/chat/completions')
    const { messages, stream, model: sentModel, ...options } = JSON.parse(init.body)
    assert.equal(sentModel, id)
    assert.equal(stream, true)
    assert.equal(messages.at(-1).content, 'Sample question')
    assert.deepEqual(options, expected, id)
    return new Response(
      'data: {"choices":[{"delta":{"reasoning_content":"work","content":"answer"},"finish_reason":"stop"}]}\n\n'
    )
  }, true, effort)
  const eventsReceived = await Array.fromAsync(events)
  assert.ok(eventsReceived.some((event) => event.delta?.type === 'thinking_delta'))
  assert.ok(eventsReceived.some((event) => event.delta?.type === 'text_delta'))
  assert.equal(eventsReceived.at(-1).type, 'message_stop')
}
console.log('PASS NVIDIA native listing and streaming, auth errors, cancellation, legacy settings, and browser or gateway routing')
console.log('PASS per-model reasoning controls and reasoning/text stream separation')
