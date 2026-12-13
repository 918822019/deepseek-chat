import { checkDestination, domains, libraryDomain, maxBodyBytes, validPayload } from './zlibrary-policy.mjs'

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Safari/537.36'
const ACCEPT_HEADER =
  'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7'

const json = (data, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })

const upstreamError = (error, status = 502) => {
  if (error?.name === 'TimeoutError') {
    return json({ ok: false, error: 'Z-Library request timed out' }, 504)
  }
  return json({ ok: false, error: error instanceof Error ? error.message : 'Request failed' }, status)
}

const hashToken = async (token) => {
  const bytes = new TextEncoder().encode(String(token))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

// The lookup hash is stored in KV. Derive a separate encryption key from the
// high-entropy client token, so the lookup hash alone cannot decrypt the record.
async function accountKey(token) {
  const material = new TextEncoder().encode('deepseek-chat/zlibrary/account/v1/' + token)
  const key = await crypto.subtle.digest('SHA-256', material)
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function storeAccount(kv, name, token, account) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = new TextEncoder().encode(JSON.stringify(account))
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await accountKey(token), plaintext)
  const sealed = btoa(Array.from(new Uint8Array(ciphertext), (n) => String.fromCharCode(n)).join(''))
  await kv.put(name, JSON.stringify({ version: 1, iv: Array.from(iv), sealed }))
}

async function readAccount(kv, name, token) {
  const record = await kv.get(name, 'json')
  if (!record) return null
  // Existing unversioned accounts are upgraded on the next save or credential refresh.
  if (record.version === undefined && record.remix_userid) return record
  if (record.version !== 1 || record.iv?.length !== 12 || typeof record.sealed !== 'string') {
    throw new Error('Invalid saved account')
  }
  const ciphertext = Uint8Array.from(atob(record.sealed), (ch) => ch.charCodeAt(0))
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Uint8Array.from(record.iv) }, await accountKey(token), ciphertext
  )
  return JSON.parse(new TextDecoder().decode(plaintext))
}

const generateCfToken = () => {
  const bytes = new Uint8Array(18)
  crypto.getRandomValues(bytes)
  return `zlib_cf_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

const SESSION_COOKIE_HTTPS = '__Host-app-session'
const SESSION_COOKIE_HTTP = 'app-session'
const SESSION_TTL_SEC = 7 * 24 * 60 * 60

const hmacSha256Hex = async (secret, message) => {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(String(message)))
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('')
}

const constantTimeEqual = async (a, b) => {
  const salt = 'deepseek-chat/const-eq/v1'
  const [ha, hb] = await Promise.all([hmacSha256Hex(salt, a), hmacSha256Hex(salt, b)])
  let diff = 0
  for (let i = 0; i < ha.length; i += 1) {
    diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i)
  }
  return diff === 0
}

const parseCookies = (request) => {
  const raw = request.headers.get('Cookie') || ''
  const out = {}
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=')
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim()
    }
  }
  return out
}

const signAppSession = async (secret) => {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC
  const sig = await hmacSha256Hex(secret, `deepseek-chat/app-session/v1/${exp}`)
  return `${exp}.${sig}`
}

const verifyAppAuth = async (request, env) => {
  const secret = typeof env?.APP_ACCESS_KEY === 'string' ? env.APP_ACCESS_KEY : ''
  if (!secret) {
    return { required: false, authenticated: true }
  }
  const headerKey =
    request.headers.get('X-App-Key') ||
    /^Bearer +(.+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1] ||
    ''
  if (headerKey && (await constantTimeEqual(headerKey, secret))) {
    return { required: true, authenticated: true }
  }
  const cookies = parseCookies(request)
  const secure = new URL(request.url).protocol === 'https:'
  const token = cookies[secure ? SESSION_COOKIE_HTTPS : SESSION_COOKIE_HTTP] || ''
  const match = /^(\d{10,12})\.([a-f0-9]{64})$/.exec(token)
  if (match && Number(match[1]) > Math.floor(Date.now() / 1000)) {
    const expected = await hmacSha256Hex(secret, `deepseek-chat/app-session/v1/${match[1]}`)
    if (await constantTimeEqual(match[2], expected)) {
      return { required: true, authenticated: true }
    }
  }
  return { required: true, authenticated: false }
}

const buildSessionCookieHeader = (url, value, maxAge) => {
  const isHttps = url.protocol === 'https:'
  const name = isHttps ? SESSION_COOKIE_HTTPS : SESSION_COOKIE_HTTP
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps ? '; Secure' : ''}`
}

