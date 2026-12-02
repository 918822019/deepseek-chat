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
  void fetch('https://gwy.gkzhenti.cn/api/json?' + query, {
    signal: AbortSignal.timeout(15000), redirect: 'error',
  }).then(async (response) => {
    if (!response.ok) throw new Error('Paper source unavailable')
    const rows = await response.json()
    if (!Array.isArray(rows)) throw new Error('Invalid paper directory')
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, max-age=600',
    }).end(JSON.stringify(rows))
  }).catch(() => { if (!res.destroyed) res.writeHead(502).end() })
}
