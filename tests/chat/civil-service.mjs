import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { serveExamPapers } from '../../proxy/exam-papers.mjs'
import { civilMethod } from '../../src/services/civilService/guides.ts'
import { examMcpConfig } from '../../src/services/civilService/mcp.ts'
import { downloadQuestions, optionText } from '../../src/services/civilService/questions.ts'

const root = new URL('../../', import.meta.url)
const snapshot = JSON.parse(readFileSync(new URL('resources/civil-service/papers.json', root)))
for (const group of Object.values(snapshot.groups)) {
  for (const subject of ['行测', '申论', '公务员面试']) {
    assert.ok(Array.isArray(group[subject]))
    for (const [id, title] of group[subject]) {
      assert.match(id, /^[\w-]+$/)
      assert.ok(title.trim())
    }
  }
}

const signal = new AbortController().signal
const calls = []
globalThis.fetch = async (url, options) => {
  assert.equal(options.credentials, 'omit')
  const params = new URL(url).searchParams
  const split = params.get('split')
  calls.push([split, params.get('offset')])
  const row = { id: 7, question: '题干', A: '甲', B: '乙', C: '丙', D: '丁', answer: 'B' }
  const rows = params.get('offset') === '0' ? [{ row }] : [{ row: { ...row, id: 8, answer: '' } }]
  return Response.json({ num_rows_total: 2, rows })
}
const ceval = await downloadQuestions('ceval', signal)
assert.equal(calls.length, 6)
assert.deepEqual(ceval.map((row) => row.id), ['dev/7', 'val/7', 'test/7'])
assert.equal(ceval[0].answer, 1)
const logic = { example_id: 42, text: '材料', question: '问题', options: ['A. 甲', '乙', '丙', '丁'], answer: 0 }
globalThis.fetch = async () => new Response([logic, { ...logic, example_id: 43, options: [] }].map((r) => JSON.stringify(r)).join('\n'))
const [item] = await downloadQuestions('logiqa', signal)
assert.equal(item.stem, '材料\n\n问题')
assert.equal(optionText(item, 0), '甲')
globalThis.fetch = async () => new Response('<html>', { status: 503 })
await assert.rejects(downloadQuestions('ceval', signal))

const prior = [{ role: 'user', content: '练习申论' }, { role: 'assistant', studyTrack: 'civil-service' }]
assert.match(civilMethod('attempt', '我的作答', prior), /批改协议/)
assert.equal(civilMethod('attempt', 'A', [...prior, { role: 'assistant', studyTrack: 'english' }]), '')
assert.match(civilMethod('dialogue', '', []), /面试反馈/)
assert.equal(civilMethod('explain', 'C-Eval · val/0\n题干提到申论', []), civilMethod('explain', '行测', []))
const dir = 'C:/exam packs/O\'Brien'
assert.equal(examMcpConfig('jobs', dir, 'python').args.at(-1), dir)
assert.equal(examMcpConfig('jobs', dir, 'python', dir + '/岗位.xls').args.at(-1), dir + '/岗位.xls')
for (const table of ['', dir + '/岗位.xls']) {
  assert.doesNotMatch(examMcpConfig('jobs', dir, 'python', table).args[3], /[\r\n]/)
}
assert.throws(() => examMcpConfig('jobs', dir, 'python', 'relative/file.xls'))
assert.ok(examMcpConfig('essay', dir, 'python').args.at(-1).endsWith('/shenlun_mcp_server.py'))
assert.throws(() => examMcpConfig('essay', 'relative/folder', 'python'))

const upstream = []
globalThis.fetch = async (url, options) => {
  upstream.push({ url, options })
  return Response.json([])
}
const server = createServer((req, res) => serveExamPapers(req, res, new URL(req.url, 'http://localhost')))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
try {
  const get = (params, method = 'GET') => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.address().port, method,
      path: '/?' + new URLSearchParams(params), headers: { authorization: 'Bearer local-test', cookie: 'local=only' } },
    (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
    req.on('error', reject)
    req.end()
  })
  assert.equal(await get({ cls: '申论', province: '浙江', token: 'private' }), 200)
  assert.equal(await get({ cls: 'other', province: '浙江' }), 400)
  assert.equal(await get({}, 'POST'), 405)
  assert.equal(upstream.length, 1)
  const target = new URL(upstream[0].url)
  assert.equal(target.origin + target.pathname, 'https://gwy.gkzhenti.cn/api/json')
  assert.deepEqual([...target.searchParams.keys()], ['cls', 'province'])
  assert.equal(upstream[0].options.headers, undefined)
  globalThis.fetch = async () => new Response('temporary upstream limit', { status: 500 })
  assert.equal(await get({ cls: '行测', province: '国考' }), 502)
} finally { server.close() }
console.log('PASS sourced question banks, topic selection, paper index and relay, and local MCP presets')
