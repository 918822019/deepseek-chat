import { pipeline } from 'node:stream/promises'
import { maxBodyBytes, validPayload } from './zlibrary-policy.mjs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../scripts/zlibrary_mcp.py'
)
const pythonCmd = process.env.ZLIBRARY_PYTHON?.trim() || 'python'

const sendJson = (res, status, data) => {
  if (res.destroyed || res.writableEnded) return
  if (res.headersSent) return res.destroy()
  res
    .writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    .end(JSON.stringify(data))
}

function sendUpstreamError(res, error) {
  const timeout = error.name === 'TimeoutError' || error.status === 504
  sendJson(res, timeout ? 504 : 502, {
    ok: false,
    error: timeout ? 'Z-Library request timed out' : 'Z-Library request failed',
  })
}

const readJsonBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBodyBytes) {
        if (total - chunk.length <= maxBodyBytes) {
          reject(Object.assign(new Error('Request body too large'), { status: 413 }))
        }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (total > maxBodyBytes) return
      try {
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
        const data = JSON.parse(raw)
        if (!validPayload(data)) throw new Error()
        resolve(data)
      } catch {
        reject(new Error('Invalid JSON body'))
      }
    })
    req.on('error', reject)
  })

const runBridge = (action, payload, timeoutMs, signal) =>
  new Promise((resolve, reject) => {
    const input = JSON.stringify(payload ?? {})
    signal.throwIfAborted()
    const child = spawn(pythonCmd, ['-X', 'utf8', scriptPath, '--cli', action], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      signal,
    })
    const stdout = []
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        child.kill()
        reject(Object.assign(new Error('Z-Library request timed out'), { status: 504 }))
      }
    }, timeoutMs)

    child.stdout.on('data', (d) => stdout.push(d))
    child.stderr.resume()
    const failed = () => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        child.kill()
        reject(new Error('Z-Library bridge unavailable'))
      }
    }
    for (const stream of [child, child.stdin, child.stdout, child.stderr]) stream.on('error', failed)
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const out = Buffer.concat(stdout).toString('utf8').trim()
      try {
        const parsed = out ? JSON.parse(out) : null
        if (code === 0 && parsed?.ok) {
          resolve(parsed)
          return
        }
        reject(new Error('Z-Library bridge request failed'))
      } catch {
        reject(new Error('Z-Library bridge request failed'))
      }
    })

    child.stdin.end(input)
  })

const postActions = {
  '/api/zlibrary/login': 'login',
  '/api/zlibrary/search': 'search',
  '/api/zlibrary/popular': 'most_popular',
  '/api/zlibrary/book': 'book_info',
  '/api/zlibrary/downloads-left': 'downloads_left',
  '/api/zlibrary/profile': 'profile',
  '/api/zlibrary/recently': 'recently',
  '/api/zlibrary/recommended': 'recommended',
  '/api/zlibrary/similar': 'similar',
  '/api/zlibrary/saved': 'saved',
  '/api/zlibrary/downloaded': 'downloaded',
  '/api/zlibrary/save': 'save_book',
  '/api/zlibrary/unsave': 'unsave_book',
  '/api/zlibrary/delete': 'delete_book',
  '/api/zlibrary/send-to': 'send_to',
  '/api/zlibrary/languages': 'languages',
  '/api/zlibrary/extensions': 'extensions',
  '/api/zlibrary/domains': 'domains',
  '/api/zlibrary/info': 'info',
  '/api/zlibrary/plans': 'plans',
  '/api/zlibrary/donations': 'donations',
  '/api/zlibrary/cf-account/save': 'cf_account_save',
  '/api/zlibrary/cf-account/delete': 'cf_account_delete',
}

const DEFAULT_CF_URL = 'https://deepseek-chat.cipherchat1.dpdns.org'

const checkZlibCliVersion = (signal) =>
  new Promise((resolve) => {
    const child = spawn('zlib', ['version'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], signal })
    const out = []
    const timer = setTimeout(() => {
      child.kill()
      resolve(null)
    }, 3000)
    child.stdout.on('data', (d) => out.push(d))
    child.stdout.on('error', () => { child.kill(); resolve(null) })
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const text = Buffer.concat(out).toString('utf8').trim()
      if (code === 0 && text) {
        resolve(text.replace(/^zlib version\s+/i, '').trim())
      } else {
        resolve(null)
      }
    })
  })

const normalizeTarget = (value) => value.trim().replace(/\/+$/, '')

