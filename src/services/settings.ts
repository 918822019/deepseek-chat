import { create } from 'zustand'
import {
  modelCapabilities,
  reasoningForRequest,
  reasoningPreferenceKey,
} from './api/modelCapabilities.js'
import {
  isReasoningEffort,
  type ReasoningEffort,
  type ReasoningLevel,
} from './api/reasoningValue.js'
import type { TtsVoice } from './api/speech.js'
import type { ProviderId } from './api/providers.js'
import {
  DEFAULT_LOCAL_TTS_VOICE,
  getSpeechModelDefinition,
  isLocalAsrModelId,
  isLocalTtsModelId,
  type LocalAsrModelId,
  type LocalTtsModelId,
  type SpeechEngineMode,
  type SpeechMirrorId,
} from './speech/modelCatalog.js'
import { getRecommendedModelId } from './speech/platform.js'
import {
  apiKeyScope,
  initialConnection,
  keyFromCache,
  normalizeModelConnection,
  readModelKey,
  restoreModelPreferences,
  saveModelConnection,
  saveModelKey,
  type ModelConnection,
} from './modelPreferences.js'
export { apiKeyScope } from './modelPreferences.js'
import { normalizeLocation, type UserLocation } from './location.js'

export type Locale = 'zh-CN' | 'en-US'

export type FontFamily = 'default' | 'notosans'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

export type LocalAsrLanguage = 'auto' | 'chinese' | 'english'

type Settings = {
  apiKey: string | null
  modelSettingsError: boolean
  modelKeyLoading: boolean
  provider: ProviderId
  providerBaseUrl: string
  providerModel: string
  locale: Locale
  themePreference: ThemePreference
  collapseThinking: boolean
  fontFamily: FontFamily
  location: UserLocation | null
  ttsVoice: TtsVoice
  asrEngine: SpeechEngineMode
  ttsEngine: SpeechEngineMode
  localAsrModel: LocalAsrModelId
  localAsrLanguage: LocalAsrLanguage
  localTtsModel: LocalTtsModelId
  localTtsVoice: string
  localTtsSpeed: number
  speechMirror: SpeechMirrorId
  speechCustomMirror: string
  reasoningByModel: Record<string, ReasoningEffort | undefined>
  search: boolean
  pluginSearch: boolean
  siderCollapsed: boolean
}

const KEYS = {
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  fontFamily: 'chat-demo:font-family',
  collapseThinking: 'chat-demo:collapse-thinking',
  ttsVoice: 'chat-demo:tts-voice',
  asrEngine: 'chat-demo:asr-engine',
  ttsEngine: 'chat-demo:tts-engine',
  localAsrModel: 'chat-demo:local-asr-model',
  localAsrLanguage: 'chat-demo:local-asr-language',
  localTtsModel: 'chat-demo:local-tts-model',
  localTtsVoice: 'chat-demo:local-tts-voice',
  localTtsSpeed: 'chat-demo:local-tts-speed',
  speechMirror: 'chat-demo:speech-mirror',
  speechCustomMirror: 'chat-demo:speech-custom-mirror',
  thinking: 'chat-demo:thinking',
  reasoningByModel: 'chat-demo:reasoning-by-model',
  search: 'chat-demo:search',
  pluginSearch: 'chat-demo:plugin-search',
  siderCollapsed: 'chat-demo:sider-collapsed',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
    return true
  } catch {
    // 存储不可用时只在内存中生效
    return false
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

const initialFontFamily = (): FontFamily =>
  read(KEYS.fontFamily) === 'notosans' ? 'notosans' : 'default'

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

const initialEngineMode = (key: string): SpeechEngineMode =>
  read(key) === 'local' ? 'local' : 'cloud'

const initialLocalAsrModel = (): LocalAsrModelId => {
  const saved = read(KEYS.localAsrModel)
  return isLocalAsrModelId(saved) ? saved : (getRecommendedModelId('asr') as LocalAsrModelId)
}

const initialLocalAsrLanguage = (): LocalAsrLanguage => {
  const saved = read(KEYS.localAsrLanguage)
  if (saved === 'auto' || saved === 'chinese' || saved === 'english') {
    return saved
  }
  return 'auto'
}

const initialLocalTtsModel = (): LocalTtsModelId => {
  const saved = read(KEYS.localTtsModel)
  return isLocalTtsModelId(saved) ? saved : (getRecommendedModelId('tts') as LocalTtsModelId)
}

const initialLocalTtsVoice = (modelId: LocalTtsModelId): string => {
  const saved = read(KEYS.localTtsVoice)
  const model = getSpeechModelDefinition(modelId)
  if (model?.voices && saved && model.voices.some((voice) => voice.id === saved)) {
    return saved
  }
  return model?.defaultVoice ?? DEFAULT_LOCAL_TTS_VOICE
}

const clampTtsSpeed = (value: number): number => {
  if (!Number.isFinite(value)) {
    return 1
  }
  return Math.min(1.5, Math.max(0.75, Math.round(value * 20) / 20))
}

const initialLocalTtsSpeed = (): number => {
  const raw = read(KEYS.localTtsSpeed)
  return raw === null ? 1 : clampTtsSpeed(Number(raw))
}

const initialSpeechMirror = (): SpeechMirrorId => {
  const saved = read(KEYS.speechMirror)
  if (saved === 'hf-mirror' || saved === 'huggingface' || saved === 'custom') {
    return saved
  }
  return isChineseBrowser() ? 'hf-mirror' : 'huggingface'
}

const initialReasoning = (): Settings['reasoningByModel'] => {
  const saved: Settings['reasoningByModel'] = {}
  try {
    const value: unknown = JSON.parse(read(KEYS.reasoningByModel) ?? 'null')
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, choice] of Object.entries(value)) {
        if (isReasoningEffort(choice)) {
          saved[key] = choice
        }
      }
    }
  } catch {
    /* Use the model default if old preferences are unreadable. */
  }
  const migration = 'chat-demo:migrated-thinking-switch'
  const legacy = read(KEYS.thinking)
  if (read(migration)) {
    return saved
  }
  const existing =
    legacy !== null ||
    read('chat-demo:provider') !== null ||
    read('connection:active') !== null ||
    read(KEYS.reasoningByModel) !== null
  if (existing) {
    // Only models previously controlled by this switch inherit it. Keep explicit choices.
    const oldModels: [ProviderId, string, ReasoningLevel][] = [
      ['deepseek', 'deepseek-flash', 'high'],
      ['deepseek', 'deepseek-v4-pro', 'high'],
      ['nvidia', 'nvidia/nemotron-3.5-lightning-30b-a3b', 'on'],
      ['nvidia', 'nvidia/nemotron-3-nano-30b-a3b', 'on'],
      ['nvidia', 'nvidia/nemotron-3-super-120b-a12b', 'high'],
      ['nvidia', 'nvidia/nemotron-3.5-super-vl-120b-a12b', 'high'],
    ]
    for (const [provider, model, on] of oldModels) {
      saved[reasoningPreferenceKey(provider, model)] ??= legacy === 'true' ? on : 'none'
    }
    if (!write(KEYS.reasoningByModel, JSON.stringify(saved))) {
      return saved
    }
  }
  write(migration, '1')
  return saved
}

