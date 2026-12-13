export type SpeechModelKind = 'asr' | 'tts'

export type SpeechEngineMode = 'cloud' | 'local'

export type SpeechMirrorId = 'hf-mirror' | 'huggingface' | 'custom'

export type LocalAsrModelId = 'whisper-tiny' | 'whisper-base' | 'whisper-small'

export type LocalTtsModelId = 'kokoro-zh-q8' | 'kokoro-zh-fp16' | 'mms-tts-eng'

export type LocalSpeechModelId = LocalAsrModelId | LocalTtsModelId

export type LocalTtsVoiceOption = {
  id: string
  labelZh: string
  labelEn: string
  gender: 'female' | 'male'
  language: 'zh' | 'en'
}

export type SpeechModelDefinition = {
  id: LocalSpeechModelId
  kind: SpeechModelKind
  repo: string
  nameZh: string
  nameEn: string
  summaryZh: string
  summaryEn: string
  languagesZh: string
  languagesEn: string
  estimatedBytes: number
  recommended?: boolean
  /** 推理架构：whisper (ASR)、kokoro (中英多音色 TTS)、vits (轻量 MMS VITS TTS) */
  architecture: 'whisper' | 'kokoro' | 'vits'
  /** ONNX 量化精度 */
  dtype: 'q8' | 'fp16'
  /** 离线运行所需的完整仓库相对文件列表 */
  files: readonly string[]
  /** 可选音色列表（仅多音色 TTS 模型提供） */
  voices?: readonly LocalTtsVoiceOption[]
  defaultVoice?: string
}

const WHISPER_COMMON_FILES = [
  'config.json',
  'generation_config.json',
  'preprocessor_config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'vocab.json',
  'merges.txt',
  'added_tokens.json',
  'special_tokens_map.json',
  'normalizer.json',
  'onnx/encoder_model_quantized.onnx',
  'onnx/decoder_model_merged_quantized.onnx',
] as const

export const KOKORO_VOICES: readonly LocalTtsVoiceOption[] = [
  {
    id: 'zf_001',
    labelZh: '晓雅（中文自然女声）',
    labelEn: 'Xiaoya (Chinese Female)',
    gender: 'female',
    language: 'zh',
  },
  {
    id: 'zf_018',
    labelZh: '清甜（中文温柔女声）',
    labelEn: 'Qingtian (Chinese Soft Female)',
    gender: 'female',
    language: 'zh',
  },
  {
    id: 'zf_036',
    labelZh: '知性（中文清晰女声）',
    labelEn: 'Zhixing (Chinese Clear Female)',
    gender: 'female',
    language: 'zh',
  },
  {
    id: 'zm_009',
    labelZh: '云泽（中文沉稳男声）',
    labelEn: 'Yunze (Chinese Calm Male)',
    gender: 'male',
    language: 'zh',
  },
  {
    id: 'zm_029',
    labelZh: '朗逸（中文温润男声）',
    labelEn: 'Langyi (Chinese Warm Male)',
    gender: 'male',
    language: 'zh',
  },
  {
    id: 'af_maple',
    labelZh: 'Maple（美式英语女声）',
    labelEn: 'Maple (US English Female)',
    gender: 'female',
    language: 'en',
  },
  {
    id: 'bf_vale',
    labelZh: 'Vale（英式英语女声）',
    labelEn: 'Vale (UK English Female)',
    gender: 'female',
    language: 'en',
  },
] as const

const KOKORO_VOICE_FILES = KOKORO_VOICES.map((voice) => `voices/${voice.id}.bin`)

