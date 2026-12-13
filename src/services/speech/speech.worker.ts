/// <reference lib="webworker" />
import { env, pipeline } from '@huggingface/transformers'
import { getSpeechModelDefinition, type LocalSpeechModelId } from './modelCatalog.js'
import { loadSpeechModelAsset } from './modelStorage.js'

/**
 * 本地语音推理 Worker：只从 IndexedDB 读取用户已下载的模型文件，不访问网络。
 * ONNX Runtime 的 wasm 随应用一起发布在 ort/ 目录下，满足 script-src 'self' 的 CSP。
 */
export type SpeechWorkerRequest =
  | { type: 'init'; ortBaseUrl: string; mobile: boolean }
  | { type: 'asr'; id: number; modelId: LocalSpeechModelId; audio: Float32Array; language?: string }
  | {
      type: 'tts'
      id: number
      modelId: LocalSpeechModelId
      sentences: string[]
      voice: string
      speed: number
    }
  | { type: 'cancel'; id: number }
  | { type: 'unload'; modelId?: LocalSpeechModelId }

export type SpeechWorkerResponse =
  | { type: 'loading'; id: number }
  | { type: 'asr-result'; id: number; text: string }
  | { type: 'tts-chunk'; id: number; samples: Float32Array; sampleRate: number }
  | { type: 'done'; id: number }
  | { type: 'error'; id: number; message: string }

const FAKE_HOST = 'https://speech-local.invalid/'

let isMobileRuntime = false

env.allowLocalModels = false
env.allowRemoteModels = true
env.remoteHost = FAKE_HOST
env.useWasmCache = false
env.useBrowserCache = false
env.useCustomCache = false

const configureOnnx = (ortBaseUrl: string, mobile: boolean) => {
  isMobileRuntime = mobile
  const normalizedBase = ortBaseUrl.endsWith('/') ? ortBaseUrl : `${ortBaseUrl}/`
  const onnx = env.backends.onnx as { wasm?: Record<string, unknown> }
  if (onnx.wasm) {
    onnx.wasm.wasmPaths = {
      mjs: `${normalizedBase}ort-wasm-simd-threaded.mjs`,
      wasm: `${normalizedBase}ort-wasm-simd-threaded.wasm`,
    }
    // 页面未开启跨源隔离，无法使用 SharedArrayBuffer 多线程
    onnx.wasm.numThreads = 1
    onnx.wasm.proxy = false
  }
}

const localRepoId = (modelId: LocalSpeechModelId): string => `local/${modelId}`

const voiceBaseUrl = (modelId: LocalSpeechModelId): string =>
  `${FAKE_HOST}${localRepoId(modelId)}/resolve/main/voices`

const nativeFetch = self.fetch.bind(self)
self.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.startsWith(FAKE_HOST)) {
    const match = /^local\/([^/]+)\/resolve\/main\/(.+)$/.exec(url.slice(FAKE_HOST.length))
    if (!match) {
      return new Response(null, { status: 404, statusText: 'Not Found' })
    }
    const [, rawModelId, rawPath] = match
    const asset = await loadSpeechModelAsset(
      decodeURIComponent(rawModelId),
      decodeURIComponent(rawPath)
    )
    if (!asset) {
      return new Response(null, { status: 404, statusText: 'Not Found' })
    }
    return new Response(asset.blob, {
      status: 200,
      headers: {
        'Content-Type': asset.contentType || 'application/octet-stream',
        'Content-Length': String(asset.size),
      },
    })
  }
  return nativeFetch(input, init)
}) as typeof fetch

type Disposable = { dispose?: () => Promise<void> }
type AsrPipe = Disposable &
  ((
    audio: Float32Array,
    options: Record<string, unknown>
  ) => Promise<{ text: string } | { text: string }[]>)
type VitsPipe = Disposable &
  ((text: string) => Promise<{ audio: Float32Array; sampling_rate: number }>)
type KokoroInstance = {
  model?: Disposable
  generate: (
    text: string,
    options: { voice: string; speed: number }
  ) => Promise<{ audio: Float32Array; sampling_rate: number }>
}

let asrCache: { id: LocalSpeechModelId; pipe: AsrPipe } | null = null
let vitsCache: { id: LocalSpeechModelId; pipe: VitsPipe } | null = null
let kokoroCache: { id: LocalSpeechModelId; tts: KokoroInstance } | null = null
const cancelled = new Set<number>()
let taskQueue: Promise<void> = Promise.resolve()

const post = (message: SpeechWorkerResponse, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer })

const safeDispose = async (resource: Disposable | undefined) => {
  if (!resource?.dispose) {
    return
  }
  try {
    await resource.dispose()
  } catch {
    // 忽略卸载过程中的底层清理异常
  }
}

const disposeAsr = async () => {
  if (asrCache) {
    const prev = asrCache.pipe
    asrCache = null
    await safeDispose(prev)
  }
}

const disposeVits = async () => {
  if (vitsCache) {
    const prev = vitsCache.pipe
    vitsCache = null
    await safeDispose(prev)
  }
}

const disposeKokoro = async () => {
  if (kokoroCache) {
    const prev = kokoroCache.tts.model
    kokoroCache = null
    await safeDispose(prev)
  }
}