export const useSettings = create<Settings>(() => ({
  ...initialConnection,
  apiKey: keyFromCache(initialConnection),
  modelSettingsError: false,
  modelKeyLoading: false,
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  fontFamily: initialFontFamily(),
  collapseThinking: read(KEYS.collapseThinking) !== 'false',
  ttsVoice: initialTtsVoice(),
  asrEngine: initialEngineMode(KEYS.asrEngine),
  ttsEngine: initialEngineMode(KEYS.ttsEngine),
  localAsrModel: initialLocalAsrModel(),
  localAsrLanguage: initialLocalAsrLanguage(),
  localTtsModel: initialLocalTtsModel(),
  localTtsVoice: initialLocalTtsVoice(initialLocalTtsModel()),
  localTtsSpeed: initialLocalTtsSpeed(),
  speechMirror: initialSpeechMirror(),
  speechCustomMirror: read(KEYS.speechCustomMirror) ?? '',
  reasoningByModel: initialReasoning(),
  search: read(KEYS.search) === 'true',
  pluginSearch: read(KEYS.pluginSearch) === 'true',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
}))

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setCollapseThinking = (collapseThinking: boolean) => {
  write(KEYS.collapseThinking, String(collapseThinking))
  useSettings.setState({ collapseThinking })
}

export const setFontFamily = (fontFamily: FontFamily) => {
  write(KEYS.fontFamily, fontFamily)
  useSettings.setState({ fontFamily })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

export const setAsrEngine = (asrEngine: SpeechEngineMode) => {
  write(KEYS.asrEngine, asrEngine)
  useSettings.setState({ asrEngine })
}

export const setTtsEngine = (ttsEngine: SpeechEngineMode) => {
  write(KEYS.ttsEngine, ttsEngine)
  useSettings.setState({ ttsEngine })
}

export const setLocalAsrLanguage = (localAsrLanguage: LocalAsrLanguage) => {
  write(KEYS.localAsrLanguage, localAsrLanguage)
  useSettings.setState({ localAsrLanguage })
}

export const setLocalAsrModel = (localAsrModel: LocalAsrModelId) => {
  write(KEYS.localAsrModel, localAsrModel)
  useSettings.setState({ localAsrModel })
}

export const setLocalTtsModel = (localTtsModel: LocalTtsModelId) => {
  write(KEYS.localTtsModel, localTtsModel)
  const model = getSpeechModelDefinition(localTtsModel)
  const currentVoice = useSettings.getState().localTtsVoice
  const nextVoice =
    model?.voices && !model.voices.some((voice) => voice.id === currentVoice)
      ? (model.defaultVoice ?? DEFAULT_LOCAL_TTS_VOICE)
      : currentVoice
  if (nextVoice !== currentVoice) {
    write(KEYS.localTtsVoice, nextVoice)
  }
  useSettings.setState({ localTtsModel, localTtsVoice: nextVoice })
}

export const setLocalTtsVoice = (localTtsVoice: string) => {
  write(KEYS.localTtsVoice, localTtsVoice)
  useSettings.setState({ localTtsVoice })
}

export const setLocalTtsSpeed = (speed: number) => {
  const localTtsSpeed = clampTtsSpeed(speed)
  write(KEYS.localTtsSpeed, String(localTtsSpeed))
  useSettings.setState({ localTtsSpeed })
}

export const setSpeechMirror = (speechMirror: SpeechMirrorId) => {
  write(KEYS.speechMirror, speechMirror)
  useSettings.setState({ speechMirror })
}

export const setSpeechCustomMirror = (speechCustomMirror: string) => {
  write(KEYS.speechCustomMirror, speechCustomMirror)
  useSettings.setState({ speechCustomMirror })
}

let keyRevision = 0
let connectionRevision = 0
const savingKeys = new Map<string, Promise<void>>()
const currentConnection = (): ModelConnection => {
  const { provider, providerBaseUrl, providerModel } = useSettings.getState()
  return { provider, providerBaseUrl, providerModel }
}

export async function restoreModelSettings() {
  const version = ++connectionRevision
  const revision = ++keyRevision
  try {
    const { connection, apiKey } = await restoreModelPreferences()
    if (revision === keyRevision && version === connectionRevision) {
      useSettings.setState({
        ...connection,
        apiKey,
        modelSettingsError: false,
        modelKeyLoading: false,
      })
    }
  } catch {
    if (revision === keyRevision) {
      useSettings.setState({ modelSettingsError: true, modelKeyLoading: false })
    }
  }
}

export async function refreshModelKey() {
  const config = currentConnection()
  const revision = ++keyRevision
  try {
    const saving = savingKeys.get(apiKeyScope(config))
    if (saving) {
      await saving
    }
    const apiKey = await readModelKey(config)
    if (revision === keyRevision) {
      useSettings.setState({ apiKey, modelKeyLoading: false })
    }
  } catch {
    if (revision === keyRevision) {
      useSettings.setState({ modelSettingsError: true, modelKeyLoading: false })
    }
  }
}

export async function setApiKey(apiKey: string | null) {
  const config = currentConnection()
  const scope = apiKeyScope(config)
  const revision = ++keyRevision
  const saving = saveModelConnection(config).then(() => saveModelKey(config, apiKey))
  savingKeys.set(scope, saving)
  try {
    await saving
    if (revision === keyRevision && apiKeyScope(currentConnection()) === scope) {
      useSettings.setState({ apiKey, modelSettingsError: false, modelKeyLoading: false })
    }
  } catch (error) {
    if (revision === keyRevision) {
      useSettings.setState({ modelSettingsError: true, modelKeyLoading: false })
    }
    throw error
  } finally {
    if (savingKeys.get(scope) === saving) {
      savingKeys.delete(scope)
    }
  }
}

export function selectedReasoning(
  settings: Pick<Settings, 'provider' | 'providerBaseUrl' | 'reasoningByModel'>,
  model: string
) {
  const { provider, providerBaseUrl, reasoningByModel } = settings
  const { reasoning } = modelCapabilities(provider, model, providerBaseUrl)
  return reasoningForRequest(
    reasoning,
    reasoningByModel[reasoningPreferenceKey(provider, model, providerBaseUrl)]
  )
}

export const setReasoningEffort = (key: string, effort: ReasoningEffort | undefined) => {
  const reasoningByModel = { ...useSettings.getState().reasoningByModel, [key]: effort }
  write(KEYS.reasoningByModel, JSON.stringify(reasoningByModel))
  useSettings.setState({ reasoningByModel })
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setPluginSearch = (pluginSearch: boolean) => {
  write(KEYS.pluginSearch, String(pluginSearch))
  useSettings.setState({ pluginSearch })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}

export const setProviderConfig = (next: ModelConnection) => {
  const version = ++connectionRevision
  const config = normalizeModelConnection(next)
  const changed = apiKeyScope(currentConnection()) !== apiKeyScope(config)
  useSettings.setState({ ...config, ...(changed ? { apiKey: null, modelKeyLoading: true } : {}) })
  void saveModelConnection(config).catch(() => {
    if (version === connectionRevision) {
      useSettings.setState({ modelSettingsError: true })
    }
  })
  if (changed) {
    void refreshModelKey()
  }
}