export async function serveZlibrary(req, res, url) {
  const controller = new AbortController()
  res.once('close', () => controller.abort())
  const signal = controller.signal
  const cfTarget = normalizeTarget(process.env.ZLIBRARY_CF_URL || DEFAULT_CF_URL)
  const requested = req.headers['x-zlib-cf-url']
  if (requested && normalizeTarget(requested) !== cfTarget) {
    return sendJson(res, 400, { ok: false, error: 'Unsupported relay URL' })
  }
  const cookie = req.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => /^__Host-app-session=\d+\.[a-f0-9]{64}$/.test(part))
  const relayFetch = (pathname, timeout, init) => fetch(cfTarget + pathname, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
  })

  if (url.pathname === '/api/zlibrary/auth/status') {
    if (req.method !== 'GET') {
      res.writeHead(405, { allow: 'GET' }).end()
      return
    }
    if (cfTarget) {
      try {
        const headers = {}
        if (req.headers['x-app-key']) headers['x-app-key'] = String(req.headers['x-app-key'])
        if (req.headers.authorization) headers.authorization = String(req.headers.authorization)
        if (cookie) headers.cookie = cookie
        const upstream = await relayFetch(url.pathname, 8000, { headers })
        const text = await upstream.text()
        res
          .writeHead(upstream.status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          .end(text)
        return
      } catch (error) {
        return sendUpstreamError(res, error)
      }
    }
    sendJson(res, 503, { ok: false, error: 'Authentication service unavailable' })
    return
  }

  if (url.pathname === '/api/zlibrary/auth/login' || url.pathname === '/api/zlibrary/auth/logout') {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end()
      return
    }
    let authBody = {}
    try {
      authBody = await readJsonBody(req)
    } catch (error) {
      sendJson(res, error.status ?? 400, { ok: false, error: error.message })
      return
    }
    if (cfTarget) {
      try {
        const upstream = await relayFetch(url.pathname, 10000, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(authBody),
        })
        const text = await upstream.text()
        const session = upstream.headers.get('set-cookie')?.split(';')[0]
        if (session && /^__Host-app-session=(?:\d+\.[a-f0-9]{64})?$/.test(session)) {
          res.setHeader('set-cookie', session + '; Path=/; HttpOnly; Secure; SameSite=Lax' +
            (session.endsWith('=') ? '; Max-Age=0' : ''))
        }
        res.writeHead(upstream.status, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        }).end(text)
        return
      } catch (error) {
        sendUpstreamError(res, error)
        return
      }
    }
    sendJson(res, 503, { ok: false, error: 'Authentication service unavailable' })
    return
  }

  if (url.pathname === '/api/zlibrary/status') {
    if (req.method !== 'GET') {
      res.writeHead(405, { allow: 'GET' }).end()
      return
    }
    const cliVersion = await checkZlibCliVersion(signal)
    try {
      const upstream = await relayFetch(url.pathname, 8000)
      if (upstream.ok) {
        const cfData = await upstream.json()
        sendJson(res, 200, {
          ...cfData,
          cliVersion: cliVersion || undefined,
          version: cliVersion ? `${cliVersion} (CF)` : cfData.version,
        })
        return
      }
      void upstream.body?.cancel().catch(() => {})
    } catch {
      // fall through to local bridge
    }
    if (cliVersion) {
      sendJson(res, 200, { ok: true, version: cliVersion, runtime: 'zlib-cli' })
      return
    }
    try {
      const data = await runBridge('status', {}, 10000, signal)
      sendJson(res, 200, data)
    } catch (error) {
      sendJson(res, 503, { ok: false, error: error.message })
    }
    return
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' }).end()
    return
  }

  let body
  try {
    body = await readJsonBody(req)
  } catch (error) {
    sendJson(res, error.status ?? 400, { ok: false, error: error.message })
    return
  }

  const targets = [body.credentials?.cf_url, body.cf_url]
  if (targets.some((value) => value && normalizeTarget(value) !== cfTarget)) {
    return sendJson(res, 400, { ok: false, error: 'Unsupported relay URL' })
  }
  const useCloud = targets.some(Boolean) || Boolean(process.env.ZLIBRARY_CF_URL) || Boolean(cookie)
  const reqHeaders = { 'content-type': 'application/json' }
  if (cookie) reqHeaders.cookie = cookie
  if (req.headers['x-app-key']) reqHeaders['x-app-key'] = req.headers['x-app-key']
  if (req.headers.authorization) reqHeaders.authorization = req.headers.authorization
  if (url.pathname === '/api/zlibrary/download') {
    if (useCloud) {
      try {
        const upstream = await relayFetch(url.pathname, 90000, {
          method: 'POST',
          headers: reqHeaders,
          body: JSON.stringify(body),
        })
        const contentType = upstream.ok ? 'application/octet-stream' : 'application/json'
        const headers = { 'content-type': contentType, 'cache-control': 'no-store' }
        const disp = upstream.headers.get('content-disposition')
        const fname = upstream.headers.get('x-zlibrary-filename')
        if (disp) headers['content-disposition'] = disp
        if (fname) headers['x-zlibrary-filename'] = fname
        res.writeHead(upstream.status, headers)
        if (upstream.body) await pipeline(upstream.body, res)
        else res.end()
      } catch (error) {
        sendUpstreamError(res, error)
      }
      return
    }
    try {
      const data = await runBridge('download', { ...body, return_base64: true }, 90000, signal)
      const buf = Buffer.from(data.content_base64, 'base64')
      const encoded = encodeURIComponent(data.filename)
      res
        .writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': String(buf.length),
          'content-disposition': `attachment; filename*=UTF-8''${encoded}`,
          'x-zlibrary-filename': encoded,
          'cache-control': 'no-store',
        })
        .end(buf)
    } catch (error) {
      sendUpstreamError(res, error)
    }
    return
  }

  const action = postActions[url.pathname]
  if (!action) {
    sendJson(res, 404, { ok: false, error: 'Not found' })
    return
  }

  if (useCloud) {
    try {
      const upstream = await relayFetch(url.pathname, 30000, {
        method: 'POST',
        headers: reqHeaders,
        body: JSON.stringify(body),
      })
      const text = await upstream.text()
      res
        .writeHead(upstream.status, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        .end(text)
    } catch (error) {
      sendUpstreamError(res, error)
    }
    return
  }

  try {
    const data = await runBridge(action, body, 30000, signal)
    sendJson(res, 200, data)
  } catch (error) {
    sendUpstreamError(res, error)
  }
}
