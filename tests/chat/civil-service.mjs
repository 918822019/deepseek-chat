import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { registerHooks } from 'node:module'
import { zipSync, strToU8 } from 'fflate'
import { serveExamPapers } from '../../proxy/exam-papers.mjs'
import { serveExamQuestions } from '../../proxy/exam-questions.mjs'
import { civilMethod } from '../../src/services/civilService/guides.ts'
import { examMcpConfig } from '../../src/services/civilService/mcp.ts'

const root = new URL('../../', import.meta.url)
const source = new URL('src/',root).href
registerHooks({resolve(specifier,context,next) {
  if (context.parentURL?.startsWith(source) && specifier.startsWith('.') && specifier.endsWith('.js')) {
    const file = new URL(specifier.slice(0,-3)+'.ts',context.parentURL)
    if (existsSync(file)) return next(file.href,context)
  }
  return next(specifier,context)
}})
const { downloadQuestions, optionText } = await import('../../src/services/civilService/questions.ts')
const { parseBankFile, serializeBank, bankTemplate, correctAnswers } = await import('../../src/services/civilService/bankFiles.ts')
const { warmupQuestions } = await import('../../src/services/civilService/warmup.ts')
const { parseFishBatch } = await import('../../src/services/civilService/dataFish.ts')
assert.equal(new Set(warmupQuestions.map((q) => q.id)).size, warmupQuestions.length)
assert.ok(warmupQuestions.some((q) => correctAnswers(q).length > 1))
for (const q of warmupQuestions) {
  assert.ok(q.stem && q.explanation && q.options.length === 4)
  assert.ok(correctAnswers(q).every((index) => q.options[index]))
}
const warmupCopy = await parseBankFile(new File([serializeBank('行测热身', {}, warmupQuestions)], 'warmup.json'))
assert.deepEqual(warmupCopy.questions, warmupQuestions)
const { fetchBankFile, readBankResponse, maxBankBytes } = await import('../../src/services/civilService/bankTransfer.ts')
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
assert.equal(ceval[0].options.length,4)
for (const subject of ['logic', 'law']) {
  globalThis.fetch = async (input) => {
    const params = new URL(input).searchParams
    assert.equal(params.get('config'), subject)
    const row = { id: 1, question: '专项练习', A: '甲', B: '乙', C: '丙', D: '丁', answer: 'C' }
    return Response.json({ num_rows_total: 1, rows: [{ row }] })
  }
  const rows = await downloadQuestions('ceval-' + subject, signal)
  assert.equal(rows.length, 3)
  assert.ok(rows.every(q => q.answer === 2))
}
const csv = ',Question,A,B,C,D,Answer\r\n0,"含有,逗号",甲,乙,丙,丁,B'
const cmmluFile = zipSync(Object.fromEntries(['dev', 'test'].map(split =>
  [split + '/chinese_civil_service_exam.csv', strToU8(csv)])))
globalThis.fetch = async (input) => {
  assert.equal(new URL(input).hostname, 'www.modelscope.cn')
  return new Response(cmmluFile)
}
const cmmlu = await downloadQuestions('cmmlu', signal)
assert.deepEqual(cmmlu.map(q => [q.id, q.stem, q.answer]), [['dev/0','含有,逗号',1], ['test/0','含有,逗号',1]])
globalThis.fetch = async () => new Response(zipSync({ 'ignored.csv': strToU8(csv) }))
await assert.rejects(downloadQuestions('cmmlu', signal))
const fishRow = {
  id: 8, passage: '公共材料', question: '选择两项', options: { A: '甲', B: '乙', C: '丙' },
  answer: 'AC', analysis: '按条件排除乙', has_image: false,
}
const fish = parseFishBatch(200, { code: 200, data: {
  list: [fishRow, fishRow, { ...fishRow, id: 9, has_image: 1 }, { ...fishRow, id: 10, answer: '' }],
} })
assert.deepEqual(parseFishBatch(200, { code: 200, data: { code: 200, data: { list: [fishRow] } } }), fish)
assert.deepEqual(fish, [{id:'8', stem:'公共材料\n\n选择两项', options:['甲','乙','丙'], answer:0, answers:[0,2], explanation:'按条件排除乙'}])
for (const [status, body, key] of [
  [401,null,'examFishUnauthorized'], [200,{code:401002},'examFishUnauthorized'],
  [429,{},'examFishQuota'], [200,{code:200,data:{list:[]}},'examFishEmpty'],
  [200,{code:200,data:{list:[{...fishRow,answer:'H'}]}},'examFishEmpty'], [503,null,'examFishFailed']
]) assert.throws(() => parseFishBatch(status,body), e => e.key === key)
const logic = { example_id: 42, text: '材料', question: '问题', options: ['A. 甲', '乙', '丙', '丁'], answer: 0 }
globalThis.fetch = async () => new Response([logic, { ...logic, example_id: 43, options: [] }].map((r) => JSON.stringify(r)).join('\n'))
const [item] = await downloadQuestions('logiqa', signal)
assert.equal(item.stem, '材料\n\n问题')
assert.equal(optionText(item, 0), '甲')
globalThis.fetch = async () => new Response('<html>', { status: 503 })
await assert.rejects(downloadQuestions('ceval', signal))

