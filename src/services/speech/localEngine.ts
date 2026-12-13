import type { LocalSpeechModelId } from './modelCatalog.js'
import { onSpeechModelUnloaded } from './modelManager.js'
import { isMobileSpeechPlatform, supportsLocalSpeechRuntime } from './platform.js'
import { downsampleTo16k, SAMPLE_RATE } from './recorder.js'
import type { SpeechWorkerRequest, SpeechWorkerResponse } from './speech.worker.js'

export class LocalSpeechError extends Error {
  code: 'failed' | 'unavailable'

  constructor(code: 'failed' | 'unavailable', message: string) {
    super(message)
    this.name = 'LocalSpeechError'
    this.code = code
  }
}

/** 主线程侧的本地推理入口：惰性创建 Worker，按请求 id 分发结果。 */
let worker: Worker | null = null
let nextId = 1
const handlers = new Map<number, (message: SpeechWorkerResponse) => void>()
let lifecycleBound = false

const send = (message: SpeechWorkerRequest, transfer: Transferable[] = []) =>
  getWorker().postMessage(message, transfer)

export const unloadLocalSpeechModels = (modelId?: LocalSpeechModelId) => {
  if (worker) {
    send({ type: 'unload', modelId })
  }
}

const bindMobileLifecycle = () => {
  if (lifecycleBound || typeof document === 'undefined' || !isMobileSpeechPlatform()) {
    return
  }
  lifecycleBound = true
  const releaseOnHide = () => {
    if (document.visibilityState === 'hidden' && worker && handlers.size === 0) {
      send({ type: 'unload' })
    }
  }
  document.addEventListener('visibilitychange', releaseOnHide)
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => {
      if (worker && handlers.size === 0) {
        send({ type: 'unload' })
      }
    })
  }
}

const getWorker = (): Worker => {
  if (worker) {
    return worker
  }
  if (!supportsLocalSpeechRuntime()) {
    throw new LocalSpeechError('unavailable', 'Local speech runtime is unavailable')
  }
  const created = new Worker(new URL('./speech.worker.ts', import.meta.url))
  created.onmessage = (event: MessageEvent<SpeechWorkerResponse>) =>
    handlers.get(event.data.id)?.(event.data)
  created.onerror = () => {
    const failure = { type: 'error', message: 'Worker failed' } as const
    for (const [id, handler] of handlers) {
      handler({ ...failure, id })
    }
    handlers.clear()
    created.terminate()
    worker = null
  }
  const ortBaseUrl =
    typeof document !== 'undefined'
      ? new URL('ort/', document.baseURI).href
      : new URL('ort/', location.href).href
  created.postMessage({
    type: 'init',
    ortBaseUrl,
    mobile: isMobileSpeechPlatform(),
  } satisfies SpeechWorkerRequest)
  worker = created
  bindMobileLifecycle()
  return created
}

onSpeechModelUnloaded((modelId) => {
  unloadLocalSpeechModels(modelId)
})

const readFourCC = (view: DataView, offset: number): string =>
  String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  )

