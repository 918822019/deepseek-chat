import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'

const src = new URL('../../src/', import.meta.url).href
registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.startsWith(src) && name.startsWith('.') && name.endsWith('.js')) {
    const path = new URL(name.slice(0, -3) + '.ts', ctx.parentURL)
    if (existsSync(path)) return next(path.href, ctx)
  }
  return next(name, ctx)
} })

globalThis.__API_ORIGIN__ = 'https://fixture.invalid'
globalThis.__NVIDIA_RELAY_BASE_URL__ = '/proxy/nvidia/v1'
globalThis.location = { origin: __API_ORIGIN__, protocol: 'https:', hostname: 'fixture.invalid' }
globalThis.window = {}
const storage = new Map([['chat-demo:thinking', 'false']])
globalThis.localStorage = {
  getItem: (k) => storage.get(k) ?? null,
  setItem: (k, v) => storage.set(k, v),
  removeItem: (k) => storage.delete(k),
}
const { reasoningPreferenceKey: key, modelCapabilities, reasoningForRequest } = await import('../../src/services/api/modelCapabilities.ts')
const { streamMessage, verifyApiKey } = await import('../../src/services/api/client.ts')
const { taskModelText } = await import('../../src/services/tasks/generate.ts')
const { rememberCatalogEfforts } = await import('../../src/services/api/reasoningCatalog.ts')
const { resolveProvider } = await import('../../src/services/api/providers.ts')
const { archiveReasoning } = await import('../../src/services/chat/history/toArchive.ts')
const { readSessionFile } = await import('../../src/services/chat/history/schema.ts')
const { useSettings, setReasoningEffort, selectedReasoning } = await import('../../src/services/settings.ts')
const control = (provider, model, address = '') => modelCapabilities(provider, model, address).reasoning
const nv = 'https://integrate.api.nvidia.com/v1'
const ms = 'https://api-inference.modelscope.cn/v1'
const remote = 'https://gateway.invalid/v1'
const think = (value, rest = {}) => ({ chat_template_kwargs: { enable_thinking: value, ...rest } })
const nested = (level) => ({ chat_template_kwargs: { reasoning_effort: level } })
const flat = (level) => ({ reasoning_effort: level })
const request = { model: 'deepseek-flash', system: '', messages: [{ role: 'user', content: 'fixture' }],
  tools: [], safety_check: { level: 'high' }, thinking: { type: 'enabled' } }
const fixture = 'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
let body
globalThis.fetch = async (url, init) => {
  body = JSON.parse(init.body)
  return new Response(url.endsWith('/messages') ? 'event: message_stop\ndata: {"type":"message_stop"}\n\n' : fixture,
    { headers: { 'Content-Type': 'text/event-stream' } })
}
let requests = 0
async function check(provider, model, address, preference, expected) {
  const cap = control(provider, model, address)
  const chosen = reasoningForRequest(cap, preference)
  const native = provider === 'deepseek'
  const data = { ...request, model: native ? model : request.model, thinking: { type: chosen.thinking ? 'enabled' : 'disabled' } }
  // Older callers may supply extra fields. Neither wire format should forward a total output cap.
  const stale = { ...data, max_tokens: 64, max_completion_tokens: 65, max_output_tokens: 66 }
  const events = await Array.fromAsync(streamMessage('fake-key', stale, new AbortController().signal, {
    provider: resolveProvider(provider, { baseUrl: address, model }), requireComplete: true,
    // Exercise validation at the transport boundary, including stale or corrupt settings.
    reasoningEffort: preference,
  }))
  assert.equal(events.at(-1).type, 'message_stop')
  const { model: sentModel, messages, stream, tools, system, safety_check, ...fields } = body
  assert.equal(sentModel, model)
  assert.equal(stream, true)
  assert.deepEqual(fields, expected, JSON.stringify([provider, model, preference]))
  requests++
}
const five = ['low','medium','high','xhigh','max']
const three = ['low','medium','high']
const ns = [
  ['bigcode/starcoder2-15b', [], null],
  ['google/gemma-3-12b-it', [], null],
  ['google/gemma-3-4b-it', [], null],
  ['nvidia/cosmos-reason2-8b', [], null],
  ['stepfun-ai/step-5-preview', three, nested],
  ['minimaxai/minimax-m3.1-flash', five, nested],
  ['thinkingmachines/inkling-2-small', five, flat],
  ['z-ai/glm-5.3-flash', ['low','high','max'], flat],
  ['moonshotai/kimi-k3.1-pro', ['low','high','max'], flat],
  ['mistralai/mistral-large-4-1t-a52b', three, flat],
  ['nvidia/nemotron-3-ultra-550b-a55b', ['none','medium','high'], (v) => think(v !== 'none',v === 'medium' ? { medium_effort: true } : {})],
  ['nvidia/nemotron-3.5-super-vl-120b-a12b', ['none','low','high'], (v) => think(v !== 'none',v === 'low' ? { low_effort: true } : {})],
  ...['nvidia/nemotron-3.5-bolt-e4b','poolside/laguna-xs-2.1'].map(id => [id, ['none','on'], v => think(v === 'on')]),
  ...['nvidia/nemotron-3.5-lightning-30b-a3b','nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'].map(id => [id,['none','on'],
    v => typeof v === 'number' ? { ...think(true), reasoning_budget: v } : think(v !== 'none')]),
]
for (const [id, options, encode] of ns) {
  const cap = control('nvidia', id, nv)
  assert.deepEqual(cap.levels ?? [], options)
  await check('nvidia', id, nv, undefined, {})
  for (const v of options) await check('nvidia', id, nv, v, encode(v))
  await check('nvidia', id, nv, 'unsupported', {})
  if (cap.kind === 'number') {
    for (const v of [-1,0,1,4096,17041,32768]) await check('nvidia', id, nv, v, encode(v))
    for (const v of [-2,32769,0.5,'1234']) await check('nvidia', id, nv, v, {})
  }
}
for (const model of ['deepseek-flash','deepseek-v4-pro']) {
  assert.deepEqual(control('deepseek', model).levels, ['none','low','high','max'])
  for (const v of [undefined,'none','low','high','max','xhigh',20]) {
    const valid = ['low','high','max'].includes(v)
    await check('deepseek', model, '', v, { thinking: { type: v === 'none' ? 'disabled' : 'enabled' }, ...(valid && { output_config: { effort: v } }) })
  }
}

