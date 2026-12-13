import {
  publishKinds,
  renderPasscodePage,
  renderPublishedPage,
  renderUnavailablePage,
  viewerHeaders,
} from './publish-page.mjs'

export const PUBLISH_MAX_REQUEST_BYTES = 2 * 1024 * 1024
export const PUBLISH_MAX_CONTENT_BYTES = 1800 * 1024
export const PUBLISH_MAX_PER_OWNER = 200
export const MIN_SECRET_LENGTH = 32

const CHUNK_SIZE = 256 * 1024
const SLUG_RE = /^[a-z0-9]{12,32}$/
const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
const UNLOCK_COOKIE_PREFIX = '__Secure-pub-'
const UNLOCK_COOKIE_LOCAL_PREFIX = 'pub-'
const UNLOCK_LIFETIME_SEC = 12 * 60 * 60
const RATE_WINDOW_MS = 5 * 60 * 1000
const RATE_MAX_FAILS_IP = 10
const RATE_MAX_FAILS_SLUG = 50
const DAY_MS = 24 * 60 * 60 * 1000
const TTL_MAP = {
  '1d': 1 * DAY_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
  '90d': 90 * DAY_MS,
}

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: false })

export function hasValidPublishSecret(secret) {
  return typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH
}

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function hmacHex(secret, message) {
  if (!hasValidPublishSecret(secret)) {
    throw new Error('Publish signing secret is not configured.')
  }
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)))
}

function constantEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

export function generateSlug(length = 16) {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < length; i++) {
    out += SLUG_ALPHABET[bytes[i] % SLUG_ALPHABET.length]
  }
  return out
}

function generateSalt() {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return hex(bytes)
}

