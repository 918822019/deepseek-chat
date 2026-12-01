import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'

// Run on Node 24 with --experimental-transform-types.
const source = new URL('../../src/', import.meta.url).href
const storeModule = source + 'services/chat/store.ts'
const dbFixture =
  'data:text/javascript,' +
  encodeURIComponent(
    'export async function saveSession(session) { globalThis.savedOverviewChats.push(structuredClone(session)) }'
  )
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === storeModule && specifier === './db.js') {
      return nextResolve(dbFixture, context)
    }
    if (
      context.parentURL?.startsWith(source) &&
      specifier.startsWith('.') &&
      specifier.endsWith('.js')
    ) {
      const candidate = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
      if (existsSync(candidate)) {
        return nextResolve(candidate.href, context)
      }
    }
    return nextResolve(specifier, context)
  },
})

globalThis.__API_ORIGIN__ = 'https://api.example.invalid'
globalThis.__NVIDIA_RELAY_BASE_URL__ = '/relay/nvidia/v1'
globalThis.window = {}
globalThis.location = {
  protocol: 'https:',
  hostname: 'app.example.invalid',
  origin: 'https://app.example.invalid',
}
globalThis.localStorage = { getItem: () => null }

const { generateChatOverview, overviewTranscript, parseChatOverview } =
  await import('../../src/services/chat/sessionOverview.ts')
const { overviewSearchSourceCount, sessionDisplayTitle } =
  await import('../../src/services/chat/sessionTitle.ts')
const { toSessionSummary } = await import('../../src/services/chat/types.ts')

const question = { id: 'first', role: 'user', content: 'Excel 怎样导入 Power BI？', files: [] }
const answer = (id, status, text) => ({
  id,
  role: 'assistant',
  status,
  blocks: [
    { type: 'thinking', thinking: 'private reasoning' },
    { type: 'text', text: 'error template', isTemplate: true },
    ...(text ? [{ type: 'text', text }] : []),
  ],
})
const chat = (messages, other) => ({
  id: 'chat',
  title: '',
  topicTitle: question.content,
  createdAt: 1,
  updatedAt: 2,
  messages,
  ...other,
})
const good = answer('good', 'done', '通过获取数据加载工作簿，可先在 Power Query 转换。')
const failed = answer('failed', 'error', '')
const finished = overviewTranscript(chat([question, good]))
const interrupted = overviewTranscript(chat([question, failed]))
assert.deepEqual(finished[0], interrupted[0])
assert.equal(finished[1].text, good.blocks.at(-1).text)
assert.deepEqual(interrupted[1], { role: 'assistant', status: 'error', text: '' })
assert.doesNotMatch(JSON.stringify(finished), /private reasoning|error template/)

const selected = chat(
  [
    {
      ...question,
      selectedChildId: 'good',
      files: [{ name: 'budget.xlsx', serverId: 'server-file' }],
    },
    failed,
    good,
  ],
  { rootMessageId: 'first' }
)
assert.deepEqual(overviewTranscript(selected), [
  { ...finished[0], files: ['budget.xlsx'] },
  finished[1],
])
assert.doesNotMatch(JSON.stringify(overviewTranscript(selected)), /server-file/)
assert.equal(overviewSearchSourceCount(selected), null)
const searched = {
  ...good,
  pluginResearch: { sources: Array.from({ length: 4 }, (_, i) => ({ title: 'Source ' + i })) },
}
assert.equal(overviewSearchSourceCount(chat([question, searched])), 4)
const long = chat([
  question,
  ...Array.from({ length: 24 }, (_, i) => answer('a' + i, 'done', '文'.repeat(4000))),
])
const limited = overviewTranscript(long)
assert.equal(limited.length, 13)
assert.equal(limited[0].text, question.content)
assert.ok(limited.slice(1).every((reply) => Array.from(reply.text).length <= 16000 / 13))

const result = {
  title: 'Power Query 转换 Excel',
  summary: ['选中工作簿后可直接加载。', '也可以先转换再导入。'],
}
const encoded = JSON.stringify(result)
const fence = String.fromCharCode(96).repeat(3)
assert.deepEqual(parseChatOverview(fence + 'json\r\n' + encoded + '\r\n' + fence), {
  title: result.title,
  sentences: result.summary,
})
assert.throws(() => parseChatOverview('{"title": "未完成", "summary": ["重复", "重复"]}'))
assert.throws(() => parseChatOverview('The overview is incomplete'))
const metadata = { ...chat([]), overview: parseChatOverview(encoded) }
assert.equal(sessionDisplayTitle(toSessionSummary(metadata)), result.title)
assert.equal(sessionDisplayTitle({ ...metadata, title: '我命名的对话' }), '我命名的对话')

