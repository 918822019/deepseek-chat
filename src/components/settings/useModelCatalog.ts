import { useEffect, useMemo, useState } from 'react'
import type { TranslationKey } from '../../i18n/index.js'
import { listChatModels } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import nvidiaChatModels from '../../services/api/nvidiaChatModels.json' with { type: 'json' }
import { isLocalNvidiaAddress } from '../../services/api/nvidiaEndpoint.js'
import { PROVIDER_PRESETS, type ProviderId } from '../../services/api/providers.js'
import { CHAT_MODELS, selectedChatModel } from '../../services/api/types.js'
import { getDesktopBridge } from '../../services/desktopBridge.js'
import { readModelKey, type ModelConnection } from '../../services/modelPreferences.js'

const nvidia = PROVIDER_PRESETS.nvidia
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
    provider === 'nvidia' &&
    (baseUrl === nvidia.baseUrl ||
      baseUrl === normalized(nvidia.relayBaseUrl ?? '') ||
      isLocalNvidiaAddress(baseUrl))
  const publicCatalogWithoutKey =
    official &&
    /^https?:\/\//i.test(baseUrl) &&
    !baseUrl.startsWith(location.origin + '/') &&
    (baseUrl !== nvidia.baseUrl || !getDesktopBridge())
  const offlineNotice = official ? 'modelCatalogNvidiaOffline' : 'modelCatalogOffline'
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
    let timeout: number | undefined
    let hasRequestKey = false
    const showFailure = (notice: TranslationKey) =>
      setResult((previous) => ({
        request,
        notice,
        models:
          previous?.request.slot === slot && previous.models?.length ? previous.models : undefined,
      }))
    const load = async () => {
      const key =
        activeKey === undefined
          ? await readModelKey({ provider, providerBaseUrl: address, providerModel: '' })
          : activeKey
      signal.throwIfAborted()
      hasRequestKey = Boolean(key)
      if (activeKey === undefined) {
        setAccess({ slot, saved: hasRequestKey })
      }
      if (!enabled || (publicCatalogWithoutKey && !key)) {
        return
      }
      timeout = window.setTimeout(() => {
        showFailure(offlineNotice)
        controller.abort()
      }, 12000)
      const models = await listChatModels(baseUrl, key, signal)
      if (signal.aborted) {
        return
      }
      setResult({
        request,
        models,
        notice: models.length ? undefined : 'modelCatalogEmpty',
      })
      if (models.length) {
        try {
          localStorage.setItem(slot, JSON.stringify(models))
        } catch {
          /* Keep the live catalogue in memory. */
        }
      }
    }
    void load()
      .catch((error: unknown) => {
        if (!signal.aborted) {
          showFailure(
            classifyApiError(error) === 'unauthorized'
              ? hasRequestKey
                ? 'apiKeyInvalid'
                : 'modelMissingKey'
              : offlineNotice
          )
        }
      })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [
    request,
    enabled,
    provider,
    address,
    baseUrl,
    activeKey,
    slot,
    publicCatalogWithoutKey,
    offlineNotice,
  ])
  const response = result?.request === request ? result : null
  const hasKey =
    activeKey === undefined ? (access?.slot === slot ? access.saved : null) : Boolean(activeKey)
  const publishedOnly = publicCatalogWithoutKey && hasKey === false
  const fallback =
    provider === 'deepseek'
      ? CHAT_MODELS
      : official
        ? nvidiaChatModels
        : [PROVIDER_PRESETS[provider].model].filter(Boolean)
  return {
    models: publishedOnly
      ? nvidiaChatModels
      : ((result?.request.slot === slot ? result.models : undefined) ??
        (cached.length ? cached : fallback)),
    hasKey,
    notice: publishedOnly
      ? ('modelCatalogNvidiaPublished' as const)
      : enabled && !response
        ? ('modelCatalogLoading' as const)
        : response?.notice,
    refresh: () => setAttempt((i) => i + 1),
    canRefresh: enabled && !publishedOnly,
  }
}
