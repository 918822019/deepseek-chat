import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'

const src = new URL('../../src/', import.meta.url)
registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(src.href) && name.startsWith('.') && name.endsWith('.js')) {
      const file = new URL(name.slice(0, -3) + '.ts', context.parentURL)
      if (existsSync(file)) return next(file.href, context)
    }
    return next(name, context)
  },
})
globalThis.__API_ORIGIN__ = 'https://fixture.example.invalid'
globalThis.__NVIDIA_RELAY_BASE_URL__ = '/proxy/nvidia/v1'
globalThis.window = {}
globalThis.location = new URL(__API_ORIGIN__)
globalThis.localStorage = { getItem: () => null, setItem() {} }

const { coachEvidence, prepareCoachTools, explainExam } =
  await import('../../src/services/civilService/examCoach.ts')
const { newAttempt, reviewGroups, matchesKey, coachCacheKey } =
  await import('../../src/services/civilService/practiceHistory.ts')
const bank = { id: 'local:practice', name: '自编练习' }
const rate = {
  id: '1',
  stem: '某单位去年办理80件，今年办理100件。同比增长率是多少？',
  options: ['20%', '25%', '80%', '125%'],
  answer: 1,
  explanation: '比较基期和现期。',
}
const multi = {
  id: '2',
  stem: '如果下雨就关闭天窗。哪些说法可以推出？',
  options: ['甲', '乙', '丙'],
  answer: 0,
  answers: [0, 2],
}
const {
  finishTimedPractice,
  gradeTimedPractice,
  loadTimedPractice,
  startTimedPractice,
  storeTimedPractice,
  timedDeadline,
} = await import('../../src/services/civilService/timedPractice.ts')
const extra = Array.from({ length: 9 }, (_, i) => ({ ...rate, id: String(i + 3) }))
const tried = new Map([[rate.id, newAttempt(bank.id, rate, [1])]])
const started = startTimedPractice([rate, multi, ...extra], tried, 100)
assert.equal(started.questions.length, 10)
assert.ok(!started.questions.includes(rate))
assert.equal(timedDeadline(started), 600100)

const quiz = {
  questions: [rate, multi, extra[0]],
  choices: [[1], [0], []],
  startedAt: 100,
  index: 1,
}
const over = finishTimedPractice(quiz, 200000)
assert.equal(over.submittedAt, timedDeadline(quiz))
assert.equal(finishTimedPractice(over, 300000), over)
const grade = gradeTimedPractice(bank.id, over, over.submittedAt)
assert.deepEqual(grade.results, ['correct', 'wrong', 'blank'])
assert.deepEqual([grade.correct, grade.wrong, grade.blank], [1, 1, 1])
assert.deepEqual(grade.attempts.map((a) => [a.id, a.time]), [
  [rate.id, over.submittedAt], [multi.id, over.submittedAt],
])

const storage = new Map()
globalThis.sessionStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: (key) => storage.delete(key),
}
storeTimedPractice(bank.id, quiz)
assert.deepEqual(loadTimedPractice(bank.id, quiz.questions), quiz)
assert.equal(
  loadTimedPractice(bank.id, [rate, { ...multi, stem: 'Replaced question' }, extra[0]]),
  undefined
)
storeTimedPractice(bank.id, undefined)
assert.equal(loadTimedPractice(bank.id, quiz.questions), undefined)

const items = [rate, multi].map((question, i) => ({
  number: i + 1,
  question,
  attempt: newAttempt(bank.id, question, i ? [1, 2] : [0]),
}))
const [single, multiple] = items
const { bankReportEntries } = await import('../../src/services/civilService/practiceReport.ts')
const repeated = { ...multiple.attempt, choice: [0, 2], time: multiple.attempt.time + 1000 }
const daily = bankReportEntries([single.attempt, multiple.attempt, repeated], new Map([[bank.id, bank.name]]))
assert.equal(daily.length, 2)
assert.equal(daily[1].turns.length, 2)
assert.match(daily[1].question, /如果下雨就关闭天窗/)
assert.ok(daily[1].question.includes(bank.name))
assert.deepEqual(daily[1].turns.map((turn) => [turn.action, turn.learner]), [
  ['bank-answer', 'B、C'], ['bank-answer', 'A、C'],
])
assert.match(daily[1].turns[0].tutor, /答错，参考答案为 A、C/)
assert.match(daily[1].turns[1].tutor, /答对/)
assert.deepEqual(coachEvidence([multiple])[0], {
  number: 2,
  stem: multi.stem,
  options: [
    { label: 'A', text: '甲' },
    { label: 'B', text: '乙' },
    { label: 'C', text: '丙' },
  ],
  selected: ['B', 'C'],
  sourceKey: ['A', 'C'],
  missed: ['A'],
  extra: ['B'],
})
assert.ok(matchesKey(multi, [2, 0]))
const plan = {
  readings: [
    { number: 1, method: 'data', candidate: ['B'], evidence: '去年办理80件' },
    { number: 2, method: 'logic', candidate: ['C'], evidence: '不是题干里的话' },
  ],
  calculations: [{ number: 1, operation: 'growthPercent', a: 100, b: 80 }],
}
const tools = prepareCoachTools(JSON.stringify(plan), items)
assert.equal(tools.checks[0].equation, '(100 − 80) ÷ 80 = 25%')
assert.deepEqual(tools.firstReading, [{ number: 1, candidate: ['B'], evidence: '去年办理80件' }])
assert.match(tools.guides.logic, /前提/)
assert.match(tools.guides.data, /基期/)
assert.deepEqual(prepareCoachTools('plain text', [single]).routes, [
  { number: 1, method: 'general' },
])
const invalid = {
  readings: [{ number: 1, method: 'toString', candidate: ['Q'], evidence: rate.stem }],
  calculations: [
    { number: 1, operation: 'growthPercent', a: 93, b: 80 },
    { number: 9, operation: 'sum', a: 80, b: 100 },
    { number: 1, operation: 'constructor', a: 100, b: 80 },
    { number: 2, operation: 'sum', a: 80, b: 100 },
  ],
}
const rejected = prepareCoachTools(JSON.stringify(invalid), items)
assert.deepEqual(rejected.checks, [])
assert.deepEqual(rejected.firstReading, [])
assert.equal(rejected.routes[0].method, 'general')
const zero = { ...single, question: { ...rate, stem: '从0件增长到100件。' } }
assert.deepEqual(
  prepareCoachTools(
    JSON.stringify({ calculations: [{ number: 1, operation: 'growthPercent', a: 100, b: 0 }] }),
    [zero]
  ).checks,
  []
)