const unload = async (modelId?: LocalSpeechModelId) => {
  if (!modelId || asrCache?.id === modelId) {
    await disposeAsr()
  }
  if (!modelId || vitsCache?.id === modelId) {
    await disposeVits()
  }
  if (!modelId || kokoroCache?.id === modelId) {
    await disposeKokoro()
  }
}

const requireModelDef = (modelId: LocalSpeechModelId) => {
  const def = getSpeechModelDefinition(modelId)
  if (!def) {
    throw new Error('Unknown model')
  }
  return def
}

const getAsr = async (modelId: LocalSpeechModelId): Promise<AsrPipe> => {
  if (asrCache?.id === modelId) {
    return asrCache.pipe
  }
  if (isMobileRuntime) {
    await Promise.all([disposeVits(), disposeKokoro()])
  }
  await disposeAsr()
  const def = requireModelDef(modelId)
  const pipe = (await pipeline('automatic-speech-recognition', localRepoId(modelId), {
    dtype: def.dtype,
    device: 'wasm',
  })) as unknown as AsrPipe
  asrCache = { id: modelId, pipe }
  return pipe
}

const getVits = async (modelId: LocalSpeechModelId): Promise<VitsPipe> => {
  if (vitsCache?.id === modelId) {
    return vitsCache.pipe
  }
  if (isMobileRuntime) {
    await disposeAsr()
  }
  await Promise.all([disposeVits(), disposeKokoro()])
  const def = requireModelDef(modelId)
  const pipe = (await pipeline('text-to-speech', localRepoId(modelId), {
    dtype: def.dtype,
    device: 'wasm',
  })) as unknown as VitsPipe
  vitsCache = { id: modelId, pipe }
  return pipe
}

const getKokoro = async (modelId: LocalSpeechModelId): Promise<KokoroInstance> => {
  if (kokoroCache?.id === modelId) {
    return kokoroCache.tts
  }
  if (isMobileRuntime) {
    await disposeAsr()
  }
  await Promise.all([disposeVits(), disposeKokoro()])
  const def = requireModelDef(modelId)
  const { KokoroTTS } = await import('@uzen/kokoro-js')
  const tts = (await KokoroTTS.from_pretrained(localRepoId(modelId), {
    dtype: def.dtype,
    device: 'wasm',
    voicePath: voiceBaseUrl(modelId),
  })) as unknown as KokoroInstance
  kokoroCache = { id: modelId, tts }
  return tts
}

const runAsr = async (message: Extract<SpeechWorkerRequest, { type: 'asr' }>) => {
  if (cancelled.has(message.id)) {
    return
  }
  post({ type: 'loading', id: message.id })
  const pipe = await getAsr(message.modelId)
  if (cancelled.has(message.id)) {
    return
  }
  const options: Record<string, unknown> = {
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
  }
  if (message.language && message.language !== 'auto') {
    options.language = message.language
  }
  const result = await pipe(message.audio, options)
  if (cancelled.has(message.id)) {
    return
  }
  const text = Array.isArray(result) ? result.map((item) => item.text).join('') : result.text
  post({ type: 'asr-result', id: message.id, text: text.trim() })
}

const runTts = async (message: Extract<SpeechWorkerRequest, { type: 'tts' }>) => {
  if (cancelled.has(message.id)) {
    return
  }
  post({ type: 'loading', id: message.id })
  const def = requireModelDef(message.modelId)
  const kokoro = def.architecture === 'kokoro' ? await getKokoro(message.modelId) : null
  const vits = def.architecture === 'vits' ? await getVits(message.modelId) : null
  for (const sentence of message.sentences) {
    if (cancelled.has(message.id)) {
      return
    }
    const output = kokoro
      ? await kokoro.generate(sentence, { voice: message.voice, speed: message.speed })
      : vits
        ? await vits(sentence)
        : null
    if (!output) {
      throw new Error('Unsupported model')
    }
    if (cancelled.has(message.id)) {
      return
    }
    post(
      {
        type: 'tts-chunk',
        id: message.id,
        samples: output.audio,
        sampleRate: output.sampling_rate,
      },
      [output.audio.buffer]
    )
  }
}

const enqueue = (run: () => Promise<void>) => {
  taskQueue = taskQueue.then(run, run)
}

self.onmessage = (event: MessageEvent<SpeechWorkerRequest>) => {
  const message = event.data
  if (message.type === 'init') {
    configureOnnx(message.ortBaseUrl, message.mobile)
    return
  }
  if (message.type === 'cancel') {
    cancelled.add(message.id)
    return
  }
  if (message.type === 'unload') {
    enqueue(() => unload(message.modelId))
    return
  }
  enqueue(async () => {
    try {
      if (message.type === 'asr') {
        await runAsr(message)
      } else {
        await runTts(message)
      }
      if (!cancelled.has(message.id)) {
        post({ type: 'done', id: message.id })
      }
    } catch (error: unknown) {
      if (!cancelled.has(message.id)) {
        post({
          type: 'error',
          id: message.id,
          message: error instanceof Error ? error.message : String(error),
        })
      }
    } finally {
      cancelled.delete(message.id)
    }
  })
}