const formatBook = (book) => ({
  id: book.id,
  hash: book.hash,
  title: book.title,
  author: book.author,
  year: book.year,
  language: book.language,
  extension: book.extension,
  filesizeString: book.filesizeString || book.filesize,
  cover: book.cover,
  description: book.description,
  href: book.href,
})

const safeFilename = (name) =>
  String(name || 'zlibrary_book')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .trim() || 'zlibrary_book'

const eapiHeaders = (cookieMap, targetUrl) => {
  const cookies = Object.entries(cookieMap).map(([k, v]) => `${k}=${v}`)
  const origin = `${targetUrl.protocol}//${targetUrl.host}`
  return {
    Accept: ACCEPT_HEADER,
    'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent': USER_AGENT,
    Origin: origin,
    Referer: `${origin}/`,
    Cookie: cookies.join('; '),
  }
}

const buildCookieMap = (creds) => {
  const map = { siteLanguageV2: 'en' }
  if (creds?.remix_userid && creds?.remix_userkey) {
    map.remix_userid = String(creds.remix_userid)
    map.remix_userkey = String(creds.remix_userkey)
  }
  return map
}

const mergeSetCookies = (cookieMap, headers) => {
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
  for (const raw of list) {
    const pair = raw.split(';', 1)[0]
    const eq = pair.indexOf('=')
    if (eq > 0) {
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      if (name) {
        cookieMap[name] = value
      }
    }
  }
}

async function eapiRequest(signal, domain, path, creds, { method = 'GET', params, form } = {}) {
  let targetUrl = new URL(`https://${domain}${path}`)
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') {
        targetUrl.searchParams.set(k, String(v))
      }
    }
  }

  let bodyStr
  if (form) {
    const body = new URLSearchParams()
    for (const [k, v] of Object.entries(form)) {
      if (v !== undefined && v !== null && v !== '') {
        body.set(k, String(v))
      }
    }
    bodyStr = body.toString()
  }

  const cookieMap = buildCookieMap(creds)
  let currentMethod = method
  let currentBody = bodyStr

  for (let hop = 0; hop < 8; hop += 1) {
    checkDestination(targetUrl)
    const headers = eapiHeaders(cookieMap, targetUrl)
    if (currentMethod === 'POST' && currentBody !== undefined) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded'
    }
    const res = await fetch(targetUrl.toString(), {
      method: currentMethod,
      headers,
      body: currentMethod === 'GET' || currentMethod === 'HEAD' ? undefined : currentBody,
      redirect: 'manual',
      signal,
    })
    mergeSetCookies(cookieMap, res.headers)

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      void res.body?.cancel().catch(() => {})
      const loc = res.headers.get('location')
      if (!loc) {
        throw new Error(`Redirect (${res.status}) without Location header`)
      }
      targetUrl = new URL(loc, targetUrl)
      if (res.status === 301 || res.status === 302 || res.status === 303) {
        currentMethod = 'GET'
        currentBody = undefined
      }
      continue
    }

    const text = await res.text()
    try {
      return JSON.parse(text)
    } catch {
      throw new Error('Invalid Z-Library response (HTTP ' + res.status + ')')
    }
  }

  throw new Error('Too many Z-Library redirects')
}

async function eapiWithFallback(signal, domain, path, creds, options) {
  try {
    return { data: await eapiRequest(signal, domain, path, creds, options), domain }
  } catch (primaryErr) {
    if (signal.aborted) throw signal.reason
    const alternatives = domains.filter((d) => d !== domain)
    for (const alt of alternatives.slice(0, 4)) {
      try {
        return { data: await eapiRequest(signal, alt, path, creds, options), domain: alt }
      } catch {
        if (signal.aborted) throw signal.reason
      }
    }
    throw primaryErr
  }
}

