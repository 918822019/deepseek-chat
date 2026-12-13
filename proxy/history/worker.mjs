import { historyBucket } from './object-store.mjs'
export { PrivateHistoryObject } from './object-store.mjs'
export { ReportDirectory } from './report-directory.mjs'
import { owner, reportAppOwner } from './auth.mjs'
import { handlePublishApi, handlePublishView } from './publish.mjs'
import { reportPath } from './report-page.mjs'
import { handleReports } from './reports.mjs'

const route = /^\/deepseek-history\/v1\/(chats|tasks)$/
const publishApiPath = '/deepseek-history/v1/publications'
const publishViewPath = '/deepseek-history/v1/p'

function reply(status, body = null, metadata) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'ETag, Last-Modified, Content-Length',
    'X-Content-Type-Options': 'nosniff',
  })
  if (metadata) {
    headers.set('ETag', metadata.httpEtag)
    headers.set('Last-Modified', metadata.uploaded.toUTCString())
    headers.set('Content-Type', 'application/zip')
    if (status === 200) {
      headers.set('Content-Length', String(metadata.size))
    }
  }
  return new Response(body, { status, headers })
}

// eslint-disable-next-line import/no-default-export
export default {
  async fetch(request, env) {
    try {
      return await handle(request, env)
    } catch {
      return reply(503)
    }
  },
}

async function handle(request, env) {
  const url = new URL(request.url)
  const configured = typeof env.HISTORY_SIGNING_KEY === 'string' && env.HISTORY_SIGNING_KEY.length >= 32
  if (url.pathname === reportPath || url.pathname.startsWith(reportPath + '/')) {
    if (!configured) return reply(503)
    return handleReports(request, {
      HISTORY_SIGNING_KEY: env.HISTORY_SIGNING_KEY,
      HISTORY: historyBucket(env),
      REPORT_DIRECTORY: env.REPORT_DIRECTORY,
    }, url)
  }
  if (url.pathname.startsWith(publishViewPath + '/')) {
    if (!configured || !env.REPORT_DIRECTORY) return reply(503)
    const storeStub = env.REPORT_DIRECTORY.get(env.REPORT_DIRECTORY.idFromName('remote-publications'))
    return handlePublishView(request, {
      storeStub,
      secret: env.HISTORY_SIGNING_KEY,
      publicPathPrefix: publishViewPath,
    })
  }
  if (url.pathname === publishApiPath || url.pathname.startsWith(publishApiPath + '/')) {
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    }
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: { 'Cache-Control': 'private, no-store', ...corsHeaders },
      })
    }
    if (!configured || !env.REPORT_DIRECTORY) {
      return Response.json(
        { ok: false, error: '远程发布服务暂不可用。' },
        { status: 503, headers: { 'Cache-Control': 'private, no-store', ...corsHeaders } }
      )
    }
    const account =
      (await reportAppOwner(request, env.HISTORY_SIGNING_KEY)) ??
      (await owner(request, env.HISTORY_SIGNING_KEY))
    if (!account) {
      return Response.json(
        { ok: false, error: '密钥无效或会话已过期。' },
        { status: 401, headers: { 'Cache-Control': 'private, no-store', ...corsHeaders } }
      )
    }
    const storeStub = env.REPORT_DIRECTORY.get(env.REPORT_DIRECTORY.idFromName('remote-publications'))
    return handlePublishApi(request, {
      storeStub,
      ownerId: account,
      publicBaseUrl: url.origin + publishViewPath,
      apiPathPrefix: publishApiPath,
      corsHeaders,
    })
  }
  const match = route.exec(url.pathname)
  if (!match) {
    return reply(404)
  }
  if (request.method === 'OPTIONS') {
    const result = reply(204)
    result.headers.set('Access-Control-Allow-Methods', 'GET, HEAD, PUT, OPTIONS')
    result.headers.set(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, If-Match, If-None-Match'
    )
    return result
  }
  if (!configured) {
    return reply(503)
  }
  const id = await owner(request, env.HISTORY_SIGNING_KEY)
  if (!id) {
    return reply(401)
  }
  const bucket = historyBucket(env)
  const key = `v1/${id}/${match[1]}.zip`
  if (request.method === 'HEAD' || request.method === 'GET') {
    const object =
      request.method === 'HEAD' ? await bucket.head(key) : await bucket.get(key)
    if (!object) {
      return reply(404)
    }
    return reply(200, request.method === 'GET' ? object.body : null, object)
  }
  if (request.method !== 'PUT') {
    const result = reply(405)
    result.headers.set('Allow', 'GET, HEAD, PUT, OPTIONS')
    return result
  }
  const type = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (!request.body || type !== 'application/zip') {
    return reply(415)
  }
  // Require a create-only write or the exact revision seen by the caller.
  const revision = request.headers.get('If-Match')
  const create = request.headers.get('If-None-Match')
  const conditions = new Headers()
  if (create === '*' && revision === null) {
    conditions.set('If-None-Match', '*')
  } else if (create === null && /^"[a-f0-9-]+"$/.test(revision ?? '')) {
    conditions.set('If-Match', revision)
  } else {
    return reply(428)
  }
  const saved = await bucket.put(key, request.body, {
    onlyIf: conditions,
    httpMetadata: { contentType: 'application/zip' },
  })
  return saved ? reply(204, null, saved) : reply(412)
}
