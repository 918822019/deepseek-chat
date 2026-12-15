import relay from './nvidia-worker.mjs'
import { handleZlibraryWorker } from './zlibrary-worker.mjs'
import {
  accountAuthEnabled,
  handleAccountAuth,
  isAccountAuthPath,
  resolveAccountSession,
} from './app-auth.mjs'
import { handleAdminApi, isAdminPath, recordAnalyticsEvent } from './admin.mjs'
import { handleClientLogsApi, isClientLogsPath, recordServerLog } from './client-logs.mjs'
import { handleDailyReportsApi, isDailyReportsPath } from './daily-reports.mjs'
import { handlePublishApi, handlePublishView } from './history/publish.mjs'
import { handleUpdateWorker, isUpdateWorkerPath } from './update-worker.mjs'

export { AppAuthStore } from './app-auth.mjs'

const prefix = '/proxy/nvidia'
const publishApiPrefix = '/api/publish'
const publishViewPrefix = '/p'

function constantEqualKey(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (isUpdateWorkerPath(url.pathname)) return handleUpdateWorker(request, env)
    if (isAccountAuthPath(url.pathname)) return handleAccountAuth(request, env, ctx)
    if (isAdminPath(url.pathname)) return handleAdminApi(request, env)
    if (isClientLogsPath(url.pathname)) {
      const accountId = accountAuthEnabled(env) ? await resolveAccountSession(request, env) : null
      return handleClientLogsApi(request, env, { accountId: accountId ?? '' })
    }
    if (isDailyReportsPath(url.pathname)) return handleDailyReportsApi(request, env, ctx)
    if (url.pathname.startsWith(publishViewPrefix + '/')) {
      if (!env.APP_AUTH_STORE) {
        return new Response('Publish service unavailable.', {
          status: 503,
          headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
        })
      }
      try {
        const storeStub = env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('publications'))
        return await handlePublishView(request, {
          storeStub,
          secret: env.APP_AUTH_SECRET || '',
          publicPathPrefix: publishViewPrefix,
          onView: () => recordAnalyticsEvent(env, ctx, { metric: 'publish_view' }),
        })
      } catch {
        return new Response('Publish service unavailable.', {
          status: 503,
          headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
        })
      }
    }
    if (url.pathname === publishApiPrefix || url.pathname.startsWith(publishApiPrefix + '/')) {
      const origin = request.headers.get('Origin')
      const desktop = origin === 'https://desktop.chat-demo.localhost'
      if (!desktop && ((origin && origin !== url.origin) ||
          request.headers.get('Sec-Fetch-Site') === 'cross-site')) {
        return Response.json({ ok: false, error: '请求来源无效。' }, {
          status: 403, headers: { 'Cache-Control': 'no-store', Vary: 'Origin' },
        })
      }
      const corsOrigin = origin || url.origin
      const corsHeaders = {
        'Access-Control-Allow-Origin': corsOrigin,
        Vary: 'Origin',
      }
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            ...corsHeaders,
            'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, X-App-Key, Authorization',
            'Access-Control-Max-Age': '600',
          },
        })
      }
      if (!env.APP_AUTH_STORE) {
        return Response.json(
          { ok: false, error: '远程发布服务暂不可用。' },
          { status: 503, headers: { 'Cache-Control': 'no-store', ...corsHeaders } }
        )
      }
      const accountAuth = accountAuthEnabled(env)
      let ownerId = null
      if (accountAuth) {
        ownerId = await resolveAccountSession(request, env)
      } else if (env.APP_ACCESS_KEY) {
        const provided = request.headers.get('X-App-Key') ?? ''
        if (constantEqualKey(provided, env.APP_ACCESS_KEY)) {
          ownerId = 'app-key-owner'
        }
      } else {
        ownerId = 'local'
      }
      if (!ownerId) {
        return Response.json(
          { ok: false, error: '请先登录。' },
          { status: 401, headers: { 'Cache-Control': 'no-store', ...corsHeaders } }
        )
      }
      try {
        const storeStub = env.APP_AUTH_STORE.get(env.APP_AUTH_STORE.idFromName('publications'))
        const res = await handlePublishApi(request, {
          storeStub,
          ownerId,
          publicBaseUrl: url.origin + publishViewPrefix,
          apiPathPrefix: publishApiPrefix,
          corsHeaders,
        })
        if (request.method === 'POST' && res.status === 201) {
          recordAnalyticsEvent(env, ctx, { metric: 'publish_create', accountId: ownerId })
        }
        return res
      } catch {
        return Response.json(
          { ok: false, error: '远程发布服务暂不可用。' },
          { status: 503, headers: { 'Cache-Control': 'no-store', ...corsHeaders } }
        )
      }
    }
    if (!url.pathname.startsWith(prefix + '/') && !url.pathname.startsWith('/api/zlibrary/')) {
      return env.ASSETS.fetch(request)
    }
    const accountAuth = accountAuthEnabled(env)
    const origin = request.headers.get('Origin')
    if (url.pathname.startsWith('/api/zlibrary/')) {
      const desktop = origin === 'https://desktop.chat-demo.localhost'
      if (!desktop && ((origin && origin !== url.origin) ||
          request.headers.get('Sec-Fetch-Site') === 'cross-site')) {
        return Response.json({ ok: false, error: '请求来源无效。' }, {
          status: 403, headers: { 'Cache-Control': 'no-store', Vary: 'Origin' },
        })
      }
      const corsOrigin = origin || url.origin
      const withCors = (res) => {
        const headers = new Headers(res.headers)
        headers.set('Access-Control-Allow-Origin', corsOrigin)
        headers.set('Access-Control-Expose-Headers', 'X-Zlibrary-Filename, Content-Disposition')
        headers.append('Vary', 'Origin')
        return new Response(res.body, {
          status: res.status,
          statusText: res.statusText,
          headers,
        })
      }
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': corsOrigin,
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, X-App-Key, Authorization',
            'Access-Control-Max-Age': '600',
            Vary: 'Origin',
          },
        })
      }
      const zlibAccountId = accountAuth ? await resolveAccountSession(request, env) : null
      const hasAccountSession = Boolean(zlibAccountId)
      if (accountAuth && !hasAccountSession) {
        return withCors(
          Response.json(
            { ok: false, error: '请先登录。' },
            { status: 401, headers: { 'Cache-Control': 'no-store' } }
          )
        )
      }
      try {
        const res = await handleZlibraryWorker(request, env, hasAccountSession)
        if (res.status < 500) {
          recordAnalyticsEvent(env, ctx, { metric: 'zlibrary_req', accountId: zlibAccountId ?? '' })
        } else {
          recordServerLog(env, ctx, {
            source: 'worker.zlibrary',
            message: `Z-Library upstream responded ${res.status}`,
            context: { status: res.status, path: url.pathname },
          })
        }
        return withCors(res)
      } catch (error) {
        recordServerLog(env, ctx, {
          source: 'worker.zlibrary',
          message: 'Z-Library handler threw',
          error,
          context: { path: url.pathname },
        })
        return withCors(Response.json({ ok: false, error: '服务暂不可用。' }, {
          status: 503, headers: { 'Cache-Control': 'no-store' },
        }))
      }
    }
    const nvidiaAccountId = accountAuth ? await resolveAccountSession(request, env) : null
    if (accountAuth && !nvidiaAccountId) {
      return Response.json(
        { ok: false, error: { code: 'app_session_required', message: '请先登录。' } },
        { status: 401, headers: { 'Cache-Control': 'no-store' } }
      )
    }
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
    if (request.method === 'POST' && request.headers.get('Authorization')) {
      if (url.pathname === prefix + '/v1/chat/completions') {
        recordAnalyticsEvent(env, ctx, { metric: 'nvidia_chat', accountId: nvidiaAccountId ?? '' })
      } else if (url.pathname === prefix + '/v1/document/parse') {
        recordAnalyticsEvent(env, ctx, { metric: 'nvidia_parse', accountId: nvidiaAccountId ?? '' })
      }
    }
    const headers = new Headers(request.headers)
    headers.set('Origin', url.origin)
    return relay.fetch(new Request(request, { headers }), {
      PAGES_ORIGIN: url.origin,
      PATH_PREFIX: prefix,
    })
  },
}