// A previously saved Off setting must not emit a value rejected by the live NIM.
const large4 = 'mistralai/mistral-large-4-1t-a52b'
assert.deepEqual(reasoningForRequest(control('nvidia', large4, nv), 'none'), {thinking:true,reasoningEffort:undefined})
await check('nvidia', large4, nv, 'none', {})
const msCases = [
  ['deepseek-ai/DeepSeek-V4.1-Flash', 'none', {chat_template_kwargs:{thinking:false}}],
  ...['deepseek-ai/DeepSeek-V4.1-Flash', 'deepseek-ai/DeepSeek-V4.1-Flash-1017'].flatMap(id =>
    [0,1,37,100,101,-1,0.5].map(v => [id,v,Number.isInteger(v) && v >= 1 && v <= 100 ? {chat_template_kwargs:{thinking:true,reasoning_effort:v}} : {}])),
  ['deepseek-ai/DeepSeek-V4-Pro','low',{}],
  ['deepseek-ai/DeepSeek-V4-Pro-0813','low',{chat_template_kwargs:{thinking:true,reasoning_effort:'low'}}],
  ['Qwen/Qwen3.5-27B','none',think(false)],
  ['Qwen/Qwen3.8-27B','xhigh',flat('xhigh')],
  ['Qwen/Qwen3.8-27B','none',think(false)],
  ['Qwen/Qwen3.8-Flash-Next','high',{}],
  ['Qwen/Qwen4-35B-A3B','none',nested('off')],
  ['moonshotai/Kimi-K3.1-Pro','max',flat('max')],
  ['MiniMax/MiniMax-M3','adaptive',{chat_template_kwargs:{thinking_mode:'adaptive'}}],
  ['MiniMax/MiniMax-M3','none',{chat_template_kwargs:{thinking_mode:'disabled'}}],
  ['nex-agi/Nex-N2.5-Pro','medium',flat('medium')],
  ['stepfun-ai/Step-3.7-Flash','medium',nested('medium')],
  ['ZhipuAI/GLM-5.2','high',think(true,{reasoning_effort:'high'})],
  ['ZhipuAI/GLM-5.2','none',think(false)],
  ['PaddlePaddle/ERNIE-4.5-VL-28B-A3B-PT','on',{metadata:{enable_thinking:true}}],
]
for (const [id, value, want] of msCases) await check('modelscope', id, ms, value, want)
await check('custom','deepseek-flash','https://api.deepseek.com/v1','low',{thinking:{type:'enabled'},reasoning_effort:'low'})

const id = 'z-ai/glm-5.3-flash'
assert.equal(control('nvidia', id, remote).kind, 'provider')
assert.equal(control('custom', id, remote).kind, 'provider')
await check('nvidia', id, remote, 'max', {})
rememberCatalogEfforts('custom', remote, {data:[{id,effort:{supported_levels:['low','high','extended',{},null,'bad field','high']}}]})
assert.deepEqual(control('custom', id, remote).levels, ['low','high','extended'])
await check('custom', id, remote, 'extended', flat('extended'))
await check('custom', id, remote, 'max', {})
await check('custom', id, remote + '/other', 'high', {})
rememberCatalogEfforts('custom', remote, {data:[{id}]})
await check('custom', id, remote, 'extended', {})

