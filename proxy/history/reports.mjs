import {
  cookieName,
  loginLifetime,
  owner,
  personalId,
  readerSession,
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

// Enforce the byte limit even when a streaming request has no Content-Length.
async function readBody(request, limit) {
  if (Number(request.headers.get('Content-Length')) > limit) {
    return null
  }
  const reader = request.body?.getReader()
  if (!reader) {
    return ''
  }
  const decoder = new TextDecoder()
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
        await reader.cancel()
        return null
      }
      text += decoder.decode(value, { stream: true })
    }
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
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') {
    return respond(415)
  }
  const body = await readBody(request, 4 * 1024 * 1024)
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
  if (target !== 'account' && target !== 'logout' && !/^[a-f0-9]{64}$/.test(target)) {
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
      request.headers.get('Content-Type')?.split(';')[0] !== 'application/x-www-form-urlencoded'
    ) {
      return html(null, 415)
    }
    const body = await readBody(request, 1024)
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
    await snapshot?.body.cancel()
    return html(unavailablePage(), 404)
  }
  return html(snapshot.body)
}
