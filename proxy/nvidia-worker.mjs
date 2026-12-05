const upstreamOrigin = 'https://integrate.api.nvidia.com'
const routes = new Map([
  ['/v1/models', 'GET'],
  ['/v1/chat/completions', 'POST'],
])

const jsonError = (status, message, headers) =>
  Response.json({ error: { message } }, { status, headers })

// Automatic route detection sends exactly two bytes. Read at most this one fixed
// probe without a key. Ordinary messages can only use the authenticated branch.
async function isEmptyProbe(request) {
  if (!request.body || request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')
    return false
  const reader = request.body.getReader()
  let pos = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return pos === 2
      if (value.length > 2 - pos) {
        void reader.cancel().catch(() => {})
        return false
      }
      for (const byte of value) {
        if (byte !== [123, 125][pos++]) {
          void reader.cancel().catch(() => {})
          return false
        }
      }
    }
  } finally {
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

    const { pathname } = new URL(request.url)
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
    const probe = !authorization && allowedMethod === 'POST' && (await isEmptyProbe(request))
    if (
      authorization
        ? !/^Bearer nvapi-[^\s,]+$/i.test(authorization)
        : allowedMethod !== 'GET' && !probe
    ) {
      return jsonError(401, 'Enter your NVIDIA API Catalog key (nvapi-…).', headers)
    }
    const upstreamHeaders = new Headers()
    if (authorization) upstreamHeaders.set('Authorization', authorization)
    for (const name of ['accept', 'content-type']) {
      const value = request.headers.get(name)
      if (value) upstreamHeaders.set(name, value)
    }

    try {
      const response = await fetch(`${upstreamOrigin}${upstreamPath}`, {
        method: allowedMethod,
        headers: upstreamHeaders,
        body: probe ? '{}' : request.body,
        cache: 'no-store',
        redirect: 'manual',
        signal: request.signal,
      })
      if (response.status >= 300 && response.status < 400) {
        return jsonError(502, 'NVIDIA NIM returned an unexpected redirect.', headers)
      }
      if (probe && [400, 401, 422].includes(response.status)) {
        void response.body?.cancel().catch(() => {})
        return jsonError(response.status, 'NVIDIA received the connection probe.', headers)
      }
      headers.set('content-type', response.headers.get('content-type') ?? 'application/json')
      return new Response(response.body, { status: response.status, headers })
    } catch {
      return jsonError(502, 'Could not connect to NVIDIA NIM.', headers)
    }
  },
}
