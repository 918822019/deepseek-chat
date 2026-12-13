// Same-origin GET adapter for the publisher's public, CORS-less directory.
export function serveExamPapers(req, res, url) {
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET' }).end()
    return
  }
  const cls = url.searchParams.get('cls')
  const province = url.searchParams.get('province') ?? ''
  if (!['行测', '申论', '公务员面试'].includes(cls) || !/^[\u3400-\u9fff]{1,8}$/u.test(province)) {
    res.writeHead(400).end()
    return
  }
  const query = new URLSearchParams({ cls, province })
  const controller = new AbortController()
  res.once('close', () => controller.abort())
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
  void fetch('https://gwy.gkzhenti.cn/api/json?' + query, {
    signal, redirect: 'error',
  }).then(async (response) => {
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      throw new Error('Paper source unavailable')
    }
    const chunks = []
    let size = 0
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength
      if (size > 4 * 1024 * 1024) throw new Error('Paper directory too large')
      chunks.push(chunk)
    }
    const rows = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!Array.isArray(rows)) throw new Error('Invalid paper directory')
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, max-age=600',
    }).end(JSON.stringify(rows))
  }).catch(() => {
    if (!res.destroyed) res.writeHead(signal.aborted ? 504 : 502).end()
  })
}