/** 解析 RIFF WAV（支持扩展子块、16-bit PCM 与 32-bit float PCM、多声道混音） */
export const parseWavPcm = (
  buffer: ArrayBuffer
): { samples: Float32Array; sampleRate: number } => {
  const view = new DataView(buffer)
  if (
    view.byteLength < 44 ||
    readFourCC(view, 0) !== 'RIFF' ||
    readFourCC(view, 8) !== 'WAVE'
  ) {
    throw new LocalSpeechError('failed', 'Invalid WAV header')
  }

  let audioFormat = 1
  let channels = 1
  let sampleRate = SAMPLE_RATE
  let bitsPerSample = 16
  let foundFmt = false
  let dataOffset = -1
  let dataSize = 0

  let offset = 12
  while (offset + 8 <= view.byteLength) {
    const chunkId = readFourCC(view, offset)
    const chunkSize = view.getUint32(offset + 4, true)
    const payloadOffset = offset + 8
    if (chunkId === 'fmt ' && chunkSize >= 16 && payloadOffset + 16 <= view.byteLength) {
      audioFormat = view.getUint16(payloadOffset, true)
      channels = Math.max(1, view.getUint16(payloadOffset + 2, true))
      sampleRate = view.getUint32(payloadOffset + 4, true) || SAMPLE_RATE
      bitsPerSample = view.getUint16(payloadOffset + 14, true)
      foundFmt = true
    } else if (chunkId === 'data') {
      dataOffset = payloadOffset
      dataSize = Math.min(chunkSize, Math.max(0, view.byteLength - payloadOffset))
      break
    }
    const padded = chunkSize + (chunkSize % 2)
    const next = payloadOffset + padded
    if (next <= offset) {
      break
    }
    offset = next
  }

  if (!foundFmt || dataOffset < 0 || dataSize <= 0) {
    return { samples: new Float32Array(0), sampleRate }
  }

  const bytesPerSample = bitsPerSample >> 3
  if (bytesPerSample <= 0) {
    return { samples: new Float32Array(0), sampleRate }
  }

  const frameSize = bytesPerSample * channels
  const frameCount = Math.floor(dataSize / frameSize)
  const mono = new Float32Array(frameCount)

  for (let i = 0; i < frameCount; i++) {
    let sum = 0
    for (let ch = 0; ch < channels; ch++) {
      const sampleOffset = dataOffset + i * frameSize + ch * bytesPerSample
      if (audioFormat === 3 && bitsPerSample === 32) {
        sum += view.getFloat32(sampleOffset, true)
      } else if (audioFormat === 1 && bitsPerSample === 16) {
        sum += view.getInt16(sampleOffset, true) / 0x8000
      } else {
        throw new LocalSpeechError('failed', 'Unsupported WAV format')
      }
    }
    mono[i] = sum / channels
  }

  return { samples: mono, sampleRate }
}

/** 解析 WAV 并归一化为 16 kHz 单声道 Float32 */
export const wavToFloat32 = async (wav: Blob): Promise<Float32Array> => {
  const { samples, sampleRate } = parseWavPcm(await wav.arrayBuffer())
  if (samples.length === 0) {
    return samples
  }
  return downsampleTo16k([samples], samples.length, sampleRate)
}

export const localTranscribe = (
  modelId: LocalSpeechModelId,
  audio: Float32Array,
  language: string | undefined,
  signal: AbortSignal
): Promise<string> =>
  new Promise((resolve, reject) => {
    const id = nextId++
    const finish = () => {
      handlers.delete(id)
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      finish()
      send({ type: 'cancel', id })
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    handlers.set(id, (message) => {
      if (message.type === 'asr-result') {
        finish()
        resolve(message.text)
      } else if (message.type === 'error') {
        finish()
        reject(new LocalSpeechError('failed', message.message))
      }
    })
    try {
      send({ type: 'asr', id, modelId, audio, language }, [audio.buffer])
    } catch (error) {
      finish()
      reject(
        error instanceof LocalSpeechError
          ? error
          : new LocalSpeechError(
              'failed',
              error instanceof Error ? error.message : String(error)
            )
      )
    }
  })

export type LocalTtsChunk = { samples: Float32Array; sampleRate: number }

/** 逐句合成，每句完成即回调，由调用方排程播放。 */
export const localSynthesize = (
  options: {
    modelId: LocalSpeechModelId
    sentences: string[]
    voice: string
    speed: number
  },
  onChunk: (chunk: LocalTtsChunk) => void,
  signal: AbortSignal
): Promise<void> =>
  new Promise((resolve, reject) => {
    const id = nextId++
    const finish = () => {
      handlers.delete(id)
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      finish()
      send({ type: 'cancel', id })
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    handlers.set(id, (message) => {
      if (message.type === 'tts-chunk') {
        onChunk({ samples: message.samples, sampleRate: message.sampleRate })
      } else if (message.type === 'done') {
        finish()
        resolve()
      } else if (message.type === 'error') {
        finish()
        reject(new LocalSpeechError('failed', message.message))
      }
    })
    try {
      send({ type: 'tts', id, ...options })
    } catch (error) {
      finish()
      reject(
        error instanceof LocalSpeechError
          ? error
          : new LocalSpeechError(
              'failed',
              error instanceof Error ? error.message : String(error)
            )
      )
    }
  })
