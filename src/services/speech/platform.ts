import type { LocalSpeechModelId, SpeechModelKind } from './modelCatalog.js'

export type SpeechPlatform = 'android' | 'ios' | 'windows' | 'macos' | 'other'

export const detectSpeechPlatform = (): SpeechPlatform => {
  if (typeof navigator === 'undefined') {
    return 'other'
  }
  const ua = navigator.userAgent || ''
  if (/android/i.test(ua)) {
    return 'android'
  }
  if (/iphone|ipad|ipod/i.test(ua)) {
    return 'ios'
  }
  const platform = (navigator as { platform?: string }).platform || ''
  const maxTouchPoints = navigator.maxTouchPoints ?? 0
  if (platform === 'MacIntel' && maxTouchPoints > 1) {
    return 'ios'
  }
  if (/windows/i.test(ua) || /win/i.test(platform)) {
    return 'windows'
  }
  if (/macintosh|mac os x/i.test(ua) || /mac/i.test(platform)) {
    return 'macos'
  }
  return 'other'
}

export const isMobileSpeechPlatform = (platform = detectSpeechPlatform()): boolean =>
  platform === 'android' || platform === 'ios'

export const getRecommendedModelId = (
  kind: SpeechModelKind,
  platform = detectSpeechPlatform()
): LocalSpeechModelId => {
  if (isMobileSpeechPlatform(platform)) {
    return kind === 'asr' ? 'whisper-tiny' : 'kokoro-zh-q8'
  }
  return kind === 'asr' ? 'whisper-base' : 'kokoro-zh-fp16'
}

export const isHeavyForMobile = (modelId: LocalSpeechModelId): boolean =>
  modelId === 'whisper-small' || modelId === 'kokoro-zh-fp16'

export const requestPersistentSpeechStorage = async (): Promise<boolean> => {
  if (typeof navigator === 'undefined') {
    return false
  }
  try {
    const persist = navigator.storage?.persist
    if (typeof persist !== 'function') {
      return false
    }
    return await persist.call(navigator.storage)
  } catch {
    return false
  }
}

export const estimateSpeechStorage = async (): Promise<{
  usageBytes: number
  quotaBytes: number
} | null> => {
  if (typeof navigator === 'undefined') {
    return null
  }
  try {
    const estimate = navigator.storage?.estimate
    if (typeof estimate !== 'function') {
      return null
    }
    const result = await estimate.call(navigator.storage)
    if (typeof result.usage !== 'number' || typeof result.quota !== 'number') {
      return null
    }
    return {
      usageBytes: result.usage,
      quotaBytes: result.quota,
    }
  } catch {
    return null
  }
}

export const supportsLocalSpeechRuntime = (): boolean =>
  typeof Worker !== 'undefined' &&
  typeof WebAssembly === 'object' &&
  typeof indexedDB !== 'undefined'