const old = 'nvidia/nemotron-3.5-lightning-30b-a3b'
assert.equal(useSettings.getState().reasoningByModel[key('nvidia',old)], 'none')
assert.equal(useSettings.getState().reasoningByModel[key('deepseek','deepseek-flash')], 'none')
assert.equal(useSettings.getState().reasoningByModel[key('nvidia',id)], undefined)
setReasoningEffort(key('nvidia',old),17041)
setReasoningEffort(key('nvidia',id),'high')
setReasoningEffort(key('deepseek','deepseek-flash'), undefined)
const { useSettings: restored } = await import('../../src/services/settings.ts?reload')
const restoredState = {...restored.getState(),provider:'nvidia',providerBaseUrl:nv}
assert.equal(selectedReasoning(restoredState,old).reasoningEffort,17041)
assert.equal(selectedReasoning(restoredState,id).reasoningEffort,'high')
assert.equal(restoredState.reasoningByModel[key('deepseek','deepseek-flash')],undefined)
assert.notEqual(key('nvidia',old,remote), key('nvidia',old,nv))
assert.equal(key('nvidia',old,nv), key('nvidia',old,'/proxy/nvidia/v1/'))
for (const relay of ['https://deepseek-nim.cipherchat1.dpdns.org/v1', 'https://deepseek-chat.cipherchat1.dpdns.org/proxy/nvidia/v1']) {
  await check('nvidia', old, relay, 123, {...think(true),reasoning_budget:123})
  assert.equal(key('nvidia',old,nv), key('nvidia',old,relay))
}
rememberCatalogEfforts('nvidia', '', {data:[{id,effort:{supported_levels:['low','high','max','extended']}}]})
await check('nvidia',id,nv,'extended',flat('extended'))
rememberCatalogEfforts('nvidia','',{data:[]})
const date = '2026-01-01T00:00:00Z'
const archive = (value) => readSessionFile({id:'a',title:null,current_message_id:1,inserted_at:date,updated_at:date,
  messages:[{id:1,parent_id:null,role:'ASSISTANT',status:'FINISHED',thinking_enabled:true,reasoning_effort:value,
    search_enabled:false,accumulated_token_usage:0,inserted_at:date,fragments:[]}]})
for (const v of [undefined,'none','xhigh',-1,0,37,32768]) assert.equal(archive(v).messages[0].reasoning_effort,v)
for (const v of ['none','low','medium','high','max']) assert.deepEqual(archiveReasoning(v), {reasoning_effort:v})
for (const v of ['on','xhigh',-1,0,37,32768]) {
  assert.deepEqual(archiveReasoning(v), {reasoning_setting:v})
  const history = archive(undefined)
  const restored = readSessionFile({...history,messages:[{...history.messages[0],...archiveReasoning(v)}]})
  assert.equal(restored.messages[0].reasoning_setting,v)
}
for (const v of [true,{},-2,32769,1.5]) assert.throws(() => archive(v))
// The task transport and the non-streaming settings probe have separate request builders.
const signal = AbortSignal.timeout(5000)
const taskModel = {
  apiKey: 'fake-key', signal, chatModel: 'deepseek-flash', thinking: true, reasoningEffort: 17041,
  provider: resolveProvider('nvidia', { baseUrl: nv, model: old }),
}
assert.equal(await taskModelText(taskModel, { system: 'summary', input: { text: 'fixture' } }), 'OK')
assert.deepEqual(Object.keys(body).sort(), ['chat_template_kwargs', 'messages', 'model', 'reasoning_budget', 'stream'])
assert.equal(body.reasoning_budget, 17041)

let lastUrl
globalThis.fetch = async (url, init) => {
  lastUrl = url
  body = JSON.parse(init.body)
  return Response.json({ choices: [{ message: { content: 'OK' } }] })
}
useSettings.setState({ provider: 'nvidia', providerBaseUrl: nv, providerModel: id })
assert.equal(await verifyApiKey('fake-key', signal), 'reply')
assert.equal(lastUrl, nv + '/chat/completions')
assert.deepEqual(body, { model: id, messages: [{ role: 'user', content: '回复 OK' }], stream: false })

// A provider can still report a length stop when the request did not set a limit.
globalThis.fetch = async () => new Response(fixture.replace('"stop"', '"length"'), {
  headers: { 'Content-Type': 'text/event-stream' },
})
const truncated = await Array.fromAsync(streamMessage('fake-key', request, signal, { provider: taskModel.provider }))
assert.ok(truncated.some(event => event.type === 'message_delta' && event.delta.stop_reason === 'max_tokens'))
console.log('PASS ' + requests + ' streaming request formats without output caps, task reasoning budget, connection test, upstream length stop, model preferences and history')