const rows = Array.from({ length: 15 }, (_, n) => ({ ...rate, id: String(n), stem: '练习' + n }))
const history = new Map(
  rows
    .slice(0, 14)
    .map((q, i) => [q.id, { ...newAttempt(bank.id, q, [i === 12 ? 1 : 0]), time: i }])
)
rows[13] = { ...rows[13], answer: 0 }
const review = reviewGroups(rows, history)
assert.equal(review.answered, 13)
assert.equal(review.wrong, 12)
assert.deepEqual(
  review.groups.map((group) => group.map((q) => q.number)),
  [
    [12, 11, 10, 9, 8, 7],
    [6, 5, 4, 3, 2, 1],
  ]
)
const key = (items, locale = 'zh-CN') => coachCacheKey(bank, 'question', items, locale)
assert.notDeepEqual(key([single]), key([single], 'en-US'))
assert.notDeepEqual(key([single]), key([{ ...single, attempt: newAttempt(bank.id, rate, [1]) }]))
assert.notDeepEqual(
  key([single]),
  key([{ ...single, attempt: newAttempt(bank.id, { ...rate, explanation: '题库已订正。' }, [0]) }])
)

const signal = new AbortController().signal
const model = {
  apiKey: 'fixture',
  chatModel: 'deepseek-flash',
  provider: { baseUrl: __API_ORIGIN__, model: 'fixture-tutor' },
  signal,
}
let requests = []
let output = '用去年的80件作分母。'
let finish = 'stop'
globalThis.fetch = async (url, init) => {
  assert.equal(url, __API_ORIGIN__ + '/chat/completions')
  const body = JSON.parse(init.body)
  const payload = JSON.parse(body.messages.at(-1).content)
  requests.push({ system: body.messages[0].content, payload })
  const isWriting = Object.hasOwn(payload, 'language')
  const chunk = {
    choices: [
      {
        delta: { content: isWriting ? output : JSON.stringify(plan) },
        finish_reason: isWriting ? finish : 'stop',
      },
    ],
  }
  return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}
let phase = false
let streamed
const call = (target = items, active = model) =>
  explainExam(
    active,
    bank,
    target.length > 1 ? 'review' : 'question',
    target,
    'zh-CN',
    () => {
      phase = true
    },
    (text) => {
      streamed = text
    }
  )
const result = await call()
assert.equal(requests.length, 2)
assert.deepEqual(Object.keys(requests[0].payload.questions[0]), ['number', 'stem', 'options'])
assert.deepEqual(requests[1].payload.questions, coachEvidence(items))
assert.match(requests[1].payload.reviewGuide, /证据/)
assert.match(requests[1].system, /at least two/)
assert.equal(phase, true)
assert.equal(streamed, result.text)
assert.deepEqual(result, { text: output, model: 'fixture-tutor', checks: tools.checks })
finish = 'length'
await assert.rejects(call([single]))
finish = 'stop'
output = ''
await assert.rejects(call([single]))
requests = []
await assert.rejects(call([single], { ...model, signal: AbortSignal.abort() }))
assert.equal(requests.length, 0)
await assert.rejects(call([{ ...single, question: { ...rate, stem: '长'.repeat(60001) } }]))
assert.equal(requests.length, 0)
let nativeCalls = 0
globalThis.fetch = async (url, init) => {
  assert.equal(url, __API_ORIGIN__ + '/anthropic/v1/messages')
  const body = JSON.parse(init.body)
  assert.equal(body.model, 'deepseek-flash')
  assert.equal(body.thinking.type, 'enabled')
  const text = ++nativeCalls === 1 ? JSON.stringify(plan) : '先核对基期。'
  const events = [
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'thinking', thinking: 'hidden reasoning' },
    },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' },
  ]
  return new Response(
    events
      .map((event) => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
      .join(''),
    { headers: { 'Content-Type': 'text/event-stream' } }
  )
}
const native = await call([single], { ...model, provider: null, thinking: true })
assert.equal(nativeCalls, 2)
assert.equal(native.text, '先核对基期。')
assert.equal(native.model, 'deepseek-flash')
console.log(
  'PASS independent reading, per-choice evidence, validated calculation and methods, scoped review, cache identities, streaming, limits and cancellation'
)
