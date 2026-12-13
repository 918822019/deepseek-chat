import { handlePublishStoreRequest } from './publish.mjs'

// Only the Worker can call this object. All account IDs come from validated credentials
// or an explicit grant by the publishing account.
export class ReportDirectory {
  constructor(ctx, env) {
    this.sql = ctx.storage.sql
    this.storage = ctx.storage
    this.env = env
    this.sql.exec(`CREATE TABLE IF NOT EXISTS grants (
      author TEXT NOT NULL, reader TEXT NOT NULL, PRIMARY KEY (author, reader)
    ) WITHOUT ROWID`)
    this.sql.exec('CREATE INDEX IF NOT EXISTS grants_reader ON grants (reader, author)')
    this.sql.exec(`CREATE TABLE IF NOT EXISTS reports (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      author TEXT NOT NULL, day TEXT NOT NULL, published INTEGER NOT NULL
    )`)
    this.sql.exec('CREATE INDEX IF NOT EXISTS reports_author ON reports (author, seq DESC)')
  }

  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname.startsWith('/__publish/')) {
      return handlePublishStoreRequest(this.sql, this.storage, request, this.env?.HISTORY_SIGNING_KEY || '')
    }
    const { account, reader, id, day, before } = await request.json()
    switch (pathname) {
      case '/grants/add':
      case '/grants/remove':
      case '/grants': {
        if (pathname === '/grants/add') {
          this.sql.exec('INSERT OR IGNORE INTO grants VALUES (?, ?)', account, reader)
        } else if (pathname === '/grants/remove') {
          this.sql.exec('DELETE FROM grants WHERE author = ? AND reader = ?', account, reader)
        }
        return Response.json(
          this.sql
            .exec('SELECT reader FROM grants WHERE author = ? ORDER BY reader', account)
            .toArray()
            .map((row) => row.reader)
        )
      }
      case '/publish':
        this.sql.exec(
          'INSERT OR IGNORE INTO reports (id, author, day, published) VALUES (?, ?, ?, ?)',
          id,
          account,
          day,
          Date.now()
        )
        return new Response(null, { status: 204 })
      case '/inbox': {
        const limit = 30
        const rows = this.sql
          .exec(
            `
          SELECT r.seq, r.id, r.author, r.day, r.published FROM reports r
          JOIN grants g ON g.author = r.author
          WHERE g.reader = ? AND r.seq < ?
          ORDER BY r.seq DESC LIMIT ?
        `,
            account,
            before ?? Number.MAX_SAFE_INTEGER,
            limit + 1
          )
          .toArray()
        const reports = rows.slice(0, limit)
        return Response.json({ reports, next: rows.length > limit ? reports.at(-1).seq : null })
      }
      case '/read': {
        const row = this.sql
          .exec(
            `
          SELECT r.author FROM reports r JOIN grants g ON g.author = r.author
          WHERE r.id = ? AND g.reader = ?
        `,
            id,
            account
          )
          .toArray()[0]
        return new Response(null, { status: row ? 204 : 404 })
      }
      default:
        return new Response(null, { status: 404 })
    }
  }
}