const eapiGet = (signal, domain, path, creds, params) =>
  eapiRequest(signal, domain, path, creds, { method: 'GET', params })

async function authenticate(signal, domain, creds) {
  if (creds?.remix_userid && creds?.remix_userkey) {
    const { data: profile, domain: workingDomain } = await eapiWithFallback(
      signal,
      domain,
      '/eapi/user/profile',
      creds,
      { method: 'GET' }
    )
    if (!profile?.success) {
      throw new Error(profile?.error || profile?.message || 'Z-Library token authentication failed')
    }
    return {
      remix_userid: String(profile.user.id),
      remix_userkey: profile.user.remix_userkey,
      user: profile.user,
      domain: workingDomain,
    }
  }
  if (creds?.email && creds?.password) {
    const { data: login, domain: workingDomain } = await eapiWithFallback(
      signal,
      domain,
      '/eapi/user/login',
      null,
      {
        method: 'POST',
        form: {
          email: creds.email,
          password: creds.password,
        },
      }
    )
    if (!login?.success) {
      throw new Error(login?.error || login?.message || 'Z-Library login failed')
    }
    return {
      remix_userid: String(login.user.id),
      remix_userkey: login.user.remix_userkey,
      user: login.user,
      domain: workingDomain,
    }
  }
  throw new Error('Missing Z-Library credentials')
}

const PAGING = ['order', 'page', 'limit']
const SIMPLE_ROUTES = {
  '/api/zlibrary/profile': { path: '/eapi/user/profile' },
  '/api/zlibrary/recently': { path: '/eapi/book/recently' },
  '/api/zlibrary/recommended': { path: '/eapi/user/book/recommended' },
  '/api/zlibrary/similar': { path: '/eapi/book/{id}/{hash}/similar', book: true, hash: true },
  '/api/zlibrary/saved': { path: '/eapi/user/book/saved', params: PAGING },
  '/api/zlibrary/downloaded': { path: '/eapi/user/book/downloaded', params: PAGING },
  '/api/zlibrary/save': { path: '/eapi/user/book/{id}/save', book: true },
  '/api/zlibrary/unsave': { path: '/eapi/user/book/{id}/unsave', book: true },
  '/api/zlibrary/delete': { path: '/eapi/user/book/{id}/delete', book: true },
  '/api/zlibrary/send-to': {
    path: '/eapi/book/{id}/{hash}/send-to-{type}',
    book: true,
    hash: true,
    sendTo: true,
  },
  '/api/zlibrary/languages': { path: '/eapi/info/languages' },
  '/api/zlibrary/extensions': { path: '/eapi/info/extensions' },
  '/api/zlibrary/domains': { path: '/eapi/info/domains' },
  '/api/zlibrary/info': { path: '/eapi/info', params: ['switch_language'] },
  '/api/zlibrary/plans': { path: '/eapi/info/plans', params: ['switch_language'] },
  '/api/zlibrary/donations': { path: '/eapi/user/donations' },
}

async function readPayload(request) {
  if (Number(request.headers.get('content-length')) > maxBodyBytes) return null
  const reader = request.body?.getReader()
  if (!reader) throw new Error('Missing body')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        const data = JSON.parse(text + decoder.decode())
        if (data === null) throw new Error('Invalid body')
        return data
      }
      size += value.byteLength
      if (size > maxBodyBytes) {
        void reader.cancel().catch(() => {})
        return null
      }
      text += decoder.decode(value, { stream: true })
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

async function download(link, signal) {
  let url = new URL(link)
  for (let hop = 0; hop < 8; hop++) {
    checkDestination(url, true)
    const response = await fetch(url.href, {
      headers: { 'User-Agent': USER_AGENT }, redirect: 'manual', signal,
    })
    if (response.ok) return response
    void response.body?.cancel().catch(() => {})
    const location = response.headers.get('location')
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
      throw new Error('Upstream download failed (' + response.status + ')')
    }
    url = new URL(location, url)
  }
  throw new Error('Too many download redirects')
}

