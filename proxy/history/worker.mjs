import { historyBucket } from './object-store.mjs'
export { PrivateHistoryObject } from './object-store.mjs'
import { owner } from './auth.mjs'
import { reportPath } from './report-page.mjs'
import { handleReports } from './reports.mjs'

const route = /^\/deepseek-history\/v1\/(chats|tasks)$/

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
    const url = new URL(request.url)
    if (url.pathname === reportPath || url.pathname.startsWith(reportPath + '/')) {
      if (!env.HISTORY_SIGNING_KEY || env.HISTORY_SIGNING_KEY.length < 32) return reply(503)
      return handleReports(request, { HISTORY_SIGNING_KEY: env.HISTORY_SIGNING_KEY, HISTORY: historyBucket(env) }, url)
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
    if (!env.HISTORY_SIGNING_KEY || env.HISTORY_SIGNING_KEY.length < 32) {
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
    if (!request.body || request.headers.get('Content-Type') !== 'application/zip') {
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
  },
}
