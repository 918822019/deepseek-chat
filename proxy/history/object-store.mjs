// Each named object holds one backup or one published report. Only the authenticated
// Worker has the binding. No owner identifier or storage address is accepted from a client.
const CHUNK = 256 * 1024
const internal = 'https://storage.invalid/'
const conflict = () => new Response(null, { status: 412 })

export class PrivateHistoryObject {
  constructor(ctx) {
    this.storage = ctx.storage
    this.sql = ctx.storage.sql
    this.readers = new Map()
    this.sql.exec('CREATE TABLE IF NOT EXISTS revision (id TEXT PRIMARY KEY)')
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS chunk (rev TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(rev,idx)) WITHOUT ROWID'
    )
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS head (slot INTEGER PRIMARY KEY CHECK(slot=1), rev TEXT NOT NULL, size INTEGER NOT NULL, modified INTEGER NOT NULL, recipient TEXT NOT NULL)'
    )
    // After a restart there can be no active reader or writer for an unpublished revision.
    const active = this.head()?.rev ?? ''
    for (const { id } of this.sql.exec('SELECT id FROM revision WHERE id != ?', active).toArray())
      this.drop(id)
  }

  head() {
    return this.sql.exec('SELECT rev,size,modified,recipient FROM head WHERE slot=1').toArray()[0]
  }

  drop(rev) {
    this.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM chunk WHERE rev=?', rev)
      this.sql.exec('DELETE FROM revision WHERE id=?', rev)
    })
  }

  matches(request, current) {
    const create = request.headers.get('If-None-Match')
    const update = request.headers.get('If-Match')
    return create === '*' && update === null
      ? !current
      : create === null && !!current && update === '"' + current.rev + '"'
  }

  headers(row) {
    return {
      ETag: '"' + row.rev + '"',
      'X-Object-Size': String(row.size),
      'X-Object-Modified': String(row.modified),
      'X-Object-Recipient': row.recipient,
    }
  }

  download(row) {
    const { rev, size } = row
    let part = 0,
      remaining = size,
      released = false
    this.readers.set(rev, (this.readers.get(rev) ?? 0) + 1)
    const release = () => {
      if (released) return
      released = true
      const count = this.readers.get(rev) - 1
      if (count) this.readers.set(rev, count)
      else {
        this.readers.delete(rev)
        if (this.head()?.rev !== rev) this.drop(rev)
      }
    }
    return new ReadableStream({
      pull: (controller) => {
        try {
          if (remaining > 0) {
            const result = this.sql
              .exec('SELECT data FROM chunk WHERE rev=? AND idx=?', rev, part++)
              .toArray()[0]
            if (!result) throw new Error('Stored backup chunk is missing')
            const bytes = new Uint8Array(result.data)
            remaining -= bytes.byteLength
            controller.enqueue(bytes)
          }
          if (remaining === 0) {
            controller.close()
            release()
          }
        } catch (error) {
          controller.error(error)
          release()
        }
      },
      cancel: release,
    })
  }

  async fetch(request) {
    const current = this.head()
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (!current) return new Response(null, { status: 404 })
      return new Response(request.method === 'HEAD' ? null : this.download(current), {
        headers: this.headers(current),
      })
    }
    if (request.method !== 'PUT' || !request.body) return new Response(null, { status: 400 })
    if (!this.matches(request, current)) return conflict()
    const rev = crypto.randomUUID()
    const recipient = request.headers.get('X-Object-Recipient') ?? ''
    this.sql.exec('INSERT INTO revision(id) VALUES (?)', rev)
    let committed = false,
      part = 0,
      used = 0,
      size = 0
    const chunk = new Uint8Array(CHUNK)
    const flush = () => {
      if (!used) return
      this.sql.exec(
        'INSERT INTO chunk(rev,idx,data) VALUES (?,?,?)',
        rev,
        part++,
        used === CHUNK ? chunk.buffer : chunk.buffer.slice(0, used)
      )
      used = 0
    }
    try {
      for await (const bytes of request.body) {
        size += bytes.byteLength
        for (let offset = 0; offset < bytes.byteLength; ) {
          const n = Math.min(CHUNK - used, bytes.byteLength - offset)
          chunk.set(bytes.subarray(offset, offset + n), used)
          offset += n
          used += n
          if (used === CHUNK) flush()
        }
      }
      flush()
      const modified = Date.now()
      // A competing upload might have committed while this request was streaming.
      const old = this.head()
      if (!this.matches(request, old)) return conflict()
      this.storage.transactionSync(() => {
        this.sql.exec(
          'INSERT OR REPLACE INTO head(slot,rev,size,modified,recipient) VALUES(1,?,?,?,?)',
          rev,
          size,
          modified,
          recipient
        )
      })
      committed = true
      if (old && !this.readers.has(old.rev)) this.drop(old.rev)
      return new Response(null, {
        status: 204,
        headers: this.headers({ rev, size, modified, recipient }),
      })
    } finally {
      if (!committed) this.drop(rev)
    }
  }
}

// Expose only the three R2 operations used by the history and report handlers.
export function historyBucket(env) {
  if (env.HISTORY) return env.HISTORY
  const call = async (key, init) => {
    const stub = env.PRIVATE_OBJECTS.get(env.PRIVATE_OBJECTS.idFromName(key))
    const response = await stub.fetch(internal, init)
    if (response.status === 404 || response.status === 412) return null
    if (!response.ok) throw new Error('Private storage returned HTTP ' + response.status)
    const h = response.headers
    return {
      body: response.body,
      httpEtag: h.get('ETag'),
      size: Number(h.get('X-Object-Size')),
      uploaded: new Date(Number(h.get('X-Object-Modified'))),
      customMetadata: { recipient: h.get('X-Object-Recipient') },
    }
  }
  return {
    head: (key) => call(key, { method: 'HEAD' }),
    get: (key) => call(key, { method: 'GET' }),
    put: (key, body, options) => {
      const headers = new Headers(options.onlyIf)
      if (options.customMetadata?.recipient)
        headers.set('X-Object-Recipient', options.customMetadata.recipient)
      return call(key, { method: 'PUT', body, headers })
    },
  }
}
