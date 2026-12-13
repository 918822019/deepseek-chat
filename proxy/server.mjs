// 零依赖的自托管服务：托管 dist/ 静态文件，并把 /proxy/nvidia/* 转发到 NVIDIA NIM（解决浏览器 CORS）。
// 用法：先 build，再运行  node proxy/server.mjs   （PORT 默认 8080）
// API Key 仍由浏览器通过 Authorization 头携带，代理不保存、不记录。
import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import relay from './nvidia-worker.mjs'
import { createServer } from 'node:http'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { serveExamPapers } from './exam-papers.mjs'
import { serveExamQuestions } from './exam-questions.mjs'
import { serveLocalPublish } from './history/publish-local.mjs'
import { serveZlibrary } from './zlibrary.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist')
export const port = Number(process.env.PORT ?? 8080)
export const appHeader = 'x-chat-demo-web'
const prefix = '/proxy/nvidia'
const androidOrigin = 'https://chat-demo.localhost'
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.zip': 'application/zip',
}

async function proxy(req, res, url) {
  const controller = new AbortController()
  res.once('close', () => controller.abort())
  const headers = new Headers()
  for (const name of ['authorization', 'content-type', 'accept']) {
    if (req.headers[name]) headers.set(name, req.headers[name])
  }
  headers.set('origin', req.headers.origin || url.origin)
  const hasBody = req.headers['transfer-encoding'] || Number(req.headers['content-length'])
  const request = new Request(url, {
    method: req.method,
    headers,
    body: req.method === 'POST' && hasBody ? Readable.toWeb(req) : undefined,
    duplex: 'half',
    signal: controller.signal,
  })
  const response = await relay.fetch(request, {
    PATH_PREFIX: prefix,
    ANDROID_ORIGIN: androidOrigin,
    PAGES_ORIGIN: req.headers.origin || url.origin,
  })
  if (res.destroyed) {
    await response.body?.cancel().catch(() => {})
    return
  }
  res.writeHead(response.status, Object.fromEntries(response.headers))
  if (/^text\/event-stream\b/i.test(response.headers.get('content-type') ?? '')) res.flushHeaders()
  if (response.body) await pipeline(Readable.fromWeb(response.body), res)
  else res.end()
}

async function serveStatic(req, res, url) {
  if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405, { Allow: 'GET, HEAD' }).end()
  let pathname
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    return res.writeHead(400).end()
  }
  if (/[\\:\x00-\x1f]/.test(pathname) || pathname.split('/').includes('..')) {
    return res.writeHead(403).end()
  }
  // Check the resolved target as well, including index files behind symlinks.
  const base = await realpath(root)
  let file = path.join(base, pathname)
  if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html')
  file = await realpath(file)
  const relative = path.relative(base, file)
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    return res.writeHead(403).end()
  }
  if (!(await stat(file)).isFile()) return res.writeHead(404).end()
  if (relative === 'index.html') res.setHeader(appHeader, '1')
  if (pathname === '/civil-service/papers.json') res.setHeader('X-Exam-Paper-Api', '1')
  if (pathname === '/update.json') {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'no-store, max-age=0')
  } else if (pathname === '/ota-bundle.zip') {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'public, max-age=300')
  }
  res.setHeader('content-type', types[path.extname(file)] ?? 'application/octet-stream')
  if (req.method === 'HEAD') return res.end()
  await pipeline(createReadStream(file), res)
}

async function handle(req, res) {
  const target = req.url ?? '/'
  if (!/^\/(?![\/\\])/.test(target) || target.includes('\\')) return res.writeHead(400).end()
  const url = new URL(target, 'http://localhost')
  const nvidia = url.pathname.startsWith(prefix + '/')
  const library = url.pathname.startsWith('/api/zlibrary/')
  if (nvidia || library) {
    const origin = req.headers.origin
    const host = req.headers.host?.toLowerCase()
    const local = host && (origin === 'http://' + host || origin === 'https://' + host)
    const android = nvidia && origin === androidOrigin
    if (!android && ((origin && !local) || req.headers['sec-fetch-site'] === 'cross-site')) {
      return res.writeHead(403).end()
    }
    if (library) return serveZlibrary(req, res, url)
    if (!['GET', 'POST', 'OPTIONS', 'HEAD'].includes(req.method)) {
      return res.writeHead(405, { Allow: 'GET, POST, OPTIONS' }).end()
    }
    return proxy(req, res, url)
  }
  if (
    url.pathname === '/api/publish' ||
    url.pathname.startsWith('/api/publish/') ||
    url.pathname.startsWith('/p/')
  ) {
    return serveLocalPublish(req, res, url)
  }
  if (url.pathname === '/api/civil-service/shiye') return serveExamQuestions(req, res, url)
  if (url.pathname === '/api/civil-service/papers') return serveExamPapers(req, res, url)
  return serveStatic(req, res, url)
}

export const createWebServer = () => createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  handle(req, res).catch((error) => {
    if (res.destroyed || res.writableEnded) return
    if (res.headersSent) return res.destroy()
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return res.writeHead(404).end('Not found')
    res.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ error: { message: 'Internal server error.' } }))
  })
})

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createWebServer()
  const host = process.argv.includes('--local') ? '127.0.0.1' : undefined
  server.on('error', (error) => {
    console.error(error.message)
    process.exitCode = 1
  })
  server.listen({ port, host }, () => console.log(`http://localhost:${server.address().port}`))
}
