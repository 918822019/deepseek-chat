// The publisher accepts server-side clients. The user's key travels only to this fixed HTTPS endpoint.
export async function serveExamQuestions(req, res, url) {
  res.setHeader('cache-control', 'no-store')
  res.setHeader('X-Exam-Bank-Api', '1')
  if (req.method === 'HEAD') return res.writeHead(204).end()
  if (req.method !== 'GET') return res.writeHead(405, { allow: 'GET, HEAD' }).end()
  if (req.headers['x-workspace-relay'] !== '1') return res.writeHead(403).end()
  const category = url.searchParams.get('category')
  if (!['zhice', 'gongji'].includes(category)) return res.writeHead(400).end()
  const authorization = req.headers.authorization ?? ''
  if (!/^Bearer [!-~]{1,512}$/.test(authorization)) return res.writeHead(401).end()
  const query = new URLSearchParams({ category, count: '10', with_answer: 'true', has_image: 'false', lang: 'zh' })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  res.on('close', () => controller.abort())
  try {
    const upstream = await fetch('https://www.shujuyu.cn/v1/api/shiye/random?' + query, {
      headers: { Authorization: authorization }, signal: controller.signal, redirect: 'error',
    })
    const chunks = []
    let bytes = 0
    for await (const chunk of upstream.body ?? []) {
      bytes += chunk.byteLength
      if (bytes > 1024 * 1024) throw new Error('Question response too large')
      chunks.push(chunk)
    }
    res.writeHead(upstream.status, { 'content-type': 'application/json; charset=utf-8' }).end(Buffer.concat(chunks))
  } catch {
    if (!res.destroyed) res.writeHead(controller.signal.aborted ? 504 : 502).end()
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}