export async function handleZlibraryWorker(request, env, accountAuthenticated = false) {
  const url = new URL(request.url)
  const appAuth = accountAuthenticated
    ? { required: true, authenticated: true }
    : await verifyAppAuth(request, env)

  if (url.pathname === '/api/zlibrary/status') {
    if (request.method !== 'GET') {
      return new Response(null, { status: 405, headers: { Allow: 'GET' } })
    }
    return json({
      ok: true,
      version: '0.2.0-cf',
      runtime: 'cloudflare-worker',
      kv: Boolean(env?.ZLIB_STORE),
      authRequired: appAuth.required,
      authenticated: appAuth.authenticated,
    })
  }

  if (url.pathname === '/api/zlibrary/auth/status') {
    if (request.method !== 'GET') {
      return new Response(null, { status: 405, headers: { Allow: 'GET' } })
    }
    return json({
      ok: true,
      authRequired: appAuth.required,
      authenticated: appAuth.authenticated,
    })
  }

  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'POST' } })
  }

  if (url.pathname === '/api/zlibrary/auth/logout') {
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Set-Cookie': buildSessionCookieHeader(url, '', 0),
      },
    })
  }

  let body
  try {
    body = await readPayload(request)
    if (body === null) return json({ ok: false, error: 'Request body too large' }, 413)
    if (!validPayload(body)) return json({ ok: false, error: 'Invalid request parameters' }, 400)
  } catch {
    return json({ ok: false, error: 'Invalid JSON body' }, 400)
  }

  if (url.pathname === '/api/zlibrary/auth/login') {
    const secret = typeof env?.APP_ACCESS_KEY === 'string' ? env.APP_ACCESS_KEY : ''
    if (!secret) {
      return json({ ok: true, authRequired: false, authenticated: true })
    }
    const candidate = String(body?.access_key ?? body?.password ?? '')
    if (!candidate || !(await constantTimeEqual(candidate, secret))) {
      return json({ ok: false, error: '访问密码错误' }, 401)
    }
    const sessionValue = await signAppSession(secret)
    return new Response(JSON.stringify({ ok: true, authRequired: true, authenticated: true }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Set-Cookie': buildSessionCookieHeader(url, sessionValue, SESSION_TTL_SEC),
      },
    })
  }

  if (appAuth.required && !appAuth.authenticated) {
    return json({ ok: false, error: '请先输入应用访问密码登录' }, 401)
  }

  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30000)])
  const rawCreds = body?.credentials || body || {}
  const cfTokenInput = typeof rawCreds.cf_token === 'string' ? rawCreds.cf_token.trim() : ''

  if (cfTokenInput && !/^zlib_cf_[a-f0-9]{36}$/.test(cfTokenInput)) {
    return json({ ok: false, error: 'Invalid cf_token' }, 400)
  }

  if (url.pathname === '/api/zlibrary/cf-account/delete') {
    if (!env?.ZLIB_STORE) {
      return json({ ok: false, error: 'CF KV storage is not configured' }, 503)
    }
    if (!cfTokenInput) {
      return json({ ok: false, error: 'Missing cf_token' }, 400)
    }
    const kvKey = `acct:${await hashToken(cfTokenInput)}`
    await env.ZLIB_STORE.delete(kvKey)
    return json({ ok: true })
  }

  if (url.pathname === '/api/zlibrary/cf-account/save') {
    if (!env?.ZLIB_STORE) {
      return json({ ok: false, error: 'CF KV storage is not configured' }, 503)
    }
    const saveDomain = libraryDomain(rawCreds.domain)
    try {
      const auth = await authenticate(signal, saveDomain, rawCreds)
      const cfToken = cfTokenInput || generateCfToken()
      const kvKey = `acct:${await hashToken(cfToken)}`
      const record = {
        email: rawCreds.email ? String(rawCreds.email).trim() : auth.user?.email || '',
        password: rawCreds.password ? String(rawCreds.password) : '',
        remix_userid: auth.remix_userid,
        remix_userkey: auth.remix_userkey,
        domain: auth.domain || saveDomain,
        userName: auth.user?.name || '',
        updatedAt: new Date().toISOString(),
      }
      await storeAccount(env.ZLIB_STORE, kvKey, cfToken, record)
      const limit = Number(auth.user?.downloads_limit ?? 10)
      const today = Number(auth.user?.downloads_today ?? 0)
      return json({
        ok: true,
        cf_token: cfToken,
        domain: record.domain,
        user: {
          id: auth.user.id,
          email: auth.user.email,
          name: auth.user.name,
          remix_userid: auth.remix_userid,
          remix_userkey: auth.remix_userkey,
          downloads_limit: limit,
          downloads_today: today,
        },
        downloads_left: limit - today,
      })
    } catch (error) {
      return upstreamError(error, 400)
    }
  }

  let creds = rawCreds
  let storedKvKey = ''
  let storedRecord = null
  if (cfTokenInput) {
    if (!env?.ZLIB_STORE) {
      return json({ ok: false, error: 'CF KV storage is not configured' }, 503)
    }
    storedKvKey = `acct:${await hashToken(cfTokenInput)}`
    storedRecord = await readAccount(env.ZLIB_STORE, storedKvKey, cfTokenInput)
    if (!storedRecord) {
      return json({ ok: false, error: 'CF account token not found' }, 401)
    }
    // A saved account must use its own host and credential pair.
    creds = storedRecord
  }

  const domain = libraryDomain(creds.domain)
  if (!domain) return json({ ok: false, error: 'Unsupported library domain' }, 400)

  try {
    let auth
    try {
      auth = await authenticate(signal, domain, creds)
    } catch (err) {
      if (signal.aborted) throw signal.reason
      if (storedRecord && creds.remix_userid && creds.email && creds.password) {
        auth = await authenticate(signal, domain, { email: creds.email, password: creds.password })
        if (storedKvKey && env?.ZLIB_STORE) {
          await storeAccount(env.ZLIB_STORE, storedKvKey, cfTokenInput, {
            ...storedRecord,
            remix_userid: auth.remix_userid,
            remix_userkey: auth.remix_userkey,
            domain: auth.domain || domain,
            updatedAt: new Date().toISOString(),
          })
        }
      } else {
        throw err
      }
    }
    const activeDomain = auth.domain || domain
    const activeCreds = {
      remix_userid: auth.remix_userid,
      remix_userkey: auth.remix_userkey,
    }

    if (url.pathname === '/api/zlibrary/login') {
      const limit = Number(auth.user?.downloads_limit ?? 10)
      const today = Number(auth.user?.downloads_today ?? 0)
      return json({
        ok: true,
        user: {
          id: auth.user.id,
          email: auth.user.email,
          name: auth.user.name,
          remix_userid: auth.remix_userid,
          remix_userkey: auth.remix_userkey,
          downloads_limit: limit,
          downloads_today: today,
        },
        downloads_left: limit - today,
      })
    }

    if (url.pathname === '/api/zlibrary/downloads-left') {
      const limit = Number(auth.user?.downloads_limit ?? 10)
      const today = Number(auth.user?.downloads_today ?? 0)
      return json({ ok: true, downloads_left: limit - today })
    }

    if (url.pathname === '/api/zlibrary/search') {
      const query = body?.query || body?.message
      if (!query || !String(query).trim()) {
        return json({ ok: false, error: 'Missing search query' }, 400)
      }
      const page = Math.max(1, Math.floor(Number(body.page) || 1))
      const limit = Math.min(100, Math.max(1, Math.floor(Number(body.limit) || 10)))
      const { data: res } = await eapiWithFallback(signal, activeDomain, '/eapi/book/search', activeCreds, {
        method: 'POST',
        form: {
          message: String(query).trim(),
          yearFrom: body.yearFrom ?? body.year_from,
          yearTo: body.yearTo ?? body.year_to,
          languages: body.languages,
          'extensions[]': body.extensions,
          order: body.order,
          page,
          limit,
        },
      })
      if (!res?.success) {
        throw new Error(res?.error || 'Search failed')
      }
      return json({
        ok: true,
        books: (res.books || []).map(formatBook),
        pagination: res.pagination,
        exactBooksCount: res.exactBooksCount,
      })
    }

    if (url.pathname === '/api/zlibrary/popular') {
      const { data: res } = await eapiWithFallback(signal, activeDomain, '/eapi/book/most-popular', activeCreds, {
        method: 'GET',
        params: { 'switch-language': body.switch_language },
      })
      if (!res?.success) {
        throw new Error(res?.error || 'Failed to fetch popular books')
      }
      return json({ ok: true, books: (res.books || []).map(formatBook) })
    }

    if (url.pathname === '/api/zlibrary/book') {
      const bookId = body.book_id ?? body.id
      const hashId = body.hash_id ?? body.hash
      if (!bookId || !hashId) {
        return json({ ok: false, error: 'Missing book_id or hash_id' }, 400)
      }
      const { data: info, domain: workingDomain } = await eapiWithFallback(
        signal,
        activeDomain,
        `/eapi/book/${bookId}/${hashId}`,
        activeCreds,
        { method: 'GET', params: { 'switch-language': body.switch_language } }
      )
      const formats = await eapiGet(
        signal,
        workingDomain,
        `/eapi/book/${bookId}/${hashId}/formats`,
        activeCreds
      )
      return json({ ok: true, info, formats })
    }

    if (url.pathname === '/api/zlibrary/download') {
      const bookId = body.book_id ?? body.id
      const hashId = body.hash_id ?? body.hash
      if (!bookId || !hashId) {
        return json({ ok: false, error: 'Missing book_id or hash_id' }, 400)
      }
      const { data: fileMeta } = await eapiWithFallback(
        signal,
        activeDomain,
        `/eapi/book/${bookId}/${hashId}/file`,
        activeCreds,
        { method: 'GET' }
      )
      const fileInfo = fileMeta?.file
      if (!fileInfo?.downloadLink) {
        throw new Error(fileMeta?.error || 'Download link unavailable')
      }
      const authorPart = fileInfo.author ? ` (${fileInfo.author})` : ''
      const filename = safeFilename(`${fileInfo.description || 'book'}${authorPart}.${fileInfo.extension || 'bin'}`)
      const encoded = encodeURIComponent(filename.slice(0, 512)).replaceAll("'", '%27')
      const upstream = await download(fileInfo.downloadLink,
        AbortSignal.any([request.signal, AbortSignal.timeout(90000)]))
      return new Response(upstream.body, {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename*=UTF-8''${encoded}`,
          'X-Zlibrary-Filename': encoded,
          'Cache-Control': 'no-store',
        },
      })
    }

    const simple = SIMPLE_ROUTES[url.pathname]
    if (simple) {
      const bookId = body.book_id ?? body.id
      const hashId = body.hash_id ?? body.hash
      if (simple.book && !bookId) {
        return json({ ok: false, error: 'Missing book_id' }, 400)
      }
      if (simple.hash && !hashId) {
        return json({ ok: false, error: 'Missing hash_id' }, 400)
      }
      let toType = ''
      if (simple.sendTo) {
        toType = String(body.to_type || '').toLowerCase()
        if (toType !== 'email' && toType !== 'kindle') {
          return json({ ok: false, error: "to_type must be 'email' or 'kindle'" }, 400)
        }
      }
      const path = simple.path
        .replace('{id}', encodeURIComponent(String(bookId ?? '')))
        .replace('{hash}', encodeURIComponent(String(hashId ?? '')))
        .replace('{type}', toType)
      const params = {}
      for (const key of simple.params || []) {
        if (body[key] !== undefined && body[key] !== '') {
          params[key === 'switch_language' ? 'switch-language' : key] = body[key]
        }
      }
      const { data: res } = await eapiWithFallback(signal, activeDomain, path, activeCreds, {
        method: 'GET',
        params,
      })
      if (res?.success === false) {
        throw new Error(res.error || res.message || 'Request failed')
      }
      const data = Array.isArray(res?.books) ? { ...res, books: res.books.map(formatBook) } : res
      return json({ ok: true, data })
    }

    return json({ ok: false, error: 'Not found' }, 404)
  } catch (error) {
    return upstreamError(error)
  }
}
