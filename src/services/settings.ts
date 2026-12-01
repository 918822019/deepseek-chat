import { create } from 'zustand'
import { reasoningEfforts, type ReasoningEffort } from './api/modelCapabilities.js'
import type { TtsVoice } from './api/speech.js'
import type { ProviderId } from './api/providers.js'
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

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

type Settings = {
  apiKey: string | null
  modelSettingsError: boolean
  modelKeyLoading: boolean
  provider: ProviderId
  providerBaseUrl: string
  providerModel: string
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  thinking: boolean
  reasoningByModel: Record<string, ReasoningEffort | undefined>
  search: boolean
  pluginSearch: boolean
  siderCollapsed: boolean
}

const KEYS = {
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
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

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

const initialReasoning = (): Settings['reasoningByModel'] => {
  try {
    const value: unknown = JSON.parse(read(KEYS.reasoningByModel) ?? 'null')
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(
        Object.entries(value).filter(([, saved]) =>
          reasoningEfforts.some((effort) => effort === saved)
        )
      )
    }
  } catch {
    // Models with no saved preference use the service default.
  }
  return {}
}

export const useSettings = create<Settings>(() => ({
  ...initialConnection,
  apiKey: keyFromCache(initialConnection),
  modelSettingsError: false,
  modelKeyLoading: false,
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  thinking: read(KEYS.thinking) === 'true',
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

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

let keyRevision = 0
const currentConnection = (): ModelConnection => {
  const { provider, providerBaseUrl, providerModel } = useSettings.getState()
  return { provider, providerBaseUrl, providerModel }
}

export async function restoreModelSettings() {
  const revision = ++keyRevision
  try {
    const { connection, apiKey } = await restoreModelPreferences()
    if (revision === keyRevision) {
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
  ++keyRevision
  await saveModelConnection(config)
  await saveModelKey(config, apiKey)
  if (apiKeyScope(currentConnection()) === apiKeyScope(config)) {
    ++keyRevision
    useSettings.setState({ apiKey, modelSettingsError: false, modelKeyLoading: false })
  }
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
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
  const config = normalizeModelConnection(next)
  const changed = apiKeyScope(currentConnection()) !== apiKeyScope(config)
  useSettings.setState({ ...config, ...(changed ? { apiKey: null, modelKeyLoading: true } : {}) })
  void saveModelConnection(config).catch(() => useSettings.setState({ modelSettingsError: true }))
  if (changed) {
    void refreshModelKey()
  }
}
