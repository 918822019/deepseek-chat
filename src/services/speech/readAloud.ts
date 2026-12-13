import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { ApiError } from '../api/client.js'
import { classifyApiError } from '../api/errors.js'
import { synthesize, TTS_SAMPLE_RATE } from '../api/speech.js'
import { useSettings } from '../settings.js'
import { readSpeechKey } from './access.js'
import { isLocalTtsActive } from './engineMode.js'
import { LocalSpeechError, localSynthesize } from './localEngine.js'
import { splitSpeechSentences } from './markdownFilter.js'
import type { LocalTtsModelId } from './modelCatalog.js'

/**
 * 朗读：同一时间只读一条回复。
 * 请求 TTS 的裸 PCM 流，边收边用 AudioContext 按顺序排程播放，首帧到达即出声。
 * 状态：loading（已请求、未出声）→ playing → 结束回到 idle。
 */
export type ReadAloudStatus = 'idle' | 'loading' | 'playing'

type ReadAloudState = {
  /** 正在朗读的回复 id */
  messageId: string | null
  status: ReadAloudStatus
}

export const useReadAloud = create<ReadAloudState>(() => ({ messageId: null, status: 'idle' }))

/** 首帧前多缓冲一点，减少网络抖动造成的断续 */
const START_DELAY = 0.1

let current: { controller: AbortController; context: AudioContext } | null = null

const finish = (controller: AbortController) => {
  if (current?.controller !== controller) {
    return
  }
  void current.context.close().catch(() => {})
  current = null
  useReadAloud.setState({ messageId: null, status: 'idle' })
}

/** 停止当前朗读（发送、停止生成、切换会话等场景调用） */
export const stopReadAloud = () => {
  if (current) {
    const { controller } = current
    controller.abort()
    finish(controller)
  }
}

/** 16-bit 小端 PCM 转成 Float32；奇数字节留到下一段 */
const toFloat32 = (bytes: Uint8Array) => {
  const samples = new Float32Array(bytes.length >> 1)
  const view = new DataView(bytes.buffer, bytes.byteOffset, samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    samples[i] = view.getInt16(i * 2, true) / 0x8000
  }
  return samples
}

export const describeReadAloudError = (error: unknown): TranslationMessage | string => {
  if (error instanceof LocalSpeechError) {
    return { key: error.code === 'unavailable' ? 'speechRuntimeUnavailable' : 'speechLocalFailed' }
  }
  if (error instanceof ApiError && error.kind === 'protocol') {
    return error.message
  }
  // 400 表示这段正文服务端无法合成，与其余失败区分开
  if (error instanceof ApiError && error.status === 400) {
    return { key: 'ttsUnavailable' }
  }
  switch (classifyApiError(error)) {
    case 'unauthorized':
      return { key: 'apiKeyInvalidRetry' }
    case 'insufficientBalance':
      return { key: 'insufficientBalance' }
    case 'rateLimited':
      return { key: 'rateLimited' }
    default:
      return { key: 'ttsFailed' }
  }
}

/**
 * 开始朗读一条回复的正文；同一条正在朗读时调用等于停止。
 * 必须在点击事件中同步调用：AudioContext 需要用户手势才能出声。
 */
async function* readAudio(stream: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = stream.getReader()
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  let finished = false
  try {
    signal.throwIfAborted()
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) {
        finished = true
        return
      }
      yield value
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!finished) {
      cancel()
    }
    reader.releaseLock()
  }
}

/** iOS Safari / WKWebView 需在点击手势内同步起播一帧静音，避免后续异步合成被静音锁拦住 */
const unlockAudioPlayback = (context: AudioContext) => {
  try {
    const silent = context.createBuffer(1, 1, context.sampleRate)
    const source = context.createBufferSource()
    source.buffer = silent
    source.connect(context.destination)
    source.start(0)
  } catch {
    // 忽略部分环境下同步解锁失败，后续 resume 仍会兜底
  }
}

export const SPEECH_PREVIEW_MESSAGE_ID = '__speech_preview__'