function deriveSummary(content) {
  const sample = String(content).slice(0, 2000)
  const plain = sample
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`_~\-\[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.slice(0, 180)
}

export function resolveExpiresAt(expiresIn, expiresAt, now = Date.now()) {
  if (expiresIn === null || expiresIn === 'never' || expiresIn === '') return null
  if (typeof expiresIn === 'string' && Object.hasOwn(TTL_MAP, expiresIn)) {
    return now + TTL_MAP[expiresIn]
  }
  if (expiresAt === null) return null
  if (typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt > now && expiresAt <= now + 365 * DAY_MS) {
    return Math.floor(expiresAt)
  }
  return undefined
}

export function validatePasscode(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length < 4 || trimmed.length > 32 || /[\x00-\x1f\x7f]/.test(trimmed)) return null
  return trimmed
}

export function validateCreatePayload(data, now = Date.now()) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: '请求格式无效。' }
  const kind = data.kind
  if (typeof kind !== 'string' || !publishKinds.includes(kind)) return { error: '不支持的内容类型。' }
  const title = typeof data.title === 'string' ? data.title.replace(/[\x00-\x1f\x7f]/g, ' ').trim() : ''
  if (!title || title.length > 160) return { error: '标题不能为空，且不超过 160 个字符。' }
  const content = typeof data.content === 'string' ? data.content : ''
  const contentBytes = encoder.encode(content)
  if (!content.trim() || contentBytes.byteLength > PUBLISH_MAX_CONTENT_BYTES) {
    return { error: '发布内容为空或超出大小限制（最大 1.8 MB）。' }
  }
  const summaryRaw =
    typeof data.summary === 'string' ? data.summary.replace(/[\x00-\x1f\x7f]/g, ' ').trim() : ''
  const summary = (summaryRaw || deriveSummary(content)).slice(0, 300)
  if (data.visibility !== undefined && data.visibility !== 'public' && data.visibility !== 'passcode') {
    return { error: '可见性设置无效。' }
  }
  const visibility = data.visibility === 'passcode' ? 'passcode' : 'public'
  let passcode = null
  if (visibility === 'passcode') {
    passcode = validatePasscode(data.passcode)
    if (!passcode) return { error: '口令访问需要设置 4–32 位有效口令。' }
  }
  let expiresAt = null
  if (data.expiresIn !== undefined || data.expiresAt !== undefined) {
    const resolved = resolveExpiresAt(data.expiresIn, data.expiresAt, now)
    if (resolved === undefined) return { error: '有效期设置无效。' }
    expiresAt = resolved
  }
  const sourceRef =
    typeof data.sourceRef === 'string'
      ? data.sourceRef.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 120)
      : ''
  return {
    value: {
      kind,
      title,
      summary,
      content,
      contentBytes,
      visibility,
      passcode,
      expiresAt,
      sourceRef,
    },
  }
}

export function validateUpdatePayload(data, current, now = Date.now()) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: '请求格式无效。' }
  const kind = data.kind !== undefined ? data.kind : current.kind
  if (typeof kind !== 'string' || !publishKinds.includes(kind)) return { error: '不支持的内容类型。' }
  const title =
    data.title !== undefined
      ? typeof data.title === 'string'
        ? data.title.replace(/[\x00-\x1f\x7f]/g, ' ').trim()
        : ''
      : current.title
  if (!title || title.length > 160) return { error: '标题不能为空，且不超过 160 个字符。' }

  let contentBytes = null
  let content = null
  if (data.content !== undefined) {
    if (typeof data.content !== 'string' || !data.content.trim()) {
      return { error: '发布内容不能为空。' }
    }
    content = data.content
    contentBytes = encoder.encode(content)
    if (contentBytes.byteLength > PUBLISH_MAX_CONTENT_BYTES) {
      return { error: '发布内容超出大小限制（最大 1.8 MB）。' }
    }
  }

  let summary = current.summary
  if (data.summary !== undefined) {
    if (typeof data.summary !== 'string') return { error: '摘要格式无效。' }
    const cleaned = data.summary.replace(/[\x00-\x1f\x7f]/g, ' ').trim()
    summary = (cleaned || (content !== null ? deriveSummary(content) : '')).slice(0, 300)
  } else if (content !== null && !summary) {
    summary = deriveSummary(content).slice(0, 300)
  }

  const visibility =
    data.visibility !== undefined
      ? data.visibility === 'passcode'
        ? 'passcode'
        : data.visibility === 'public'
          ? 'public'
          : null
      : current.visibility
  if (!visibility) return { error: '可见性设置无效。' }

  let newPasscode = undefined
  if (visibility === 'passcode') {
    if (typeof data.passcode === 'string' && data.passcode.trim().length > 0) {
      newPasscode = validatePasscode(data.passcode)
      if (!newPasscode) return { error: '访问口令需为 4–32 位可见字符。' }
    } else if (current.visibility !== 'passcode' || !current.passcode_hash) {
      return { error: '切换为口令访问时请设置 4–32 位口令。' }
    }
  }

  let expiresAt = current.expires_at ?? null
  if (data.expiresIn !== undefined || data.expiresAt !== undefined) {
    const resolved = resolveExpiresAt(data.expiresIn, data.expiresAt, now)
    if (resolved === undefined) return { error: '有效期设置无效。' }
    expiresAt = resolved
  }

  const sourceRef =
    data.sourceRef !== undefined
      ? typeof data.sourceRef === 'string'
        ? data.sourceRef.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 120)
        : ''
      : current.source_ref

  return {
    value: {
      kind,
      title,
      summary,
      content,
      contentBytes,
      visibility,
      newPasscode,
      expiresAt,
      sourceRef,
    },
  }
}

export function initPublishSchema(sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS publications (
      slug TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      visibility TEXT NOT NULL,
      passcode_salt TEXT NOT NULL DEFAULT '',
      passcode_hash TEXT NOT NULL DEFAULT '',
      passcode_ver INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      views INTEGER NOT NULL DEFAULT 0,
      size INTEGER NOT NULL DEFAULT 0,
      source_ref TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS publications_owner ON publications (owner_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS publication_chunks (
      slug TEXT NOT NULL,
      idx INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (slug, idx)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS publication_unlock_attempts (
      bucket TEXT NOT NULL,
      attempted_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS pub_unlock_idx ON publication_unlock_attempts (bucket, attempted_at);
  `)
}

function rowToMeta(row) {
  return {
    slug: row.slug,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    visibility: row.visibility,
    expiresAt: row.expires_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    views: row.views ?? 0,
    size: row.size ?? 0,
    sourceRef: row.source_ref || '',
  }
}

function writeChunks(sql, slug, bytes) {
  sql.exec('DELETE FROM publication_chunks WHERE slug = ?', slug)
  let idx = 0
  for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
    const slice = bytes.slice(offset, Math.min(offset + CHUNK_SIZE, bytes.byteLength))
    sql.exec('INSERT INTO publication_chunks (slug, idx, data) VALUES (?, ?, ?)', slug, idx++, slice)
  }
}

