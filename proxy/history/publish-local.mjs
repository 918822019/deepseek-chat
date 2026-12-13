import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import {
  generateSlug,
  handlePublishApi,
  handlePublishView,
  PUBLISH_MAX_PER_OWNER,
  validateCreatePayload,
  validateUpdatePayload,
} from './publish.mjs'
import { publishKinds } from './publish-page.mjs'

const defaultStoreFile = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../.cache/local-publications.json'
)
const SLUG_RE = /^[a-z0-9]{12,32}$/
const RATE_WINDOW_MS = 5 * 60 * 1000
const RATE_MAX_FAILS_IP = 10
const RATE_MAX_FAILS_SLUG = 50
const MAX_ATTEMPT_BUCKETS = 2000

function localHmac(secret, msg) {
  return createHmac('sha256', secret).update(msg).digest('hex')
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  return timingSafeEqual(Buffer.from(a), Buffer.from(b))
}

function toMeta(rec) {
  return {
    slug: rec.slug,
    kind: rec.kind,
    title: rec.title,
    summary: rec.summary,
    visibility: rec.visibility,
    expiresAt: rec.expiresAt ?? null,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    views: rec.views ?? 0,
    size: rec.size ?? 0,
    sourceRef: rec.sourceRef || '',
  }
}

function sanitizeLoadedRecord(slug, rec) {
  if (!SLUG_RE.test(slug) || !rec || typeof rec !== 'object' || Array.isArray(rec)) return null
  if (
    typeof rec.ownerId !== 'string' ||
    !rec.ownerId ||
    typeof rec.kind !== 'string' ||
    !publishKinds.includes(rec.kind) ||
    typeof rec.title !== 'string' ||
    !rec.title ||
    typeof rec.content !== 'string'
  ) {
    return null
  }
  const visibility = rec.visibility === 'passcode' ? 'passcode' : 'public'
  return {
    slug,
    ownerId: rec.ownerId,
    kind: rec.kind,
    title: rec.title.slice(0, 160),
    summary: typeof rec.summary === 'string' ? rec.summary.slice(0, 300) : '',
    content: rec.content,
    visibility,
    passcodeSalt: typeof rec.passcodeSalt === 'string' ? rec.passcodeSalt : '',
    passcodeHash: typeof rec.passcodeHash === 'string' ? rec.passcodeHash : '',
    passcodeVer: Number.isInteger(rec.passcodeVer) && rec.passcodeVer >= 0 ? rec.passcodeVer : 0,
    expiresAt: typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt) ? rec.expiresAt : null,
    createdAt: Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now(),
    updatedAt: Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now(),
    views: Number.isFinite(rec.views) && rec.views >= 0 ? Math.floor(rec.views) : 0,
    size: Number.isFinite(rec.size) && rec.size >= 0 ? Math.floor(rec.size) : Buffer.byteLength(rec.content, 'utf8'),
    sourceRef: typeof rec.sourceRef === 'string' ? rec.sourceRef.slice(0, 120) : '',
  }
}

