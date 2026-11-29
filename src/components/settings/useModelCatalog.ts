import { useEffect, useMemo, useState } from 'react'
import type { TranslationKey } from '../../i18n/index.js'
import { listChatModels } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import { PROVIDER_PRESETS, type ProviderId } from '../../services/api/providers.js'
import { CHAT_MODELS, selectedChatModel } from '../../services/api/types.js'
import { getDesktopBridge } from '../../services/desktopBridge.js'
import { readModelKey, type ModelConnection } from '../../services/modelPreferences.js'

const nvidia = PROVIDER_PRESETS.nvidia
const nvidiaDefaults = [
  nvidia.model,
  'nvidia/nemotron-3-ultra-550b-a55b',
  'google/gemma-3-12b-it',
  'mistralai/mistral-large-4-1t-a52b',
]
const normalized = (url: string) => url.trim().replace(/\/+$/, '')
export const effectiveModel = (connection: ModelConnection) =>
  connection.provider === 'deepseek'
    ? selectedChatModel(connection.providerModel)
    : connection.providerModel.trim() || PROVIDER_PRESETS[connection.provider].model

function savedCatalog(slot: string): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(slot) ?? 'null')
    if (Array.isArray(list)) {
      return list.filter((id): id is string => typeof id === 'string' && id.length <= 256)
    }
  } catch {
    /* The built-in choices work without a web cache. */
  }
  return []
}

export function useModelCatalog(
  provider: ProviderId,
  address: string,
  activeKey: string | null | undefined
) {
  const baseUrl = normalized(address.trim() || PROVIDER_PRESETS[provider].baseUrl)
  const official =
    provider === 'nvidia' && (baseUrl === nvidia.baseUrl || baseUrl === nvidia.relayBaseUrl)
  const slot = 'desktop-workspace:model-catalog:' + provider + ':' + baseUrl
  const [attempt, setAttempt] = useState(0)
  const cached = useMemo(() => savedCatalog(slot), [slot])
  const [access, setAccess] = useState<{ slot: string; saved: boolean }>()
  const request = useMemo(() => ({ slot, activeKey, attempt }), [slot, activeKey, attempt])
  const [result, setResult] = useState<{
    request: typeof request
    models?: string[]
    notice?: TranslationKey
  } | null>(null)
  const enabled = provider !== 'deepseek' && Boolean(baseUrl)
  useEffect(() => {
    if (!enabled && activeKey !== undefined) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const showFailure = (notice: TranslationKey) =>
      setResult((previous) => ({
        request,
        notice,
        models: previous?.request.slot === slot ? previous.models : undefined,
      }))
    const timeout = window.setTimeout(() => {
      showFailure('modelCatalogOffline')
      controller.abort()
    }, 12000)
    const load = async () => {
      const key =
        activeKey === undefined
          ? await readModelKey({ provider, providerBaseUrl: address, providerModel: '' })
          : activeKey
      signal.throwIfAborted()
      if (activeKey === undefined) {
        setAccess({ slot, saved: Boolean(key) })
      }
      if (!enabled) {
        return
      }
      let models: string[]
      try {
        models = await listChatModels(baseUrl, key, signal)
      } catch (error) {
        // The built-in desktop relay reaches the same official NVIDIA host without browser CORS.
        if (
          signal.aborted ||
          !key ||
          !getDesktopBridge() ||
          !official ||
          baseUrl !== nvidia.baseUrl ||
          classifyApiError(error) !== 'network'
        ) {
          throw error
        }
        models = await listChatModels('/proxy/nvidia/v1', key, signal)
      }
      if (signal.aborted) {
        return
      }
      const usable = models.filter((id) => id.length <= 256).slice(0, 1600)
      setResult({
        request,
        models: usable,
        notice: usable.length ? undefined : 'modelCatalogEmpty',
      })
      if (usable.length) {
        try {
          localStorage.setItem(slot, JSON.stringify(usable))
        } catch {
          /* Keep the live catalogue in memory. */
        }
      }
    }
    void load()
      .catch((error: unknown) => {
        if (!signal.aborted) {
          showFailure(
            classifyApiError(error) === 'unauthorized' ? 'apiKeyInvalid' : 'modelCatalogOffline'
          )
        }
      })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [request, enabled, provider, address, baseUrl, activeKey, official, slot])
  const response = result?.request === request ? result : null
  const fallback =
    provider === 'deepseek'
      ? CHAT_MODELS
      : official
        ? nvidiaDefaults
        : [PROVIDER_PRESETS[provider].model].filter(Boolean)
  return {
    models:
      (result?.request.slot === slot ? result.models : undefined) ??
      (cached.length ? cached : fallback),
    hasKey:
      activeKey === undefined ? (access?.slot === slot ? access.saved : null) : Boolean(activeKey),
    notice: enabled && !response ? ('modelCatalogLoading' as const) : response?.notice,
    refresh: () => setAttempt((i) => i + 1),
    enabled,
  }
}
