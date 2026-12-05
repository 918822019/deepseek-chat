import relay from './nvidia-worker.mjs'

const prefix = '/proxy/nvidia'
export default {
  fetch(request, env) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(prefix + '/')) return env.ASSETS.fetch(request)
    const origin = request.headers.get('Origin')
    if (
      (origin && origin !== url.origin) ||
      request.headers.get('Sec-Fetch-Site') === 'cross-site'
    ) {
      return Response.json(
        { error: { message: 'Use the NVIDIA relay from Chat Demo.' } },
        {
          status: 403,
          headers: { 'Cache-Control': 'no-store' },
        }
      )
    }
    const headers = new Headers(request.headers)
    headers.set('Origin', url.origin)
    return relay.fetch(new Request(request, { headers }), {
      PAGES_ORIGIN: url.origin,
      PATH_PREFIX: prefix,
    })
  },
}