const model = {
  baseUrl: 'https://selected-provider.example.invalid/v1',
  model: 'user-selected-chat-model',
}
const requests = []
const responseStream = (text) => {
  const event = (delta, finish_reason = null) =>
    'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n'
  return new Response(
    event({ reasoning_content: 'Internal only' }) +
      event({ content: text.slice(0, 23) }) +
      event({ content: text.slice(23) }, 'stop') +
      'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }
  )
}
globalThis.fetch = async (url, init) => {
  requests.push({ url, init })
  return responseStream(encoded)
}
const overview = await generateChatOverview(
  finished,
  {
    apiKey: 'fixture-key',
    provider: model,
    chatModel: 'deepseek-flash',
    signal: new AbortController().signal,
  },
  'zh-CN'
)
assert.equal(requests.length, 1)
const sent = JSON.parse(requests[0].init.body)
assert.equal(requests[0].url, model.baseUrl + '/chat/completions')
assert.equal(sent.model, model.model)
assert.deepEqual(JSON.parse(sent.messages[1].content), { transcript: finished })
assert.equal(sent.tools, undefined)
assert.deepEqual(overview, { title: result.title, sentences: result.summary })

globalThis.savedOverviewChats = []
globalThis.document = { visibilityState: 'hidden' }
globalThis.cancelAnimationFrame = () => {}
const { useSettings } = await import('../../src/services/settings.ts')
const { setDraftText } = await import('../../src/services/chat/drafts.ts')
const { selectSession, sendMessage, useChatStore } =
  await import('../../src/services/chat/store.ts')
useSettings.setState({
  provider: 'custom',
  apiKey: 'fixture-key',
  providerBaseUrl: model.baseUrl,
  providerModel: model.model,
})
useChatStore.setState({ ready: true })
const reply = good.blocks.at(-1).text
const chatBodies = []
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  chatBodies.push(body)
  return responseStream(chatBodies.length === 1 ? reply : encoded)
}
const overviewReady = new Promise((resolve, reject) => {
  const watchdog = setTimeout(() => {
    unsubscribe()
    reject(new Error('Completed reply did not produce an overview'))
  }, 2000)
  const unsubscribe = useChatStore.subscribe((state) => {
    const saved = state.sessions[0]?.overview
    if (saved) {
      clearTimeout(watchdog)
      unsubscribe()
      resolve(saved)
    }
  })
})
setDraftText(null, question.content)
assert.equal(sendMessage(null), true)
assert.deepEqual(await overviewReady, { ...overview, searchSourceCount: null })
assert.deepEqual(
  chatBodies.map((body) => body.model),
  [model.model, model.model]
)
const automaticTranscript = JSON.parse(chatBodies[1].messages[1].content).transcript
assert.deepEqual(automaticTranscript, finished)
assert.deepEqual(globalThis.savedOverviewChats.at(-1).overview, {
  ...overview,
  searchSourceCount: null,
})
const { searchChatHistory } = await import('../../src/services/chat/historySearch.ts')
const overviewMatches = await searchChatHistory(
  useChatStore.getState().sessions,
  result.title,
  'New chat',
  new AbortController().signal
)
assert.equal(overviewMatches.results[0].role, 'title')
assert.equal(overviewMatches.results[0].title, result.title)

const branched = chat(
  [
    { ...question, parentId: null, selectedChildId: good.id },
    { ...good, parentId: question.id },
    { ...failed, parentId: question.id },
  ],
  { overview, rootMessageId: question.id }
)
useChatStore.setState({
  sessions: [toSessionSummary(branched)],
  sessionCache: { [branched.id]: branched },
})
selectSession(branched.id, failed.id)
assert.deepEqual(useChatStore.getState().messageToReveal, { id: failed.id, ready: true })
assert.equal(useChatStore.getState().sessions[0].overview, undefined)
console.log('PASS model overviews, conversation titles, and history search across reply branches')
