/**
 * 录音并编码为 ASR 接受的 WAV（单声道、16-bit PCM、16kHz）。
 *
 * AudioContext 以 16kHz 创建，浏览器负责重采样；ScriptProcessorNode 采集 PCM 样本。
 * 录音处理在页面内完成。
 */
export const SAMPLE_RATE = 16000
/** ASR 单次时长上限 120 秒 */
export const MAX_SECONDS = 120

const BUFFER_SIZE = 4096

const createRecordingContext = (): AudioContext => {
  try {
    return new AudioContext({ sampleRate: SAMPLE_RATE })
  } catch {
    return new AudioContext()
  }
}

/** 将录音采样按实际采样率线性重采样为 16 kHz 单声道并裁剪至最长时长 */
export const downsampleTo16k = (
  chunks: readonly Float32Array[],
  totalLength: number,
  inputRate: number
): Float32Array => {
  const safeInputRate = inputRate > 0 ? inputRate : SAMPLE_RATE
  const maxInputSamples = Math.min(totalLength, Math.floor(MAX_SECONDS * safeInputRate))
  if (maxInputSamples <= 0 || chunks.length === 0) {
    return new Float32Array(0)
  }

  const merged = new Float32Array(maxInputSamples)
  let offset = 0
  for (const chunk of chunks) {
    const remaining = maxInputSamples - offset
    if (remaining <= 0) {
      break
    }
    const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
    merged.set(slice, offset)
    offset += slice.length
  }

  if (safeInputRate === SAMPLE_RATE) {
    return merged
  }

  const ratio = safeInputRate / SAMPLE_RATE
  const outLength = Math.min(
    MAX_SECONDS * SAMPLE_RATE,
    Math.max(1, Math.floor(maxInputSamples / ratio))
  )
  const output = new Float32Array(outLength)
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio
    const index = Math.floor(srcPos)
    const frac = srcPos - index
    const s0 = merged[index] ?? 0
    const s1 = merged[Math.min(index + 1, maxInputSamples - 1)] ?? s0
    output[i] = s0 + (s1 - s0) * frac
  }
  return output
}

export type Recording = {
  /** 停止录音并返回 WAV；没有采到声音时返回 null */
  stop: () => Promise<Blob | null>
  /** 放弃录音，释放麦克风 */
  cancel: () => void
  /** 频谱分析节点，只读；采样率与录音一致 */
  analyser: AnalyserNode
}

/** 开始录音；到达时长上限时调用 onLimit，由调用方决定何时 stop */
export const startRecording = async (onLimit: () => void): Promise<Recording> => {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  })
  let context: AudioContext | undefined
  let source: MediaStreamAudioSourceNode | undefined
  let processor: ScriptProcessorNode | undefined
  let analyser: AnalyserNode | undefined
  let released = false

  const release = () => {
    if (released) {
      return
    }
    released = true
    if (processor) {
      processor.onaudioprocess = null
    }
    // 初始化可能只完成了一部分；单个节点断开失败也不能阻止麦克风释放。
    for (const node of [processor, analyser, source]) {
      try {
        node?.disconnect()
      } catch {
        // 继续释放其余资源。
      }
    }
    for (const track of stream.getTracks()) {
      track.stop()
    }
    void context?.close().catch(() => {})
  }

  try {
    context = createRecordingContext()
    const inputRate = context.sampleRate || SAMPLE_RATE
    const maxInputSamples = Math.floor(MAX_SECONDS * inputRate)
    source = context.createMediaStreamSource(stream)
    processor = context.createScriptProcessor(BUFFER_SIZE, 1, 1)
    // 频谱分析用：串在录音链路中间（原样透传），WebKit 不会处理未连到输出的分析节点
    analyser = context.createAnalyser()
    analyser.fftSize = 512
    analyser.smoothingTimeConstant = 0.2
    const chunks: Float32Array[] = []
    let length = 0
    let limited = false
    processor.onaudioprocess = (event) => {
      if (limited) {
        return
      }
      const samples = new Float32Array(event.inputBuffer.getChannelData(0))
      chunks.push(samples)
      length += samples.length
      if (length >= maxInputSamples) {
        limited = true
        onLimit()
      }
    }
    source.connect(analyser)
    analyser.connect(processor)
    // ScriptProcessorNode 只有连到输出才会持续回调；输出缓冲保持静音
    processor.connect(context.destination)
    // 在 await getUserMedia 之后创建，iOS 上可能处于 suspended
    if (context.state === 'suspended') {
      await context.resume()
    }

    return {
      stop: async () => {
        if (released) {
          return null
        }
        release()
        const normalized = downsampleTo16k(chunks, length, inputRate)
        return normalized.length === 0 ? null : encodeWav(normalized)
      },
      cancel: release,
      analyser,
    }
  } catch (error) {
    release()
    throw error
  }
}

const encodeWav = (samples: Float32Array) => {
  const count = Math.min(samples.length, MAX_SECONDS * SAMPLE_RATE)
  const buffer = new ArrayBuffer(44 + count * 2)
  const view = new DataView(buffer)
  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i))
    }
  }
  writeString(0, 'RIFF')
  view.setUint32(4, 36 + count * 2, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // 单声道
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, SAMPLE_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeString(36, 'data')
  view.setUint32(40, count * 2, true)
  let offset = 44
  for (let i = 0; i < count; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
    offset += 2
  }
  return new Blob([buffer], { type: 'audio/wav' })
}
