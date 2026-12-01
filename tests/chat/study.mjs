import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'

// Run on Node 24 with --experimental-transform-types.
const source = new URL('../../src/', import.meta.url).href
registerHooks({
  resolve(specifier, context, nextResolve) {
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
const oldReply = { ...feedback, studyAction: undefined }
assert.equal(studyPhase([oldReply], track), 'guided')
const dialogue = { ...feedback, studyTrack: 'english', studyAction: 'dialogue' }
assert.equal(typedStudyAction([dialogue], 'english'), 'dialogue-reply')
assert.equal(studyPhase([dialogue], track), 'start')
console.log('PASS study shortcuts, draft retention, attempt feedback, reply versions, and history round-trip')
