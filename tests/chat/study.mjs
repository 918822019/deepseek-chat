import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'

// Run on Node 24 with --experimental-transform-types.
const source = new URL('../../src/', import.meta.url).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === source + 'services/chat/dailyReport.ts' && specifier === '../civilService/practiceReport.js') {
      return nextResolve('data:text/javascript,export async function loadBankReport() { return [] }', context)
    }
    if (context.parentURL === source + 'services/chat/store.ts' && specifier === './db.js') {
      return nextResolve('data:text/javascript,export async function saveSession() {}', context)
    }
    if (context.parentURL?.startsWith(source) && specifier.startsWith('.') && specifier.endsWith('.js')) {
      const candidate = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
      if (existsSync(candidate)) {
        return nextResolve(candidate.href, context)
      }
    }
    return nextResolve(specifier, context)
  },
})

globalThis.__API_ORIGIN__ = 'https://fixture.example.invalid'
globalThis.__NVIDIA_RELAY_BASE_URL__ = '/proxy/nvidia/v1'
globalThis.window = {}
globalThis.location = { protocol: 'https:', origin: __API_ORIGIN__, hostname: 'fixture.example.invalid' }
globalThis.document = { visibilityState: 'hidden' }
globalThis.cancelAnimationFrame = () => {}
const local = new Map()
globalThis.localStorage = {
  getItem: (key) => local.get(key) ?? null,
  setItem: (key, value) => local.set(key, value),
}

const { useChatStore, sendMessage, setStudyTrack, regenerateReply, selectMessageVersion } =
  await import('../../src/services/chat/store.ts')
const { getDraft, setDraftText } = await import('../../src/services/chat/drafts.ts')
const { getVisibleMessages } = await import('../../src/services/chat/branches.ts')
const { studyPhase, typedStudyAction } = await import('../../src/services/chat/study.ts')
const { reasoningPreferenceKey } = await import('../../src/services/api/modelCapabilities.ts')
const { setReasoningEffort, useSettings } = await import('../../src/services/settings.ts')
const { toSessionFile } = await import('../../src/services/chat/history/toArchive.ts')
const { readSessionFile } = await import('../../src/services/chat/history/schema.ts')
const { toLocalSession } = await import('../../src/services/chat/history/toLocal.ts')

const model = 'nvidia/nemotron-3-ultra-550b-a55b'
const key = reasoningPreferenceKey('nvidia', model)
useSettings.setState({ provider: 'nvidia', providerModel: model, apiKey: 'fixture' })
setReasoningEffort(key, 'medium')
assert.equal(JSON.parse(local.get('chat-demo:reasoning-by-model'))[key], 'medium')
useChatStore.setState({ ready: true })

const track = 'civil-service'
const requests = []
let answer = '某校学生从 100 人增加到 120 人，增长率是多少？'
let finish = 'stop'
globalThis.fetch = async (url, init) => {
  const request = JSON.parse(init.body)
  if (!request.model && !request.messages) {
    return Response.json({ error: { message: 'A model is required' } }, { status: 400 })
  }
  const user = request.messages.at(-1)
  const overview = user.content.startsWith('{"transcript":')
  if (!overview) {
    requests.push({ ...request, url })
  }
  const content = overview ? '{"title":"行测增长率","summary":["练习增长率的计算。"]}' : answer
  const choice = { delta: { content }, finish_reason: overview ? 'stop' : finish }
  return new Response('data: ' + JSON.stringify({ choices: [choice] }) + '\n\ndata: [DONE]\n\n')
}

const current = () =>
  useChatStore.getState().sessionCache[useChatStore.getState().activeId]
const path = () => getVisibleMessages(current())
const phase = () => studyPhase(path(), track)
const settled = () =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      unsubscribe()
      reject(new Error('Study reply did not settle'))
    }, 2000)
    const unsubscribe = useChatStore.subscribe((state) => {
      if (!Object.hasOwn(state.streaming, state.activeId)) {
        clearTimeout(timeout)
        unsubscribe()
        resolve()
      }
    })
  })

setStudyTrack(null, track)
const exercise = { track, action: 'exercise', text: '出一道增长率练习题。' }
setDraftText(null, '尚未发送的草稿')
assert.equal(sendMessage(null, exercise), false)
assert.equal(getDraft(null).text, '尚未发送的草稿')
const goal = '练习行测中的增长率。'
setDraftText(null, goal)
assert.equal(sendMessage(null, { track, action: 'exercise' }), true)
await settled()
const id = current().id
assert.equal(phase(), 'question')
assert.equal(current().studyTrack, track)
assert.equal(path().at(-1).reasoningEffort, 'medium')
assert.deepEqual(requests[0].chat_template_kwargs, { enable_thinking: true, medium_effort: true })
assert.equal(requests[0].url, 'https://integrate.api.nvidia.com/v1/chat/completions')
assert.match(requests[0].messages[0].content, /本轮只出一道可独立作答的题/)
assert.ok(requests[0].messages.at(-1).content.endsWith(goal))
assert.equal(getDraft(null).text, '')

const draft = '比原来多了 20 人，增长率是 20%。'
setDraftText(id, draft)
setReasoningEffort(key, 'none')
answer = '把新增人数除以变动前的人数。'
assert.equal(sendMessage(id, { track, action: 'hint', text: '给我一个提示。' }), true)
await settled()
assert.equal(getDraft(id).text, draft)
assert.equal(phase(), 'question')
assert.match(requests[1].messages[0].content, /只给当前题的一条可执行线索/)
assert.ok(requests[1].messages.every((message) => !message.content.includes(draft)))
assert.deepEqual(requests[1].chat_template_kwargs, { enable_thinking: false })