export const toggleReadAloud = (
  messageId: string,
  text: string,
  onError: (error: unknown) => void,
  overrideLocalModelId?: LocalTtsModelId
) => {
  const reading = useReadAloud.getState().messageId
  stopReadAloud()
  if (reading === messageId) {
    return
  }
  const { ttsVoice, localTtsModel, localTtsVoice, localTtsSpeed } = useSettings.getState()
  const local = overrideLocalModelId ? true : isLocalTtsActive()
  const targetLocalModel = overrideLocalModelId ?? localTtsModel
  const controller = new AbortController()
  let context: AudioContext
  try {
    context = new AudioContext(local ? undefined : { sampleRate: TTS_SAMPLE_RATE })
    unlockAudioPlayback(context)
  } catch (error) {
    onError(error)
    return
  }
  current = { controller, context }
  useReadAloud.setState({ messageId, status: 'loading' })

  void (async () => {
    let nextTime = 0
    let playing = 0
    let complete = false
    let rest = new Uint8Array(0)
    try {
      if (context.state === 'suspended') {
        await context.resume()
        controller.signal.throwIfAborted()
      }
      if (local) {
        const sentences = splitSpeechSentences(text)
        if (sentences.length === 0) {
          throw new ApiError('protocol', { key: 'ttsUnavailable' })
        }
        await localSynthesize(
          { modelId: targetLocalModel, sentences, voice: localTtsVoice, speed: localTtsSpeed },
          ({ samples, sampleRate }) => {
            if (context.state === 'suspended') {
              void context.resume().catch(() => {})
            }
            const buffer = context.createBuffer(1, samples.length, sampleRate)
            buffer.copyToChannel(new Float32Array(samples), 0)
            const source = context.createBufferSource()
            source.buffer = buffer
            source.connect(context.destination)
            nextTime = Math.max(nextTime, context.currentTime + (playing ? 0 : START_DELAY))
            playing++
            source.onended = () => {
              playing--
              source.disconnect()
              if (complete && !playing) {
                finish(controller)
              }
            }
            source.start(nextTime)
            nextTime += buffer.duration
            if (useReadAloud.getState().status === 'loading') {
              useReadAloud.setState({ status: 'playing' })
            }
          },
          controller.signal
        )
        controller.signal.throwIfAborted()
        complete = true
        if (!playing) {
          finish(controller)
        }
        return
      }
      const apiKey = await readSpeechKey()
      controller.signal.throwIfAborted()
      if (!apiKey) {
        throw new ApiError('protocol', { key: 'chatSpeechNeedsKey' })
      }
      const stream = await synthesize(apiKey, text, ttsVoice, controller.signal)
      for await (const value of readAudio(stream, controller.signal)) {
        controller.signal.throwIfAborted()
        const bytes = new Uint8Array(rest.length + value.length)
        bytes.set(rest)
        bytes.set(value, rest.length)
        const samples = toFloat32(bytes)
        rest = bytes.slice(samples.length * 2)
        if (samples.length === 0) {
          continue
        }
        const buffer = context.createBuffer(1, samples.length, TTS_SAMPLE_RATE)
        buffer.copyToChannel(samples, 0)
        const source = context.createBufferSource()
        source.buffer = buffer
        source.connect(context.destination)
        // 网络慢于播放时从当前时间续上，不补播过去的时间
        nextTime = Math.max(nextTime, context.currentTime + (playing ? 0 : START_DELAY))
        playing++
        source.onended = () => {
          playing--
          source.disconnect()
          if (complete && !playing) {
            finish(controller)
          }
        }
        source.start(nextTime)
        nextTime += buffer.duration
        if (useReadAloud.getState().status === 'loading') {
          useReadAloud.setState({ status: 'playing' })
        }
      }
      controller.signal.throwIfAborted()
      if (!nextTime || rest.length) {
        throw new ApiError('protocol', { key: 'ttsFailed' })
      }
      complete = true
      if (!playing) {
        finish(controller)
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        finish(controller)
        onError(error)
      }
    }
  })()
}