const file = (name,content) => new File([content],name)
const imported = await parseBankFile(file('行测.csv',bankTemplate))
assert.equal(imported.questions.length,2)
assert.deepEqual(correctAnswers(imported.questions[1]),[0,1])
const credit = {author:'研究组',source:'https://example.org/bank',license:'CC BY-NC-SA 4.0',licenseUrl:'https://creativecommons.org/licenses/by-nc-sa/4.0/'}
const exported = serializeBank('我的练习',credit,imported.questions)
const again = await parseBankFile(file('download.json',exported))
assert.deepEqual(again,{...imported,name:'我的练习',credit})
const quoted = await parseBankFile(file('csv.csv','stem,A,B,answer,explanation\r\n"one,\r\ntwo","a""b",b,A,ok\r\n'))
assert.equal(quoted.questions[0].stem,'one,\ntwo')
assert.equal(quoted.questions[0].options[0],'a"b')
const testRows = [{question:'判断题',options:['正确','错误'],answer:'B'},{id:12,stem:'多选',A:'甲',B:'乙',C:'丙',answer:'Ａ、Ｃ'}]
assert.deepEqual((await parseBankFile(file('bank.jsonl',testRows.map(q=>JSON.stringify(q)).join('\r\n')))).questions.map(correctAnswers),[[1],[0,2]])
const tsv = Buffer.from('\ufeff题目\t选项A\t选项B\t正确答案\n甲？\t是\t否\tA','utf16le')
assert.equal((await parseBankFile(file('bank.tsv',tsv))).questions[0].stem,'甲？')
assert.deepEqual((await parseBankFile(file('行测.json',JSON.stringify([{题干:'几个',选项:{A:0,B:1},正确答案:['Ｂ']}])))).questions[0].options,['0','1'])
const invalid = async (name,body,key,row=0) =>
  assert.rejects(parseBankFile(file(name,body)),error=>error.key===key && error.row===row)
await invalid('bad.csv','题干,A,B,答案\n正常,一,二,A\n错误,是,否,C','examFileAnswer',3)
await invalid('keys.csv','题干,A,A,答案\n题目,甲,乙,A','examFileHeaders',1)
await invalid('repeat.json',JSON.stringify([testRows[1],testRows[1]]),'examFileDuplicate',2)
await invalid('gap.json',JSON.stringify([{stem:'缺失',A:'甲',C:'丙',answer:'A'}]),'examFileOptions',1)
await invalid('too-many.csv','题干,A,B,I,答案\n题目,甲,乙,额外选项,A','examFileOptions',2)
await invalid('bad.jsonl',JSON.stringify(testRows[0])+'\n{','examFileJsonLine',2)
await invalid('bad.csv','stem,A,B,answer\n"unclosed,a,b,A','examFileCsv',2)
await invalid('empty.json','[]','examFileEmpty')
await invalid('credit.json',JSON.stringify({credit:{source:'javascript:foo'},questions:testRows}),'examFileCredit')
await assert.rejects(readBankResponse(new Response('test',{headers:{'content-length':String(maxBankBytes+1)}})),error=>error.key==='examFileSize')
await assert.rejects(fetchBankFile('file:///local.csv',signal,()=>{}),error=>error.key==='examUrlInvalid')
globalThis.fetch = async (_,opts) => {
  assert.equal(opts.credentials,'omit')
  return new Response(exported,{headers:{'content-type':'application/json'}})
}
const progress = []
const remote = await fetchBankFile('https://example.org/download',signal,v=>progress.push(v))
assert.ok(progress.at(-1).read > 0)
assert.deepEqual((await parseBankFile(remote)).questions,again.questions)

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

const relay = createServer((req, res) => void serveExamQuestions(req, res, new URL(req.url, 'http://localhost')))
await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve))
try {
  const local = (method, category, headers = {}) => new Promise((resolve, reject) => {
    const options = {
      hostname: '127.0.0.1', port: relay.address().port,
      path: '/api/civil-service/shiye?category=' + category, method, headers,
    }
    const call = request(options, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolve([res.statusCode, body, res.headers]))
    })
    call.on('error', reject)
    call.end()
  })
  let requests = 0
  globalThis.fetch = async (url, opts) => {
    const target = new URL(url)
    assert.equal(target.origin + target.pathname,'https://www.shujuyu.cn/v1/api/shiye/random')
    assert.deepEqual(Object.fromEntries(target.searchParams),{category:'zhice',count:'10',with_answer:'true',has_image:'false',lang:'zh'})
    assert.deepEqual(opts.headers,{Authorization:'Bearer test-only'})
    assert.equal(opts.redirect,'error')
    requests++
    return Response.json({code:200,data:{list:[fishRow]}})
  }
  const headers = { 'x-workspace-relay': '1', authorization: 'Bearer test-only' }
  assert.equal((await local('HEAD',''))[2]['x-exam-bank-api'],'1')
  assert.equal((await local('GET','zhice',{}))[0],403)
  assert.equal((await local('GET','unknown',headers))[0],400)
  assert.equal((await local('GET','zhice',{'x-workspace-relay':'1'}))[0],401)
  assert.equal(requests,0)
  const [status, body, responseHeaders] = await local('GET', 'zhice', headers)
  assert.equal(requests, 1)
  assert.equal(status, 200)
  assert.equal(responseHeaders['cache-control'], 'no-store')
  assert.deepEqual(parseFishBatch(status, JSON.parse(body)), fish)
} finally { relay.close() }
console.log('PASS question downloads, file and URL imports, answer validation and export round trip, topic selection, paper index and relay, local MCP presets')
