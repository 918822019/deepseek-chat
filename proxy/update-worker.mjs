const DEFAULT_REPO = '918822019/deepseek-chat'
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const TAG_PATTERN = /^v?[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/
const FILE_PATTERN = /^[A-Za-z0-9._-]+$/
const ALLOWED_EXTENSIONS = ['.exe', '.apk', '.dmg', '.zip', '.json']

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
}

function resolveRepo(env) {
  const candidate = typeof env?.UPDATE_GITHUB_REPO === 'string' ? env.UPDATE_GITHUB_REPO.trim() : ''
  return candidate && REPO_PATTERN.test(candidate) ? candidate : DEFAULT_REPO
}

export function isUpdateWorkerPath(pathname) {
  return (
    pathname === '/update.json' ||
    pathname === '/ota-bundle.zip' ||
    pathname === '/api/update/github-release' ||
    pathname.startsWith('/api/update/asset/')
  )
}

function isAllowedAssetFile(filename) {
  if (!filename || filename.length > 180 || filename.includes('..') || !FILE_PATTERN.test(filename)) {
    return false
  }
  if (filename === 'SHA256SUMS.txt') return true
  const lower = filename.toLowerCase()
  return ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

export async function handleUpdateWorker(request, env) {
  const url = new URL(request.url)
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { ...CORS_HEADERS, 'Access-Control-Max-Age': '600' },
    })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed.', {
      status: 405,
      headers: { ...CORS_HEADERS, Allow: 'GET, HEAD, OPTIONS' },
    })
  }

  if (url.pathname === '/update.json' || url.pathname === '/ota-bundle.zip') {
    if (!env?.ASSETS) {
      return Response.json(
        { error: 'Static assets binding unavailable.' },
        { status: 503, headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' } }
      )
    }
    const cleanUrl = new URL(url.pathname, url.origin)
    const assetRes = await env.ASSETS.fetch(new Request(cleanUrl, { method: request.method }))
    const headers = new Headers(assetRes.headers)
    for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v)
    if (url.pathname === '/update.json') {
      headers.set('Cache-Control', 'no-store, max-age=0')
      headers.set('Content-Type', 'application/json; charset=utf-8')
    } else {
      headers.set('Cache-Control', 'public, max-age=300')
      headers.set('Content-Type', 'application/zip')
    }
    return new Response(request.method === 'HEAD' ? null : assetRes.body, {
      status: assetRes.status,
      statusText: assetRes.statusText,
      headers,
    })
  }

  const repo = resolveRepo(env)

  if (url.pathname === '/api/update/github-release') {
    const cacheKey = new Request(`https://update-cache.internal/${repo}/releases/latest`, {
      method: 'GET',
    })
    const edgeCache = typeof caches !== 'undefined' && caches?.default ? caches.default : null
    if (edgeCache && request.method === 'GET') {
      const cached = await edgeCache.match(cacheKey)
      if (cached) return cached
    }
    try {
      const upstream = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'deepseek-chat-updater/1.0',
        },
        signal: request.signal,
      })
      if (!upstream.ok) {
        return Response.json(
          { ok: false, status: upstream.status },
          { status: upstream.status === 404 ? 404 : 502, headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' } }
        )
      }
      const raw = await upstream.json()
      const sanitized = {
        tag_name: typeof raw.tag_name === 'string' ? raw.tag_name : '',
        name: typeof raw.name === 'string' ? raw.name : '',
        html_url: typeof raw.html_url === 'string' ? raw.html_url : '',
        published_at: typeof raw.published_at === 'string' ? raw.published_at : '',
        prerelease: Boolean(raw.prerelease),
        body: typeof raw.body === 'string' ? raw.body : '',
        assets: Array.isArray(raw.assets)
          ? raw.assets.map((asset) => ({
              name: typeof asset?.name === 'string' ? asset.name : '',
              size: typeof asset?.size === 'number' ? asset.size : 0,
              digest: typeof asset?.digest === 'string' ? asset.digest : '',
              browser_download_url:
                typeof asset?.browser_download_url === 'string' ? asset.browser_download_url : '',
            }))
          : [],
      }
      const response = Response.json(sanitized, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Cache-Control': 'public, max-age=180',
        },
      })
      if (edgeCache && request.method === 'GET') {
        await edgeCache.put(cacheKey, response.clone()).catch(() => {})
      }
      return request.method === 'HEAD'
        ? new Response(null, { status: 200, headers: response.headers })
        : response
    } catch {
      return Response.json(
        { ok: false, error: 'GitHub release upstream unreachable.' },
        { status: 502, headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' } }
      )
    }
  }

  if (url.pathname.startsWith('/api/update/asset/')) {
    const rest = url.pathname.slice('/api/update/asset/'.length).split('/')
    if (rest.length !== 2) {
      return Response.json(
        { ok: false, error: 'Invalid update asset path.' },
        { status: 400, headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' } }
      )
    }
    let tag = ''
    let filename = ''
    try {
      tag = decodeURIComponent(rest[0])
      filename = decodeURIComponent(rest[1])
    } catch {
      return Response.json(
        { ok: false, error: 'Malformed path encoding.' },
        { status: 400, headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' } }
      )
    }
    if (!TAG_PATTERN.test(tag) || !isAllowedAssetFile(filename)) {
      return Response.json(
        { ok: false, error: 'Disallowed update asset.' },
        { status: 400, headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' } }
      )
    }
    const targetUrl = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`
    const forwardHeaders = { 'User-Agent': 'deepseek-chat-updater/1.0' }
    const range = request.headers.get('Range')
    if (range) forwardHeaders.Range = range

    try {
      const upstream = await fetch(targetUrl, {
        method: request.method,
        headers: forwardHeaders,
        redirect: 'follow',
        signal: request.signal,
      })
      if (!upstream.ok && upstream.status !== 206) {
        return Response.json(
          { ok: false, status: upstream.status },
          {
            status: upstream.status === 404 ? 404 : 502,
            headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' },
          }
        )
      }
      const headers = new Headers()
      for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v)
      for (const pass of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag']) {
        const val = upstream.headers.get(pass)
        if (val) headers.set(pass, val)
      }
      headers.set('Content-Disposition', `attachment; filename="${filename}"`)
      headers.set('Cache-Control', 'public, max-age=3600')
      headers.set('X-Content-Type-Options', 'nosniff')
      return new Response(request.method === 'HEAD' ? null : upstream.body, {
        status: upstream.status,
        headers,
      })
    } catch {
      return Response.json(
        { ok: false, error: 'Release asset upstream unreachable.' },
        { status: 502, headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' } }
      )
    }
  }

  return new Response('Not found.', { status: 404, headers: CORS_HEADERS })
}