answer = '这个分母'
finish = null
assert.equal(sendMessage(id), true)
await settled()
const interrupted = path().at(-1)
assert.equal(interrupted.studyAction, 'attempt')
assert.equal(interrupted.status, 'error')
assert.equal(phase(), 'question')
assert.equal(getDraft(id).text, '')

answer = '20% 正确。你的分母选的是原人数 100，计算式为 (120 - 100) / 100。'
finish = 'stop'
setStudyTrack(id, 'english')
regenerateReply(id, interrupted.id)
await settled()
setStudyTrack(id, track)
const feedback = path().at(-1)
assert.equal(feedback.studyTrack, track)
assert.equal(feedback.studyAction, 'attempt')
assert.equal(phase(), 'feedback')
assert.match(requests[3].messages[0].content, /引用其答案里的具体词句或步骤/)
selectMessageVersion(id, interrupted.id)
assert.equal(phase(), 'question')
selectMessageVersion(id, feedback.id)
assert.equal(phase(), 'feedback')

const archive = JSON.parse(JSON.stringify(toSessionFile(current(), () => null)))
const imported = getVisibleMessages(toLocalSession(readSessionFile(archive)).session)
assert.equal(studyPhase(imported, track), 'feedback')
assert.equal(imported.at(-1).reasoningEffort, 'none')
assert.equal(imported.at(-1).model, model)
assert.equal(imported.at(-1).provider, 'nvidia')
const oldReply = { ...feedback, studyAction: undefined }
assert.equal(studyPhase([oldReply], track), 'guided')
const dialogue = { ...feedback, studyTrack: 'english', studyAction: 'dialogue' }
assert.equal(typedStudyAction([dialogue], 'english'), 'dialogue-reply')
assert.equal(studyPhase([dialogue], track), 'start')
console.log('PASS study shortcuts, draft retention, attempt feedback, reply versions, and history round-trip')

const { sessionReportEntries, loadDailyReport } = await import('../../src/services/chat/dailyReport.ts')
const { mockScore } = await import('../../src/services/chat/mockExam.ts')
const { formatDate } = await import('../../src/utils/format.ts')
answer = '【模拟卷】资料推理练习卷\n第 1 题：哪一项推断成立？'
assert.equal(sendMessage(id, { track, action: 'mock-exam', text: '给我一份行测模拟卷。' }), true)
await settled()
assert.equal(phase(), 'mock')
assert.match(requests.at(-1).messages[0].content, /每题20分/)
answer = '先比较两组条件。'
assert.ok(sendMessage(id, { track, action: 'hint', text: '我需要提示' }))
await settled()
assert.equal(phase(), 'mock')
setDraftText(id, '交卷：1A 2B 3C 4D 5A')
answer = '核对完毕。\n**【模考成绩】** 80 / 100'
assert.ok(sendMessage(id))
await settled()
assert.equal(path().at(-1).studyAction, 'mock-grade')
assert.equal(phase(), 'feedback')
assert.deepEqual(mockScore('【模考成绩】0/100'), { earned: 0, total: 100 })
assert.equal(mockScore('【模考成绩】101/100'), null)
assert.equal(mockScore('增长率 80/100'), null)
const today = formatDate(Date.now())
const snapshot = await loadDailyReport(today, new AbortController().signal)
const paper = snapshot.entries.find((entry) => entry.kind === 'paper')
assert.equal(paper.title, '资料推理练习卷')
assert.deepEqual(paper.score, { earned: 80, total: 100 })
assert.equal(paper.turns.at(-1).learner, '交卷：1A 2B 3C 4D 5A')

// A question on the previous locally observed day is context for today's submission.
const persisted = toLocalSession(readSessionFile(JSON.parse(JSON.stringify(toSessionFile(current(), () => null))))).session
const across = getVisibleMessages(persisted).slice(-6).map((m, i) => ({
  ...m, createdAt: new Date(2026, 2, i < 4 ? 9 : 10, i < 4 ? 23 : 0, 15).getTime(),
}))
const mixed = { ...persisted, rootMessageId: undefined, studyTrack: 'english', messages: [
  ...across,
  { ...across[4], id: 'english-question', content: 'private English topic' },
  { ...across[5], id: 'english-reply', studyTrack: 'english', blocks: [{ type: 'text', text: 'private English reply' }] },
  { ...across[4], id: 'old-question', content: 'private untagged topic' },
  { ...across[5], id: 'old-reply', studyTrack: undefined, blocks: [{ type: 'text', text: 'private untagged reply' }] },
] }
assert.equal(sessionReportEntries(mixed, '2026-03-09')[0].score, null)
const nextDay = sessionReportEntries(mixed, '2026-03-10')
assert.equal(nextDay.length, 1)
assert.equal(nextDay[0].turns.length, 1)
assert.match(nextDay[0].question, /哪一项推断成立/)
assert.doesNotMatch(JSON.stringify(nextDay), /private|我需要提示/)
assert.deepEqual(nextDay[0].score, { earned: 80, total: 100 })
const reviewDate = new Date(2026, 2, 11, 9).getTime()
const reviewed = { ...mixed, messages: [...across,
  { ...across[4], createdAt: reviewDate, content: '复盘这份试卷。' },
  { ...across[5], createdAt: reviewDate, studyAction: 'review',
    blocks: [{ type: 'text', text: '【模拟卷】资料推理练习卷\n再核对第二题的条件。' }] },
] }
assert.deepEqual(sessionReportEntries(reviewed, '2026-03-11')[0].score, { earned: 80, total: 100 })
assert.deepEqual(sessionReportEntries(mixed, '2026-03-11'), [])
console.log('PASS civil mock grading, archived results, daily boundaries, and track isolation')
