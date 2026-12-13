const upstreamOrigin = 'https://integrate.api.nvidia.com'
const parsePath = '/v1/document/parse'
const parseUrl = 'https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3.5-parse/parse'
const routes = new Map([
  ['/v1/models', 'GET'],
  ['/v1/chat/completions', 'POST'],
  [parsePath, 'POST'],
])

const jsonError = (status, message, headers) =>
  Response.json({ error: { message } }, { status, headers })

const isJson = (request) =>
  request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json'

// Automatic route detection sends exactly two bytes. Read at most this one fixed
// probe without a key. Ordinary messages can only use the authenticated branch.
async function isEmptyProbe(request) {
  if (!request.body || !isJson(request)) return false
  const reader = request.body.getReader()
  let cancelled = false
  const cancel = () => {
    cancelled = true
    void reader.cancel().catch(() => {})
  }
  const timer = setTimeout(cancel, 10000)
  request.signal.addEventListener('abort', cancel, { once: true })
  let pos = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return pos === 2 && !cancelled
      if (value.length > 2 - pos) {
        cancel()
        return false
      }
      for (const byte of value) {
        if (byte !== [123, 125][pos++]) {
          cancel()
          return false
        }
      }
    }
  } finally {
    clearTimeout(timer)
    request.signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

// eslint-disable-next-line import/no-default-export
export default {
  async fetch(request, env) {
    const headers = new Headers({ 'cache-control': 'no-store', vary: 'Origin' })
    const origin = request.headers.get('Origin')
    if (!origin || ![env.PAGES_ORIGIN, env.WEB_ORIGIN, env.ANDROID_ORIGIN].includes(origin)) {
      return jsonError(403, 'This origin cannot use the NVIDIA relay.', headers)
    }
    headers.set('access-control-allow-origin', origin)

    const { pathname, search } = new URL(request.url)
    const prefix = env.PATH_PREFIX
    const upstreamPath =
      prefix && pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) : pathname
    const allowedMethod = routes.get(upstreamPath)
    if (!allowedMethod) {
      return jsonError(404, 'Unknown NVIDIA API route.', headers)
    }
    if (request.method === 'OPTIONS') {
      headers.set('access-control-allow-methods', allowedMethod)
      headers.set('access-control-allow-headers', 'Authorization, Content-Type, Accept')
      headers.set('access-control-max-age', '600')
      return new Response(null, { status: 204, headers })
    }
    if (request.method !== allowedMethod) {
      headers.set('allow', `${allowedMethod}, OPTIONS`)
      return jsonError(405, 'Method not allowed.', headers)
    }

    const authorization = request.headers.get('Authorization') ?? ''
    const parse = upstreamPath === parsePath
    let probe = false
    if (request.signal.aborted) return jsonError(400, 'Request aborted.', headers)
    if (!authorization && upstreamPath === '/v1/chat/completions') {
      try {
        probe = await isEmptyProbe(request)
      } catch {
        return jsonError(400, 'Could not read the connection probe.', headers)
      }
    }
    if (
      authorization
        ? !/^Bearer nvapi-[^\s,]+$/i.test(authorization)
        : allowedMethod !== 'GET' && !probe
    ) {
      return jsonError(401, 'Enter your NVIDIA API Catalog key (nvapi-…).', headers)
    }
    if (allowedMethod === 'POST' && !request.body) {
      return jsonError(400, 'Request body required.', headers)
    }
    if (!parse && allowedMethod === 'POST' && !isJson(request)) {
      return jsonError(415, 'Send a JSON chat request.', headers)
    }
    const type = request.headers.get('content-type') ?? ''
    const boundary = /;\s*boundary=(?:"[^"]{1,70}"|[^;\s"]{1,70})\s*(?:;|$)/i
    if (parse && (!/^multipart\/form-data\s*;/i.test(type) || !boundary.test(type))) {
      return jsonError(415, 'Send a multipart document page.', headers)
    }
    const upstreamHeaders = new Headers()
    if (authorization) upstreamHeaders.set('Authorization', authorization)
    for (const name of ['accept', 'content-type']) {
      const value = request.headers.get(name)
      if (value) upstreamHeaders.set(name, value)
    }

    // Limit time to headers only. Long-running SSE responses retain client cancellation.
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), 120000)
    try {
      const target = parse ? parseUrl : upstreamOrigin + upstreamPath + (authorization ? search : '')
      const response = await fetch(target, {
        method: allowedMethod,
        headers: upstreamHeaders,
        body: probe ? '{}' : request.body,
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.any([request.signal, deadline.signal]),
        duplex: 'half',
      })
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => {})
        return jsonError(502, 'NVIDIA NIM returned an unexpected redirect.', headers)
      }
      if (probe && [400, 401, 422].includes(response.status)) {
        void response.body?.cancel().catch(() => {})
        return jsonError(response.status, 'NVIDIA received the connection probe.', headers)
      }
      const responseType = response.headers.get('content-type') ?? 'application/json'
      headers.set('content-type', responseType)
      headers.set('x-content-type-options', 'nosniff')
      headers.set('content-security-policy', "default-src 'none'; sandbox")
      if (/^text\/event-stream\b/i.test(responseType)) {
        headers.set('cache-control', 'no-store, no-transform')
        headers.set('x-accel-buffering', 'no')
      }
      return new Response(response.body, { status: response.status, headers })
    } catch {
      if (deadline.signal.aborted) {
        return jsonError(504, 'NVIDIA NIM timed out.', headers)
      }
      return jsonError(502, 'Could not connect to NVIDIA NIM.', headers)
    } finally {
      clearTimeout(timer)
    }
  },
}