function readChunks(sql, slug, expectedSize) {
  const rows = sql
    .exec('SELECT data FROM publication_chunks WHERE slug = ? ORDER BY idx ASC', slug)
    .toArray()
  let total = 0
  const parts = rows.map((row) => {
    const arr = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data)
    total += arr.byteLength
    return arr
  })
  if (typeof expectedSize === 'number' && expectedSize >= 0 && total !== expectedSize) {
    return null
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    merged.set(part, offset)
    offset += part.byteLength
  }
  return decoder.decode(merged)
}

async function hashPasscode(secret, slug, salt, passcode) {
  return hmacHex(secret, `pub-pass:v1:${slug}:${salt}:${passcode}`)
}

export async function handlePublishStoreRequest(sql, storage, request, secret) {
  initPublishSchema(sql)
  const pathname = new URL(request.url).pathname
  let body
  try {
    body = await request.json()
  } catch {
    return Response.json({ ok: false, error: '请求格式无效。' }, { status: 400 })
  }
  const now = Date.now()
  const one = (query, ...bindings) => sql.exec(query, ...bindings).toArray()[0]

  if (pathname === '/__publish/create') {
    const ownerId = body.ownerId
    if (typeof ownerId !== 'string' || !ownerId) {
      return Response.json({ ok: false, error: '未登录。' }, { status: 401 })
    }
    const parsed = validateCreatePayload(body.payload, now)
    if (parsed.error) return Response.json({ ok: false, error: parsed.error }, { status: 400 })
    const v = parsed.value
    if (v.visibility === 'passcode' && !hasValidPublishSecret(secret)) {
      return Response.json({ ok: false, error: '远程发布密钥未正确配置。' }, { status: 503 })
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      const slug = generateSlug(16)
      let salt = ''
      let passHash = ''
      let passVer = 0
      if (v.visibility === 'passcode' && v.passcode) {
        salt = generateSalt()
        passHash = await hashPasscode(secret, slug, salt, v.passcode)
        passVer = 1
      }
      const outcome = storage.transactionSync(() => {
        const countRow = one('SELECT count(*) AS total FROM publications WHERE owner_id = ?', ownerId)
        if ((countRow?.total ?? 0) >= PUBLISH_MAX_PER_OWNER) {
          return { status: 'quota' }
        }
        if (one('SELECT slug FROM publications WHERE slug = ?', slug)) {
          return { status: 'collision' }
        }
        sql.exec(
          `INSERT INTO publications
            (slug, owner_id, kind, title, summary, visibility, passcode_salt, passcode_hash, passcode_ver, expires_at, created_at, updated_at, views, size, source_ref)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          slug,
          ownerId,
          v.kind,
          v.title,
          v.summary,
          v.visibility,
          salt,
          passHash,
          passVer,
          v.expiresAt,
          now,
          now,
          v.contentBytes.byteLength,
          v.sourceRef
        )
        writeChunks(sql, slug, v.contentBytes)
        const created = one('SELECT * FROM publications WHERE slug = ?', slug)
        return { status: 'ok', item: rowToMeta(created) }
      })
      if (outcome.status === 'quota') {
        return Response.json(
          { ok: false, error: `最多保留 ${PUBLISH_MAX_PER_OWNER} 条远程发布记录，请先撤回旧记录。` },
          { status: 400 }
        )
      }
      if (outcome.status === 'ok') {
        return Response.json({ ok: true, item: outcome.item }, { status: 201 })
      }
    }
    return Response.json({ ok: false, error: '生成发布短链冲突，请重试。' }, { status: 503 })
  }

  if (pathname === '/__publish/list') {
    const ownerId = body.ownerId
    if (typeof ownerId !== 'string' || !ownerId) {
      return Response.json({ ok: false, error: '未登录。' }, { status: 401 })
    }
    const kind = typeof body.kind === 'string' && publishKinds.includes(body.kind) ? body.kind : ''
    const rows = kind
      ? sql
          .exec(
            'SELECT * FROM publications WHERE owner_id = ? AND kind = ? ORDER BY updated_at DESC LIMIT ?',
            ownerId,
            kind,
            PUBLISH_MAX_PER_OWNER
          )
          .toArray()
      : sql
          .exec(
            'SELECT * FROM publications WHERE owner_id = ? ORDER BY updated_at DESC LIMIT ?',
            ownerId,
            PUBLISH_MAX_PER_OWNER
          )
          .toArray()
    return Response.json({ ok: true, items: rows.map(rowToMeta) })
  }

  if (pathname === '/__publish/get-owner') {
    const { ownerId, slug } = body
    if (!SLUG_RE.test(slug ?? '')) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
    const row = one('SELECT * FROM publications WHERE slug = ? AND owner_id = ?', slug, ownerId)
    if (!row) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
    const content = readChunks(sql, slug, row.size)
    if (content === null) {
      return Response.json({ ok: false, error: '已发布正文数据损坏，建议重新发布。' }, { status: 500 })
    }
    return Response.json({ ok: true, item: { ...rowToMeta(row), content } })
  }

  if (pathname === '/__publish/update') {
    const { ownerId, slug, payload } = body
    if (!SLUG_RE.test(slug ?? '')) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
    const initial = one('SELECT * FROM publications WHERE slug = ? AND owner_id = ?', slug, ownerId)
    if (!initial) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
    const parsed = validateUpdatePayload(payload, initial, now)
    if (parsed.error) return Response.json({ ok: false, error: parsed.error }, { status: 400 })
    const v = parsed.value

    let preSalt = ''
    let prePassHash = ''
    if (v.visibility === 'passcode' && v.newPasscode) {
      if (!hasValidPublishSecret(secret)) {
        return Response.json({ ok: false, error: '远程发布密钥未正确配置。' }, { status: 503 })
      }
      preSalt = generateSalt()
      prePassHash = await hashPasscode(secret, slug, preSalt, v.newPasscode)
    }

    const result = storage.transactionSync(() => {
      const current = one('SELECT * FROM publications WHERE slug = ? AND owner_id = ?', slug, ownerId)
      if (!current) return { status: 'missing' }
      let salt = current.passcode_salt
      let passHash = current.passcode_hash
      let passVer = current.passcode_ver
      if (v.visibility === 'public') {
        if (current.visibility !== 'public') {
          passVer += 1
        }
        salt = ''
        passHash = ''
      } else if (v.newPasscode) {
        salt = preSalt
        passHash = prePassHash
        passVer += 1
      } else if (current.visibility !== 'passcode' || !current.passcode_hash) {
        return { status: 'passcode_required' }
      }
      const size = v.contentBytes ? v.contentBytes.byteLength : current.size
      sql.exec(
        `UPDATE publications
         SET kind = ?, title = ?, summary = ?, visibility = ?, passcode_salt = ?, passcode_hash = ?,
             passcode_ver = ?, expires_at = ?, updated_at = ?, size = ?, source_ref = ?
         WHERE slug = ? AND owner_id = ?`,
        v.kind,
        v.title,
        v.summary,
        v.visibility,
        salt,
        passHash,
        passVer,
        v.expiresAt,
        now,
        size,
        v.sourceRef,
        slug,
        ownerId
      )
      if (v.contentBytes) {
        writeChunks(sql, slug, v.contentBytes)
      }
      if (v.newPasscode || v.visibility === 'public') {
        sql.exec('DELETE FROM publication_unlock_attempts WHERE bucket LIKE ?', `${slug}:%`)
      }
      const updated = one('SELECT * FROM publications WHERE slug = ?', slug)
      return { status: 'ok', item: rowToMeta(updated) }
    })
    if (result.status === 'missing') {
      return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
    }
    if (result.status === 'passcode_required') {
      return Response.json({ ok: false, error: '切换为口令访问时请设置 4–32 位口令。' }, { status: 400 })
    }
    return Response.json({ ok: true, item: result.item })
  }

  if (pathname === '/__publish/delete') {
    const { ownerId, slug } = body
    if (!SLUG_RE.test(slug ?? '')) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
    const deleted = storage.transactionSync(() => {
      const current = one('SELECT slug FROM publications WHERE slug = ? AND owner_id = ?', slug, ownerId)
      if (!current) return false
      sql.exec('DELETE FROM publication_chunks WHERE slug = ?', slug)
      sql.exec('DELETE FROM publications WHERE slug = ? AND owner_id = ?', slug, ownerId)
      sql.exec('DELETE FROM publication_unlock_attempts WHERE bucket LIKE ?', `${slug}:%`)
      return true
    })
    if (!deleted) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
    return Response.json({ ok: true, deleted: true })
  }

  if (pathname === '/__publish/view') {
    const { slug, unlockedVer, headOnly } = body
    if (!SLUG_RE.test(slug ?? '')) return Response.json({ status: 'missing' })
    const row = one('SELECT * FROM publications WHERE slug = ?', slug)
    if (!row) return Response.json({ status: 'missing' })
    if (row.expires_at && row.expires_at <= now) {
      return Response.json({ status: 'expired' })
    }
    if (row.visibility === 'passcode' && (typeof unlockedVer !== 'number' || unlockedVer !== Number(row.passcode_ver))) {
      return Response.json({ status: 'locked' })
    }
    if (headOnly) {
      return Response.json({ status: 'ok', item: rowToMeta(row) })
    }
    const content = readChunks(sql, slug, row.size)
    if (content === null) {
      return Response.json({ status: 'corrupt' }, { status: 500 })
    }
    sql.exec('UPDATE publications SET views = views + 1 WHERE slug = ?', slug)
    return Response.json({
      status: 'ok',
      item: {
        ...rowToMeta({ ...row, views: (row.views ?? 0) + 1 }),
        content,
      },
    })
  }

  if (pathname === '/__publish/verify-passcode') {
    const { slug, passcode, ip } = body
    if (!SLUG_RE.test(slug ?? '')) return Response.json({ ok: false, status: 'missing' })
    if (!hasValidPublishSecret(secret)) {
      return Response.json({ ok: false, status: 'unavailable' }, { status: 503 })
    }
    const initial = one('SELECT * FROM publications WHERE slug = ?', slug)
    if (!initial) return Response.json({ ok: false, status: 'missing' })
    if (initial.expires_at && initial.expires_at <= now) {
      return Response.json({ ok: false, status: 'expired' })
    }
    if (initial.visibility !== 'passcode') {
      return Response.json({ ok: true, passcodeVer: initial.passcode_ver })
    }
    const cleaned = typeof passcode === 'string' ? passcode.trim() : ''
    const expected = cleaned
      ? await hashPasscode(secret, slug, initial.passcode_salt, cleaned)
      : ''
    const ipBucket = `${slug}:ip:${String(ip || 'unknown').slice(0, 64)}`
    const slugBucket = `${slug}:all`
    const since = now - RATE_WINDOW_MS

    const outcome = storage.transactionSync(() => {
      const row = one('SELECT * FROM publications WHERE slug = ?', slug)
      if (!row) return { ok: false, status: 'missing' }
      if (row.expires_at && row.expires_at <= now) return { ok: false, status: 'expired' }
      if (row.visibility !== 'passcode') return { ok: true, passcodeVer: row.passcode_ver }
      sql.exec('DELETE FROM publication_unlock_attempts WHERE attempted_at <= ?', since)
      const ipFails =
        one(
          'SELECT count(*) AS total FROM publication_unlock_attempts WHERE bucket = ? AND attempted_at > ?',
          ipBucket,
          since
        )?.total ?? 0
      const slugFails =
        one(
          'SELECT count(*) AS total FROM publication_unlock_attempts WHERE bucket = ? AND attempted_at > ?',
          slugBucket,
          since
        )?.total ?? 0
      if (ipFails >= RATE_MAX_FAILS_IP || slugFails >= RATE_MAX_FAILS_SLUG) {
        return { ok: false, rateLimited: true }
      }
      const sameVersion =
        row.passcode_ver === initial.passcode_ver && row.passcode_salt === initial.passcode_salt
      if (!sameVersion || !cleaned || !constantEqual(expected, row.passcode_hash)) {
        sql.exec(
          'INSERT INTO publication_unlock_attempts (bucket, attempted_at) VALUES (?, ?)',
          ipBucket,
          now
        )
        sql.exec(
          'INSERT INTO publication_unlock_attempts (bucket, attempted_at) VALUES (?, ?)',
          slugBucket,
          now
        )
        return {
          ok: false,
          rateLimited: ipFails + 1 >= RATE_MAX_FAILS_IP || slugFails + 1 >= RATE_MAX_FAILS_SLUG,
        }
      }
      sql.exec('DELETE FROM publication_unlock_attempts WHERE bucket = ?', ipBucket)
      return { ok: true, passcodeVer: row.passcode_ver }
    })
    return Response.json(outcome)
  }

  if (pathname === '/__publish/admin-stats') {
    const totals =
      one(
        `SELECT
          count(*) AS total,
          SUM(CASE WHEN expires_at IS NULL OR expires_at > ? THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN expires_at IS NOT NULL AND expires_at <= ? THEN 1 ELSE 0 END) AS expired,
          SUM(CASE WHEN visibility = 'public' THEN 1 ELSE 0 END) AS public_count,
          SUM(CASE WHEN visibility = 'passcode' THEN 1 ELSE 0 END) AS passcode_count,
          COALESCE(SUM(views), 0) AS total_views,
          COALESCE(SUM(size), 0) AS total_bytes
         FROM publications`,
        now,
        now
      ) || {}
    const kindRows = sql
      .exec('SELECT kind, count(*) AS total FROM publications WHERE kind != ? GROUP BY kind', '')
      .toArray()
    const byKind = { task: 0, chat: 0, notes: 0, book: 0 }
    for (const row of kindRows) {
      if (Object.hasOwn(byKind, row.kind)) {
        byKind[row.kind] = Number(row.total ?? 0)
      }
    }
    return Response.json({
      ok: true,
      stats: {
        total: Number(totals.total ?? 0),
        active: Number(totals.active ?? 0),
        expired: Number(totals.expired ?? 0),
        publicCount: Number(totals.public_count ?? 0),
        passcodeCount: Number(totals.passcode_count ?? 0),
        totalViews: Number(totals.total_views ?? 0),
        totalBytes: Number(totals.total_bytes ?? 0),
        byKind,
      },
    })
  }

  if (pathname === '/__publish/admin-list') {
    const kind = typeof body.kind === 'string' && publishKinds.includes(body.kind) ? body.kind : ''
    const q = typeof body.q === 'string' ? body.q.trim().toLowerCase() : ''
    const limit = Math.min(100, Math.max(1, Number(body.limit) || 30))
    const offset = Math.max(0, Number(body.offset) || 0)

    const conditions = []
    const params = []
    if (kind) {
      conditions.push('kind = ?')
      params.push(kind)
    }
    if (q) {
      const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`
      conditions.push(
        "(LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(summary) LIKE ? ESCAPE '\\' OR LOWER(slug) LIKE ? ESCAPE '\\')"
      )
      params.push(like, like, like)
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const totalRow =
      params.length > 0
        ? one(`SELECT count(*) AS total FROM publications ${where}`, ...params)
        : one('SELECT count(*) AS total FROM publications WHERE slug != ?', '')
    const rows = sql
      .exec(
        `SELECT slug, owner_id, kind, title, summary, visibility, expires_at, created_at, updated_at, views, size, source_ref
         FROM publications ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
        ...params,
        limit,
        offset
      )
      .toArray()
    return Response.json({
      ok: true,
      total: Number(totalRow?.total ?? 0),
      items: rows.map((row) => ({ ...rowToMeta(row), ownerId: row.owner_id })),
    })
  }

  if (pathname === '/__publish/admin-delete') {
    const slug = body.slug
    if (!SLUG_RE.test(slug ?? '')) {
      return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
    }
    const deleted = storage.transactionSync(() => {
      const current = one('SELECT slug FROM publications WHERE slug = ?', slug)
      if (!current) return false
      sql.exec('DELETE FROM publication_chunks WHERE slug = ?', slug)
      sql.exec('DELETE FROM publications WHERE slug = ?', slug)
      sql.exec('DELETE FROM publication_unlock_attempts WHERE bucket LIKE ?', `${slug}:%`)
      return true
    })
    if (!deleted) return Response.json({ ok: false, error: '记录不存在。' }, { status: 404 })
    return Response.json({ ok: true, deleted: true })
  }

  return Response.json({ ok: false, error: '接口不存在。' }, { status: 404 })
}

async function readRequestText(request, limit) {
  const lengthHeader = request.headers.get('Content-Length')
  if (lengthHeader !== null) {
    const parsedLength = Number(lengthHeader)
    if (!Number.isFinite(parsedLength) || parsedLength < 0) return undefined
    if (parsedLength > limit) return null
  }
  const reader = request.body?.getReader()
  if (!reader) return ''
  const textDecoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return text + textDecoder.decode()
      size += value.byteLength
      if (size > limit) {
        void reader.cancel().catch(() => {})
        return null
      }
      text += textDecoder.decode(value, { stream: true })
    }
  } catch {
    void reader.cancel().catch(() => {})
    return undefined
  } finally {
    reader.releaseLock()
  }
}

function cookieNameFor(slug, secure) {
  return (secure ? UNLOCK_COOKIE_PREFIX : UNLOCK_COOKIE_LOCAL_PREFIX) + slug
}

async function signUnlockToken(secret, slug, passcodeVer, exp) {
  const payload = `${slug}.${passcodeVer}.${exp}`
  const sig = await hmacHex(secret, `pub-unlock:v1:${payload}`)
  return `${payload}.${sig}`
}

async function verifyUnlockCookie(request, secret, slug, secure) {
  if (!hasValidPublishSecret(secret)) return null
  const name = cookieNameFor(slug, secure)
  const cookies = (request.headers.get('Cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(name + '='))
  if (cookies.length !== 1) return null
  const raw = cookies[0].slice(name.length + 1)
  const match = /^([a-z0-9]{12,32})\.(\d{1,10})\.(\d{10})\.([a-f0-9]{64})$/.exec(raw)
  if (!match || match[1] !== slug) return null
  const ver = Number(match[2])
  const exp = Number(match[3])
  if (exp <= Math.floor(Date.now() / 1000)) return null
  const expected = await hmacHex(secret, `pub-unlock:v1:${slug}.${ver}.${exp}`)
  return constantEqual(expected, match[4]) ? ver : null
}

function attachUrl(item, publicBaseUrl) {
  return { ...item, url: `${publicBaseUrl.replace(/\/+$/, '')}/${item.slug}` }
}

async function callPublishStore(storeStub, action, body) {
  const res = await storeStub.fetch('https://publish.internal/__publish/' + action, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => null)
  return { res, data }
}

export async function handlePublishApi(
  request,
  { storeStub, ownerId, publicBaseUrl, apiPathPrefix, corsHeaders = {} }
) {
  const baseHeaders = {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    ...corsHeaders,
  }
  const respondJson = (data, status = 200, extraHeaders = {}) =>
    Response.json(data, { status, headers: { ...baseHeaders, ...extraHeaders } })
  const url = new URL(request.url)
  const suffix = url.pathname.slice(apiPathPrefix.length).replace(/^\/+/, '')

  if (!suffix) {
    if (request.method === 'GET') {
      const kind = url.searchParams.get('kind') ?? ''
      const { res, data } = await callPublishStore(storeStub, 'list', { ownerId, kind })
      if (!data) return respondJson({ ok: false, error: '存储服务响应异常。' }, 503)
      if (!res.ok) return respondJson(data, res.status)
      return respondJson({
        ok: true,
        items: data.items.map((item) => attachUrl(item, publicBaseUrl)),
      })
    }
    if (request.method === 'POST') {
      const type = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
      if (type !== 'application/json') {
        return respondJson({ ok: false, error: '请求格式须为 JSON。' }, 415)
      }
      const raw = await readRequestText(request, PUBLISH_MAX_REQUEST_BYTES)
      if (raw === undefined) return respondJson({ ok: false, error: '请求体编码无效。' }, 400)
      if (raw === null) return respondJson({ ok: false, error: '发布内容超出大小限制。' }, 413)
      let payload
      try {
        payload = JSON.parse(raw)
      } catch {
        return respondJson({ ok: false, error: 'JSON 解析失败。' }, 400)
      }
      const { res, data } = await callPublishStore(storeStub, 'create', { ownerId, payload })
      if (!data) return respondJson({ ok: false, error: '存储服务响应异常。' }, 503)
      if (!res.ok) return respondJson(data, res.status)
      return respondJson({ ok: true, item: attachUrl(data.item, publicBaseUrl) }, 201)
    }
    return respondJson({ ok: false, error: '方法不允许。' }, 405, { Allow: 'GET, POST, OPTIONS' })
  }

  if (!SLUG_RE.test(suffix)) {
    return respondJson({ ok: false, error: '发布记录不存在。' }, 404)
  }
  const slug = suffix

  if (request.method === 'GET') {
    const { res, data } = await callPublishStore(storeStub, 'get-owner', { ownerId, slug })
    if (!data) return respondJson({ ok: false, error: '存储服务响应异常。' }, 503)
    if (!res.ok) return respondJson(data, res.status)
    return respondJson({ ok: true, item: attachUrl(data.item, publicBaseUrl) })
  }

  if (request.method === 'PATCH' || request.method === 'PUT') {
    const type = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
    if (type !== 'application/json') {
      return respondJson({ ok: false, error: '请求格式须为 JSON。' }, 415)
    }
    const raw = await readRequestText(request, PUBLISH_MAX_REQUEST_BYTES)
    if (raw === undefined) return respondJson({ ok: false, error: '请求体编码无效。' }, 400)
    if (raw === null) return respondJson({ ok: false, error: '发布内容超出大小限制。' }, 413)
    let payload
    try {
      payload = JSON.parse(raw)
    } catch {
      return respondJson({ ok: false, error: 'JSON 解析失败。' }, 400)
    }
    const { res, data } = await callPublishStore(storeStub, 'update', { ownerId, slug, payload })
    if (!data) return respondJson({ ok: false, error: '存储服务响应异常。' }, 503)
    if (!res.ok) return respondJson(data, res.status)
    return respondJson({ ok: true, item: attachUrl(data.item, publicBaseUrl) })
  }

  if (request.method === 'DELETE') {
    const { res, data } = await callPublishStore(storeStub, 'delete', { ownerId, slug })
    if (!data) return respondJson({ ok: false, error: '存储服务响应异常。' }, 503)
    return respondJson(data, res.status)
  }

  return respondJson({ ok: false, error: '方法不允许。' }, 405, {
    Allow: 'GET, PATCH, PUT, DELETE, OPTIONS',
  })
}

export async function handlePublishView(
  request,
  { storeStub, secret, publicPathPrefix, onView }
) {
  const url = new URL(request.url)
  const secure = url.protocol === 'https:'
  const rest = url.pathname.slice(publicPathPrefix.length).replace(/^\/+/, '')
  const parts = rest.split('/')
  const slug = parts[0] ?? ''
  const subAction = parts[1] ?? ''
  const html = (body, status = 200, extraHeaders = {}) =>
    new Response(body, { status, headers: { ...viewerHeaders, ...extraHeaders } })

  if (!SLUG_RE.test(slug) || parts.length > 2 || (subAction && subAction !== 'lock')) {
    return html(request.method === 'HEAD' ? null : renderUnavailablePage('missing'), 404)
  }

  const cookiePath = `${publicPathPrefix.replace(/\/+$/, '')}/${slug}`
  const cookieAttrs = (maxAge) =>
    `Path=${cookiePath}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`

  if (request.method === 'POST') {
    if (request.headers.get('Origin') !== url.origin) {
      return html(renderUnavailablePage('missing'), 403)
    }
    if (subAction === 'lock') {
      return new Response(null, {
        status: 303,
        headers: {
          ...viewerHeaders,
          Location: cookiePath,
          'Set-Cookie': `${cookieNameFor(slug, secure)}=; ${cookieAttrs(0)}`,
        },
      })
    }
    if (!hasValidPublishSecret(secret)) {
      return html(renderUnavailablePage('missing'), 503)
    }
    const type = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
    if (type !== 'application/x-www-form-urlencoded') {
      return html(renderPasscodePage(true), 415)
    }
    const raw = await readRequestText(request, 1024)
    if (!raw) return html(renderPasscodePage(true), 400)
    const passcode = new URLSearchParams(raw).get('passcode') ?? ''
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
    const { data: result } = await callPublishStore(storeStub, 'verify-passcode', { slug, passcode, ip })
    if (!result || result.status === 'unavailable') {
      return html(renderUnavailablePage('missing'), 503)
    }
    if (result.status === 'missing') return html(renderUnavailablePage('missing'), 404)
    if (result.status === 'expired') return html(renderUnavailablePage('expired'), 410)
    if (!result.ok) {
      return html(
        renderPasscodePage(true, Boolean(result.rateLimited)),
        result.rateLimited ? 429 : 401
      )
    }
    const exp = Math.floor(Date.now() / 1000) + UNLOCK_LIFETIME_SEC
    const token = await signUnlockToken(secret, slug, result.passcodeVer, exp)
    return new Response(null, {
      status: 303,
      headers: {
        ...viewerHeaders,
        Location: cookiePath,
        'Set-Cookie': `${cookieNameFor(slug, secure)}=${token}; ${cookieAttrs(UNLOCK_LIFETIME_SEC)}`,
      },
    })
  }

  if ((request.method !== 'GET' && request.method !== 'HEAD') || subAction) {
    return html(null, 405, { Allow: 'GET, HEAD, POST' })
  }

  const headOnly = request.method === 'HEAD'
  const unlockedVer = await verifyUnlockCookie(request, secret, slug, secure)
  const { data } = await callPublishStore(storeStub, 'view', { slug, unlockedVer, headOnly })
  if (!data || data.status === 'corrupt') {
    return html(headOnly ? null : renderUnavailablePage('missing'), 503)
  }
  if (data.status === 'missing') return html(headOnly ? null : renderUnavailablePage('missing'), 404)
  if (data.status === 'expired') return html(headOnly ? null : renderUnavailablePage('expired'), 410)
  if (data.status === 'locked') return html(headOnly ? null : renderPasscodePage(false), 200)
  if (headOnly) return html(null, 200)
  onView?.()
  const lockAction = data.item.visibility === 'passcode' ? `${cookiePath}/lock` : undefined
  return html(renderPublishedPage(data.item, { lockAction }), 200)
}
