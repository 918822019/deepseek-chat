import {
  cookieName,
  loginLifetime,
  owner,
  personalId,
  readerSession,
  reportAppOwner,
  reportAppSession,
  signedInReader,
  signHex,
} from './auth.mjs'
import {
  accountPage,
  loginPage,
  renderReport,
  reportPath,
  unavailablePage,
  validReport,
} from './report-page.mjs'

const apiHeaders = {
  'Cache-Control': 'private, no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'X-Content-Type-Options': 'nosniff',
}
const viewerHeaders = {
  'Cache-Control': 'private, no-store',
  // A same-origin form POST needs its Origin for the login and logout checks.
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
}
const html = (body, status = 200) => new Response(body, { status, headers: viewerHeaders })
const api = (status) => new Response(null, { status, headers: apiHeaders })
const recipientId = /^[a-f0-9]{32}$/
const snapshotId = /^[a-f0-9]{64}$/
const sharedPrefix = 'reports/shared/v1/'

// Enforce the byte limit even when a streaming request has no Content-Length.
async function readBody(request, limit) {
  if (Number(request.headers.get('Content-Length')) > limit) {
    return null
  }
  const reader = request.body?.getReader()
  if (!reader) {
    return ''
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        return text + decoder.decode()
      }
      size += value.byteLength
      if (size > limit) {
        void reader.cancel().catch(() => {})
        return null
      }
      text += decoder.decode(value, { stream: true })
    }
  } catch {
    void reader.cancel().catch(() => {})
    return undefined
  } finally {
    reader.releaseLock()
  }
}

async function publish(request, env) {
  const respond = (status) => new Response(null, { status, headers: apiHeaders })
  if (request.method === 'OPTIONS') {
    return respond(204)
  }
  if (request.method !== 'POST') {
    return respond(405)
  }
  const sender = await owner(request, env.HISTORY_SIGNING_KEY)
  if (!sender) {
    return respond(401)
  }
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return respond(415)
  }
  const body = await readBody(request, 4 * 1024 * 1024)
  if (body === undefined) return api(400)
  if (body === null) {
    return respond(413)
  }
  let data
  try {
    data = JSON.parse(body)
  } catch {
    return respond(400)
  }
  if (
    typeof data?.recipient !== 'string' ||
    !/^[a-f0-9]{32}$/.test(data.recipient) ||
    !validReport(data.report)
  ) {
    return respond(400)
  }
  // Identical retries return the same snapshot. Changed content or recipient gets a new link.
  const content = renderReport(data.report, true)
  const id = await signHex(
    env.HISTORY_SIGNING_KEY,
    JSON.stringify(['deepseek-report/snapshot/v1', sender, data.recipient, content])
  )
  await env.HISTORY.put('reports/v1/' + id, content, {
    onlyIf: new Headers({ 'If-None-Match': '*' }),
    customMetadata: { recipient: data.recipient },
    httpMetadata: { contentType: viewerHeaders['Content-Type'] },
  })
  return Response.json({ id }, { status: 201, headers: apiHeaders })
}