export const SPEECH_MODEL_CATALOG: readonly SpeechModelDefinition[] = [
  {
    id: 'whisper-tiny',
    kind: 'asr',
    repo: 'onnx-community/whisper-tiny',
    nameZh: 'Whisper Tiny · 极速版',
    nameEn: 'Whisper Tiny · Fast',
    summaryZh: '体积小、内存占用低，适合日常短句语音输入与移动设备离线转写。',
    summaryEn: 'Compact footprint and fast startup for everyday short voice input.',
    languagesZh: '中文 · 英文 · 多语种',
    languagesEn: 'Chinese · English · Multilingual',
    estimatedBytes: 44_200_000,
    architecture: 'whisper',
    dtype: 'q8',
    files: WHISPER_COMMON_FILES,
  },
  {
    id: 'whisper-base',
    kind: 'asr',
    repo: 'onnx-community/whisper-base',
    nameZh: 'Whisper Base · 均衡版',
    nameEn: 'Whisper Base · Balanced',
    summaryZh: '兼顾响应速度与中英文混合识别准确率，适合大多数桌面与浏览器环境。',
    summaryEn: 'Balanced latency and recognition accuracy for Chinese and English speech.',
    languagesZh: '中文 · 英文 · 多语种',
    languagesEn: 'Chinese · English · Multilingual',
    estimatedBytes: 79_500_000,
    recommended: true,
    architecture: 'whisper',
    dtype: 'q8',
    files: WHISPER_COMMON_FILES,
  },
  {
    id: 'whisper-small',
    kind: 'asr',
    repo: 'Xenova/whisper-small',
    nameZh: 'Whisper Small · 高精度版',
    nameEn: 'Whisper Small · High Accuracy',
    summaryZh: '针对长句、专业术语、考公与外语学习口语具备更高识别准确度。',
    summaryEn: 'Higher accuracy for longer sentences, technical vocabulary, and study practice.',
    languagesZh: '中文 · 英文 · 多语种',
    languagesEn: 'Chinese · English · Multilingual',
    estimatedBytes: 253_000_000,
    architecture: 'whisper',
    dtype: 'q8',
    files: WHISPER_COMMON_FILES,
  },
  {
    id: 'kokoro-zh-q8',
    kind: 'tts',
    repo: 'onnx-community/Kokoro-82M-v1.1-zh-ONNX',
    nameZh: 'Kokoro-82M v1.1 · 中英双语轻量版',
    nameEn: 'Kokoro-82M v1.1 · Bilingual Compact (Q8)',
    summaryZh: '支持普通话与中英混读，内置 7 种男女音色，按句流式合成播放。',
    summaryEn: 'Mandarin and mixed Chinese-English TTS with 7 voices and sentence streaming.',
    languagesZh: '中文 · 中英混合 · 英文',
    languagesEn: 'Chinese · Mixed ZH/EN · English',
    estimatedBytes: 131_000_000,
    architecture: 'kokoro',
    dtype: 'q8',
    files: [
      'config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'onnx/model_quantized.onnx',
      ...KOKORO_VOICE_FILES,
    ],
    voices: KOKORO_VOICES,
    defaultVoice: 'zf_001',
  },
  {
    id: 'kokoro-zh-fp16',
    kind: 'tts',
    repo: 'onnx-community/Kokoro-82M-v1.1-zh-ONNX',
    nameZh: 'Kokoro-82M v1.1 · 中英双语高音质版',
    nameEn: 'Kokoro-82M v1.1 · Bilingual Hi-Fi (FP16)',
    summaryZh: '半精度权重保留更自然的韵律与清晰度，支持 WebGPU 硬件加速与多音色切换。',
    summaryEn: 'Half-precision weights for clearer prosody, multi-voice playback, and WebGPU acceleration.',
    languagesZh: '中文 · 中英混合 · 英文',
    languagesEn: 'Chinese · Mixed ZH/EN · English',
    estimatedBytes: 167_500_000,
    recommended: true,
    architecture: 'kokoro',
    dtype: 'fp16',
    files: [
      'config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'onnx/model_fp16.onnx',
      ...KOKORO_VOICE_FILES,
    ],
    voices: KOKORO_VOICES,
    defaultVoice: 'zf_001',
  },
  {
    id: 'mms-tts-eng',
    kind: 'tts',
    repo: 'Xenova/mms-tts-eng',
    nameZh: 'Meta MMS · 极速英文朗读',
    nameEn: 'Meta MMS · Lightweight English TTS',
    summaryZh: '仅约 38 MB 的端到端 VITS 英文语音模型，CPU 亦可快速合成，适合英语学习。',
    summaryEn: 'Lightweight 38 MB VITS model with fast CPU synthesis, ideal for English study.',
    languagesZh: '英文',
    languagesEn: 'English',
    estimatedBytes: 38_200_000,
    architecture: 'vits',
    dtype: 'q8',
    files: [
      'config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'vocab.json',
      'added_tokens.json',
      'special_tokens_map.json',
      'onnx/model_quantized.onnx',
    ],
  },
] as const

export const DEFAULT_LOCAL_ASR_MODEL: LocalAsrModelId = 'whisper-base'
export const DEFAULT_LOCAL_TTS_MODEL: LocalTtsModelId = 'kokoro-zh-fp16'
export const DEFAULT_LOCAL_TTS_VOICE = 'zf_001'

export const getSpeechModelDefinition = (
  id: string | null | undefined
): SpeechModelDefinition | undefined => SPEECH_MODEL_CATALOG.find((item) => item.id === id)

export const isLocalAsrModelId = (value: string | null | undefined): value is LocalAsrModelId =>
  SPEECH_MODEL_CATALOG.some((item) => item.kind === 'asr' && item.id === value)

export const isLocalTtsModelId = (value: string | null | undefined): value is LocalTtsModelId =>
  SPEECH_MODEL_CATALOG.some((item) => item.kind === 'tts' && item.id === value)

export const listSpeechModelsByKind = (kind: SpeechModelKind): SpeechModelDefinition[] =>
  SPEECH_MODEL_CATALOG.filter((item) => item.kind === kind)

export const SPEECH_MIRROR_ORIGINS: Record<Exclude<SpeechMirrorId, 'custom'>, string> = {
  'hf-mirror': 'https://hf-mirror.com',
  huggingface: 'https://huggingface.co',
}

export const normalizeCustomMirrorOrigin = (raw: string): string | null => {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null
    }
    if (parsed.username || parsed.password) {
      return null
    }
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '')
  } catch {
    return null
  }
}

export const resolveMirrorBaseUrl = (mirror: SpeechMirrorId, customUrl = ''): string => {
  if (mirror === 'custom') {
    return normalizeCustomMirrorOrigin(customUrl) ?? SPEECH_MIRROR_ORIGINS['hf-mirror']
  }
  return SPEECH_MIRROR_ORIGINS[mirror]
}

export const buildSpeechModelFileUrl = (
  repo: string,
  filePath: string,
  mirror: SpeechMirrorId,
  customMirrorUrl = ''
): string => {
  const base = resolveMirrorBaseUrl(mirror, customMirrorUrl)
  const encodedPath = filePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `${base}/${repo}/resolve/main/${encodedPath}`
}

export const formatModelSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 MB'
  }
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`
  }
  const mb = bytes / (1024 * 1024)
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`
  }
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`
}
