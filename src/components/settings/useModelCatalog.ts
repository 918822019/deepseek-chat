import { reasoningScope } from '../../services/api/modelCapabilities.js'
import { rememberCatalogEfforts } from '../../services/api/reasoningCatalog.js'
import { useEffect, useMemo, useState } from 'react'
import type { TranslationKey } from '../../i18n/index.js'
import { listChatModels } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import nvidiaChatModels from '../../services/api/nvidiaChatModels.json' with { type: 'json' }
import { isLocalNvidiaAddress } from '../../services/api/nvidiaEndpoint.js'
import {
  detectNvidiaRoute,
  invalidateNvidiaRoute,
  type NvidiaRoute,
} from '../../services/api/nvidiaRoute.js'
import { PROVIDER_PRESETS, type ProviderId } from '../../services/api/providers.js'
import { CHAT_MODELS, selectedChatModel } from '../../services/api/types.js'
import { hasLocalNvidiaServer, remoteNvidiaBrowser } from '../../services/api/webview2.js'
import { getDesktopBridge } from '../../services/desktopBridge.js'
import { readModelKey, type ModelConnection } from '../../services/modelPreferences.js'

const nvidia = PROVIDER_PRESETS.nvidia
const routeMessages = {
  local: 'nvidiaAutoLocal',
  direct: 'nvidiaAutoDirect',
  relay: 'nvidiaAutoRelay',
} as const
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
  const automatic = provider === 'nvidia' && !address.trim()
  const [attempt, setAttempt] = useState(0)
  const routeRequest = useMemo(() => ({ automatic, attempt }), [automatic, attempt])
  const [detection, setDetection] = useState<{
    request: typeof routeRequest
    route: NvidiaRoute | null
  }>()
  useEffect(() => {
    if (!automatic) {
      return
    }
    let active = true
    void detectNvidiaRoute().then((route) => {
      if (active) {
        setDetection({ request: routeRequest, route })
      }
    })
    const networkChanged = () => {
      setAttempt((i) => i + 1)
    }
    window.addEventListener('online', networkChanged)
    window.addEventListener('offline', networkChanged)
    return () => {
      active = false
      window.removeEventListener('online', networkChanged)
      window.removeEventListener('offline', networkChanged)
    }
  }, [automatic, routeRequest])
  const route = detection?.request === routeRequest ? detection.route : undefined
  const baseUrl = automatic
    ? (route?.baseUrl ?? '')
    : normalized(address.trim() || PROVIDER_PRESETS[provider].baseUrl)
  const official =
    provider === 'nvidia' &&
    (automatic ||
      baseUrl === nvidia.baseUrl ||
      baseUrl === normalized(nvidia.relayBaseUrl ?? '') ||
      isLocalNvidiaAddress(baseUrl))
  const publicCatalogWithoutKey =
    official &&
    /^https?:\/\//i.test(baseUrl) &&
    !baseUrl.startsWith(location.origin + '/') &&
    (baseUrl !== nvidia.baseUrl || (!route && !getDesktopBridge()))
  const browserDirect = official && baseUrl === nvidia.baseUrl && remoteNvidiaBrowser()
  const publishedNotice =
    baseUrl === nvidia.baseUrl ? 'modelCatalogNvidiaBrowser' : 'modelCatalogNvidiaPublished'
  const offlineNotice = official ? 'modelCatalogNvidiaOffline' : 'modelCatalogOffline'
  const slot = 'desktop-workspace:model-catalog:' + provider + ':' + baseUrl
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
      if (!enabled) {
        return
      }
      if (publicCatalogWithoutKey && !key) {
        const localDirect = baseUrl === nvidia.baseUrl && (await hasLocalNvidiaServer())
        if (signal.aborted) {
          return
        }
        if (!localDirect && baseUrl !== normalized(nvidia.relayBaseUrl ?? '')) {
          setResult({ request, models: nvidiaChatModels, notice: publishedNotice })
          return
        }
      }
      timeout = window.setTimeout(() => {
        showFailure(browserDirect ? 'nvidiaDirectUnavailable' : offlineNotice)
        controller.abort()
      }, 12000)
      const models = await listChatModels(baseUrl, key, signal, automatic, (data) =>
        rememberCatalogEfforts(provider, reasoningScope(provider, address), data)
      )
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
          const failure = classifyApiError(error)
          if (failure === 'signInRequired') {
            showFailure('nvidiaRelaySignInRequired')
            return
          }
          showFailure(
            failure === 'unauthorized'
              ? hasRequestKey
                ? 'apiKeyInvalid'
                : 'modelMissingKey'
              : browserDirect && failure === 'network'
                ? 'nvidiaDirectUnavailable'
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
    automatic,
    provider,
    address,
    baseUrl,
    activeKey,
    slot,
    publicCatalogWithoutKey,
    publishedNotice,
    browserDirect,
    offlineNotice,
  ])
  const response = result?.request === request ? result : null
  const hasKey =
    activeKey === undefined ? (access?.slot === slot ? access.saved : null) : Boolean(activeKey)
  const awaitingRoute = automatic && !route
  const publishedOnly = response?.notice === publishedNotice || awaitingRoute
  const fallback =
    provider === 'deepseek'
      ? CHAT_MODELS
      : official
        ? nvidiaChatModels
        : [PROVIDER_PRESETS[provider].model].filter(Boolean)
  return {
    models:
      (result?.request.slot === slot ? result.models : undefined) ??
      (cached.length ? cached : fallback),
    hasKey,
    publishedOnly,
    route,
    routeNotice: route ? routeMessages[route.kind] : undefined,
    notice: awaitingRoute
      ? route === null
        ? ('nvidiaAutoUnavailable' as const)
        : ('nvidiaAutoChecking' as const)
      : enabled && !response
        ? ('modelCatalogLoading' as const)
        : response?.notice,
    refresh: () => {
      if (automatic) {
        invalidateNvidiaRoute()
      }
      setAttempt((i) => i + 1)
    },
    canRefresh: automatic ? route !== undefined : enabled && !publishedOnly,
  }
}