async function accountReports(request, env, target) {
  if (request.method === 'OPTIONS') return api(204)
  if (request.method !== 'POST') return api(405)
  const signingKey = env.HISTORY_SIGNING_KEY
  if (target === 'account/session') {
    const id = await owner(request, signingKey)
    if (!id) return api(401)
    const token = await reportAppSession(id, signingKey)
    return Response.json({ id, token, maxAge: loginLifetime }, { headers: apiHeaders })
  }
  const account = await reportAppOwner(request, signingKey) ?? await owner(request, signingKey)
  if (!account) return api(401)
  if (target === 'account/id') return Response.json({ id: account }, { headers: apiHeaders })
  if (!env.REPORT_DIRECTORY) return api(503)

  const limit = target === 'shared' ? 4 * 1024 * 1024 : 1024
  const body = await readBody(request, limit)
  if (body === undefined) return api(400)
  if (body === null) return api(413)
  let data
  try {
    data = body ? JSON.parse(body) : {}
  } catch {
    return api(400)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return api(400)

  const directory = env.REPORT_DIRECTORY.get(env.REPORT_DIRECTORY.idFromName('published-reports'))
  const call = (path, params) => directory.fetch('https://directory.invalid/' + path, {
    method: 'POST', body: JSON.stringify({ account, ...params }),
  })
  const forward = (response) => new Response(response.body, {
    status: response.status,
    headers: { ...apiHeaders, 'Content-Type': 'application/json' },
  })

  if (target === 'grants') {
    const { action, reader } = data
    if (action === 'list') return forward(await call('grants'))
    if (!['add', 'remove'].includes(action) || typeof reader !== 'string' ||
        !recipientId.test(reader) || reader === account) return api(400)
    return forward(await call('grants/' + action, { reader }))
  }
  if (target === 'inbox') {
    const { before } = data
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) return api(400)
    return forward(await call('inbox', { before }))
  }
  if (target === 'shared') {
    if (!validReport(data.report)) return api(400)
    const content = JSON.stringify(data.report)
    const id = await signHex(env.HISTORY_SIGNING_KEY,
      JSON.stringify(['deepseek-report/shared/v1', account, content]))
    // Store the immutable content first. Retrying the same publication also repairs its index entry.
    await env.HISTORY.put(sharedPrefix + id, content, {
      onlyIf: new Headers({ 'If-None-Match': '*' }),
      httpMetadata: { contentType: 'application/json' },
    })
    const published = await call('publish', { id, day: data.report.day })
    return api(published.ok ? 204 : 503)
  }
  const id = target.slice('inbox/'.length)
  if (!snapshotId.test(id)) return api(404)
  const access = await call('read', { id })
  if (access.status !== 204) return api(access.status === 404 ? 404 : 503)
  const snapshot = await env.HISTORY.get(sharedPrefix + id)
  return snapshot
    ? new Response(snapshot.body, { headers: { ...apiHeaders, 'Content-Type': 'application/json' } })
    : api(404)
}

function redirectWithCookie(path, value, lifetime) {
  return new Response(null, {
    status: 303,
    headers: {
      ...viewerHeaders,
      Location: path,
      'Set-Cookie': `${cookieName}=${value}; Path=${reportPath}/; Max-Age=${lifetime}; HttpOnly; Secure; SameSite=Lax`,
    },
  })
}

export async function handleReports(request, env, url) {
  if (url.pathname === reportPath) {
    return publish(request, env)
  }
  const target = url.pathname.slice(reportPath.length + 1)
  if (['account/id', 'account/session', 'grants', 'shared', 'inbox'].includes(target) ||
      target.startsWith('inbox/')) {
    return accountReports(request, env, target)
  }
  if (target !== 'account' && target !== 'logout' && !snapshotId.test(target)) {
    return html(null, 404)
  }
  if (request.method === 'POST') {
    if (request.headers.get('Origin') !== url.origin) {
      return html(null, 403)
    }
    if (target === 'logout') {
      return redirectWithCookie(reportPath + '/account', '', 0)
    }
    if (
      request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded'
    ) {
      return html(null, 415)
    }
    const body = await readBody(request, 1024)
    if (body === undefined) return html(null, 400)
    if (body === null) {
      return html(null, 413)
    }
    const id = await personalId(
      new URLSearchParams(body).get('key')?.trim(),
      env.HISTORY_SIGNING_KEY
    )
    if (!id) {
      return html(loginPage(true), 401)
    }
    return redirectWithCookie(
      url.pathname,
      await readerSession(id, env.HISTORY_SIGNING_KEY),
      loginLifetime
    )
  }
  if (request.method !== 'GET' || target === 'logout') {
    return html(null, 405)
  }
  const id = await signedInReader(request, env.HISTORY_SIGNING_KEY)
  if (!id) {
    return html(loginPage())
  }
  if (target === 'account') {
    return html(accountPage(id))
  }
  const snapshot = await env.HISTORY.get('reports/v1/' + target)
  if (!snapshot || snapshot.customMetadata?.recipient !== id) {
    void snapshot?.body?.cancel().catch(() => {})
    return html(unavailablePage(), 404)
  }
  return html(snapshot.body)
}