export function createLocalPublishStore(filePath = defaultStoreFile, secret) {
  let state = { secret: '', items: {} }
  const attempts = new Map()

  const pruneAttempts = (now) => {
    const cutoff = now - RATE_WINDOW_MS
    for (const [bucket, list] of attempts.entries()) {
      const recent = list.filter((ts) => ts > cutoff)
      if (recent.length) attempts.set(bucket, recent)
      else attempts.delete(bucket)
    }
    if (attempts.size > MAX_ATTEMPT_BUCKETS) {
      let toDrop = attempts.size - MAX_ATTEMPT_BUCKETS
      for (const key of attempts.keys()) {
        attempts.delete(key)
        if (--toDrop <= 0) break
      }
    }
  }

  const save = () => {
    let tmp = ''
    try {
      mkdirSync(path.dirname(filePath), { recursive: true })
      tmp = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
      writeFileSync(tmp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
      try {
        renameSync(tmp, filePath)
        tmp = ''
      } catch {
        // On Windows, a transient AV/reader lock can reject atomic rename; fall back cleanly.
        writeFileSync(filePath, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
      }
    } catch {
      // Keep running in memory if disk is read-only or unavailable.
    } finally {
      if (tmp) {
        try {
          rmSync(tmp, { force: true })
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  const load = () => {
    try {
      if (existsSync(filePath)) {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
        if (parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object') {
          const cleanItems = {}
          for (const [slug, rec] of Object.entries(parsed.items)) {
            const valid = sanitizeLoadedRecord(slug, rec)
            if (valid) cleanItems[slug] = valid
          }
          state = {
            secret: typeof parsed.secret === 'string' && parsed.secret.length >= 32 ? parsed.secret : '',
            items: cleanItems,
          }
        }
      }
    } catch {
      state = { secret: '', items: {} }
    }
    if (!state.secret) {
      state.secret = secret && secret.length >= 32 ? secret : randomBytes(32).toString('hex')
      save()
    }
  }

  load()
  const activeSecret = secret && secret.length >= 32 ? secret : state.secret

  const stub = {
    async fetch(url, init) {
      const pathname = new URL(url).pathname
      let body
      try {
        body = JSON.parse(init?.body ?? '{}')
      } catch {
        return Response.json({ ok: false, error: '请求格式无效。' }, { status: 400 })
      }
      const now = Date.now()

      if (pathname === '/__publish/create') {
        const ownerId = body.ownerId || 'local'
        const parsed = validateCreatePayload(body.payload, now)
        if (parsed.error) return Response.json({ ok: false, error: parsed.error }, { status: 400 })
        const owned = Object.values(state.items).filter((item) => item.ownerId === ownerId)
        if (owned.length >= PUBLISH_MAX_PER_OWNER) {
          return Response.json(
            { ok: false, error: `最多保留 ${PUBLISH_MAX_PER_OWNER} 条远程发布记录，请先撤回旧记录。` },
            { status: 400 }
          )
        }
        let slug = generateSlug(16)
        while (Object.hasOwn(state.items, slug)) slug = generateSlug(16)
        const v = parsed.value
        let salt = ''
        let passHash = ''
        let passVer = 0
        if (v.visibility === 'passcode' && v.passcode) {
          salt = randomBytes(16).toString('hex')
          passHash = localHmac(activeSecret, `pub-pass:v1:${slug}:${salt}:${v.passcode}`)
          passVer = 1
        }
        const rec = {
          slug,
          ownerId,
          kind: v.kind,
          title: v.title,
          summary: v.summary,
          content: v.content,
          visibility: v.visibility,
          passcodeSalt: salt,
          passcodeHash: passHash,
          passcodeVer: passVer,
          expiresAt: v.expiresAt,
          createdAt: now,
          updatedAt: now,
          views: 0,
          size: v.contentBytes.byteLength,
          sourceRef: v.sourceRef,
        }
        state.items[slug] = rec
        save()
        return Response.json({ ok: true, item: toMeta(rec) }, { status: 201 })
      }

      if (pathname === '/__publish/list') {
        const ownerId = body.ownerId || 'local'
        const kind = typeof body.kind === 'string' && publishKinds.includes(body.kind) ? body.kind : ''
        const items = Object.values(state.items)
          .filter((item) => item.ownerId === ownerId && (!kind || item.kind === kind))
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, PUBLISH_MAX_PER_OWNER)
          .map(toMeta)
        return Response.json({ ok: true, items })
      }

      if (pathname === '/__publish/get-owner') {
        const { ownerId, slug } = body
        if (!SLUG_RE.test(slug ?? '')) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
        const rec = state.items[slug]
        if (!rec || rec.ownerId !== ownerId) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
        return Response.json({ ok: true, item: { ...toMeta(rec), content: rec.content } })
      }

      if (pathname === '/__publish/update') {
        const { ownerId, slug, payload } = body
        if (!SLUG_RE.test(slug ?? '')) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
        const rec = state.items[slug]
        if (!rec || rec.ownerId !== ownerId) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
        const parsed = validateUpdatePayload(
          payload,
          {
            kind: rec.kind,
            title: rec.title,
            summary: rec.summary,
            visibility: rec.visibility,
            passcode_hash: rec.passcodeHash,
            expires_at: rec.expiresAt,
            source_ref: rec.sourceRef,
          },
          now
        )
        if (parsed.error) return Response.json({ ok: false, error: parsed.error }, { status: 400 })
        const v = parsed.value
        rec.kind = v.kind
        rec.title = v.title
        rec.summary = v.summary
        if (v.content !== null && v.contentBytes) {
          rec.content = v.content
          rec.size = v.contentBytes.byteLength
        }
        if (v.visibility === 'public') {
          if (rec.visibility !== 'public') rec.passcodeVer += 1
          rec.passcodeSalt = ''
          rec.passcodeHash = ''
        } else if (v.newPasscode) {
          rec.passcodeSalt = randomBytes(16).toString('hex')
          rec.passcodeHash = localHmac(activeSecret, `pub-pass:v1:${slug}:${rec.passcodeSalt}:${v.newPasscode}`)
          rec.passcodeVer += 1
        }
        if (v.visibility === 'public' || v.newPasscode) {
          for (const key of attempts.keys()) {
            if (key.startsWith(`${slug}:`)) attempts.delete(key)
          }
        }
        rec.visibility = v.visibility
        rec.expiresAt = v.expiresAt
        rec.sourceRef = v.sourceRef
        rec.updatedAt = now
        save()
        return Response.json({ ok: true, item: toMeta(rec) })
      }

      if (pathname === '/__publish/delete') {
        const { ownerId, slug } = body
        if (!SLUG_RE.test(slug ?? '')) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
        const rec = state.items[slug]
        if (!rec || rec.ownerId !== ownerId) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
        delete state.items[slug]
        for (const key of attempts.keys()) {
          if (key.startsWith(`${slug}:`)) attempts.delete(key)
        }
        save()
        return Response.json({ ok: true, deleted: true })
      }

      if (pathname === '/__publish/view') {
        const { slug, unlockedVer, headOnly } = body
        if (!SLUG_RE.test(slug ?? '')) return Response.json({ status: 'missing' })
        const rec = state.items[slug]
        if (!rec) return Response.json({ status: 'missing' })
        if (rec.expiresAt && rec.expiresAt <= now) return Response.json({ status: 'expired' })
        if (rec.visibility === 'passcode' && (typeof unlockedVer !== 'number' || unlockedVer !== rec.passcodeVer)) {
          return Response.json({ status: 'locked' })
        }
        if (headOnly) return Response.json({ status: 'ok', item: toMeta(rec) })
        rec.views = (rec.views ?? 0) + 1
        save()
        return Response.json({ status: 'ok', item: { ...toMeta(rec), content: rec.content } })
      }

      if (pathname === '/__publish/verify-passcode') {
        const { slug, passcode, ip } = body
        if (!SLUG_RE.test(slug ?? '')) return Response.json({ ok: false, status: 'missing' })
        const rec = state.items[slug]
        if (!rec) return Response.json({ ok: false, status: 'missing' })
        if (rec.expiresAt && rec.expiresAt <= now) return Response.json({ ok: false, status: 'expired' })
        if (rec.visibility !== 'passcode') return Response.json({ ok: true, passcodeVer: rec.passcodeVer })
        pruneAttempts(now)
        const ipBucket = `${slug}:ip:${String(ip || 'local').slice(0, 64)}`
        const slugBucket = `${slug}:all`
        const ipList = attempts.get(ipBucket) ?? []
        const slugList = attempts.get(slugBucket) ?? []
        if (ipList.length >= RATE_MAX_FAILS_IP || slugList.length >= RATE_MAX_FAILS_SLUG) {
          return Response.json({ ok: false, rateLimited: true })
        }
        const cleaned = typeof passcode === 'string' ? passcode.trim() : ''
        const expected = localHmac(activeSecret, `pub-pass:v1:${slug}:${rec.passcodeSalt}:${cleaned}`)
        if (!cleaned || !safeEqualHex(expected, rec.passcodeHash)) {
          ipList.push(now)
          slugList.push(now)
          attempts.set(ipBucket, ipList)
          attempts.set(slugBucket, slugList)
          return Response.json({
            ok: false,
            rateLimited: ipList.length >= RATE_MAX_FAILS_IP || slugList.length >= RATE_MAX_FAILS_SLUG,
          })
        }
        attempts.delete(ipBucket)
        return Response.json({ ok: true, passcodeVer: rec.passcodeVer })
      }

      return Response.json({ ok: false, error: '接口不存在。' }, { status: 404 })
    },
  }

  return { stub, secret: activeSecret }
}

let sharedLocalStore = null
function getSharedLocalStore() {
  if (!sharedLocalStore) {
    sharedLocalStore = createLocalPublishStore()
  }
  return sharedLocalStore
}

export async function serveLocalPublish(req, res, url, storeOverride) {
  const host = req.headers.host || 'localhost:8080'
  const protocol = req.headers['x-forwarded-proto']?.toString().split(',')[0].trim() === 'https' ? 'https' : 'http'
  let fullUrl
  try {
    fullUrl = new URL(url.pathname + url.search, `${protocol}://${host}`)
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ ok: false, error: '请求地址无效。' }))
    return
  }
  const isApi = url.pathname === '/api/publish' || url.pathname.startsWith('/api/publish/')
  if (isApi) {
    const origin = req.headers.origin
    const localOrigin = origin === `http://${host}` || origin === `https://${host}`
    if ((origin && !localOrigin) || req.headers['sec-fetch-site'] === 'cross-site') {
      res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ ok: false, error: '请求来源无效。' }))
      return
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Cache-Control': 'no-store',
      })
      res.end()
      return
    }
  }

  const controller = new AbortController()
  res.once('close', () => {
    if (!res.writableEnded) controller.abort()
  })

  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers.set(key, value)
    else if (Array.isArray(value)) headers.set(key, value.join(', '))
  }
  const hasBody = !['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? 'GET')
  const webReq = new Request(fullUrl, {
    method: req.method,
    headers,
    body: hasBody ? Readable.toWeb(req) : undefined,
    duplex: hasBody ? 'half' : undefined,
    signal: controller.signal,
  })
  const { stub, secret } = storeOverride ?? getSharedLocalStore()
  const webRes = isApi
    ? await handlePublishApi(webReq, {
        storeStub: stub,
        ownerId: 'local',
        publicBaseUrl: `${fullUrl.origin}/p`,
        apiPathPrefix: '/api/publish',
      })
    : await handlePublishView(webReq, {
        storeStub: stub,
        secret,
        publicPathPrefix: '/p',
      })

  if (res.destroyed || res.writableEnded) {
    await webRes.body?.cancel().catch(() => {})
    return
  }

  const outHeaders = {}
  const setCookies = typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : []
  for (const [k, v] of webRes.headers.entries()) {
    if (k.toLowerCase() !== 'set-cookie') outHeaders[k] = v
  }
  if (setCookies.length) outHeaders['set-cookie'] = setCookies
  res.writeHead(webRes.status, outHeaders)
  if (webRes.body) {
    try {
      await pipeline(Readable.fromWeb(webRes.body), res)
    } catch {
      // Client disconnected mid-response; ignore broken pipe cleanly.
    }
  } else {
    res.end()
  }
}
