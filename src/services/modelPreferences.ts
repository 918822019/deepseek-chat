import { getDesktopBridge } from './desktopBridge.js'
import { isProviderId, PROVIDER_PRESETS, type ProviderId } from './api/providers.js'
import { isLocalNvidiaAddress } from './api/nvidiaEndpoint.js'

export type ModelConnection = {
  provider: ProviderId
  providerBaseUrl: string
  providerModel: string
}
const keyPrefix = 'chat-demo:api-key'
const activeSlot = 'connection:active'
const configSlot = (id: ProviderId) => 'connection:' + id
const nativeStore = () =>
  (window as Window & { __workspaceModelSettings?: number }).__workspaceModelSettings === 1 &&
  !!getDesktopBridge()
const readLocal = (slot: string) => {
  try {
    return localStorage.getItem(slot)
  } catch {
    return null
  }
}
const normalized = (address: string) => address.trim().replace(/\/+$/, '')

export const normalizeModelConnection = (config: ModelConnection): ModelConnection =>
  config.provider === 'nvidia' && isLocalNvidiaAddress(config.providerBaseUrl) && getDesktopBridge()
    ? { ...config, providerBaseUrl: PROVIDER_PRESETS.nvidia.baseUrl }
    : config

export function apiKeyScope(config: ModelConnection) {
  const { provider, providerBaseUrl } = normalizeModelConnection(config)
  const prefix = keyPrefix + ':' + provider
  const url = normalized(providerBaseUrl)
  const preset = PROVIDER_PRESETS[provider]
  if (
    provider === 'deepseek' ||
    (provider !== 'custom' &&
      (!url ||
        url === normalized(preset.baseUrl) ||
        (preset.relayBaseUrl && url === normalized(preset.relayBaseUrl))))
  ) {
    return prefix
  }
  return prefix + ':' + (url || '(unconfigured)')
}
const defaultConnection = (provider: ProviderId): ModelConnection => ({
  provider,
  providerBaseUrl: '',
  providerModel: '',
})
function fromSavedConfig(config: ModelConnection, automatic: boolean) {
  // Older releases used an empty URL for direct mode. Keep an existing key on its
  // original route until its owner explicitly chooses automatic routing.
  if (
    config.provider === 'nvidia' &&
    !config.providerBaseUrl.trim() &&
    !automatic &&
    (readLocal(keyPrefix + ':nvidia') ||
      readLocal(keyPrefix)?.startsWith('nvapi-') ||
      nativeStore())
  ) {
    return { ...config, providerBaseUrl: PROVIDER_PRESETS.nvidia.baseUrl }
  }
  return normalizeModelConnection(config)
}

const serializeConnection = (config: ModelConnection) =>
  JSON.stringify({
    ...config,
    ...(config.provider === 'nvidia' && !config.providerBaseUrl.trim()
      ? { nvidiaRoute: 'auto' }
      : {}),
  })

function parseConfig(raw: string | null, provider: ProviderId) {
  try {
    const data: unknown = JSON.parse(raw ?? 'null')
    if (
      data &&
      typeof data === 'object' &&
      'provider' in data &&
      data.provider === provider &&
      'providerBaseUrl' in data &&
      typeof data.providerBaseUrl === 'string' &&
      'providerModel' in data &&
      typeof data.providerModel === 'string'
    ) {
      return fromSavedConfig(
        {
          provider,
          providerBaseUrl: data.providerBaseUrl,
          providerModel: data.providerModel,
        },
        'nvidiaRoute' in data && data.nvidiaRoute === 'auto'
      )
    }
  } catch {
    /* Older profiles may only contain the three separate settings. */
  }
  return undefined
}
const storedProvider = readLocal('chat-demo:provider')
export const initialConnection =
  (storedProvider === 'nvidia' && parseConfig(readLocal(configSlot('nvidia')), 'nvidia')) ||
  fromSavedConfig(
    {
      provider: isProviderId(storedProvider) ? storedProvider : 'deepseek',
      providerBaseUrl: readLocal('chat-demo:provider-base-url') ?? '',
      providerModel: readLocal('chat-demo:provider-model') ?? '',
    },
    false
  )
const connections = new Map<ProviderId, ModelConnection>()
export const connectionFor = (id: ProviderId) => connections.get(id) ?? defaultConnection(id)
export const keyFromCache = (config: ModelConnection) => readLocal(apiKeyScope(config)) || null

type Action = 'read' | 'seed' | 'save'
async function entry(action: Action, scope: string, value?: string): Promise<string | null> {
  const bridge = nativeStore() && getDesktopBridge()
  if (!bridge) {
    const existing = localStorage.getItem(scope)
    if (action === 'read' || (action === 'seed' && existing !== null)) {
      return existing
    }
    if (value === undefined) {
      throw new Error('Missing model setting')
    }
    localStorage.setItem(scope, value)
    return action === 'seed' ? value : null
  }
  const id = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    const done = () => {
      bridge.removeEventListener('message', receive)
      clearTimeout(timer)
    }
    const receive = (event: MessageEvent) => {
      const data = event.data
      if (data?.channel !== 'model-settings' || data.id !== id) {
        return
      }
      done()
      if (data.error || (data.value !== null && typeof data.value !== 'string')) {
        reject(new Error('model storage'))
      } else {
        resolve(data.value)
      }
    }
    const timer = setTimeout(() => {
      done()
      reject(new Error('model storage timeout'))
    }, 15000)
    bridge.addEventListener('message', receive)
    try {
      bridge.postMessage({
        Type: 'model-settings',
        Id: id,
        Action: action,
        Scope: scope,
        ...(value !== undefined ? { Value: value } : {}),
      })
    } catch {
      done()
      reject(new Error('model storage'))
    }
  })
}

export function readModelKey(config: ModelConnection) {
  return entry('read', apiKeyScope(config)).then((key) => key || null)
}

// Migrate only to the provider and endpoint associated with the old profile.
async function migrateKey(oldSlot: string, newSlot: string) {
  const key = readLocal(oldSlot)
  if (!key || (!nativeStore() && oldSlot === newSlot)) {
    return
  }
  await entry('seed', newSlot, key)
  if (readLocal(oldSlot) === key) {
    localStorage.removeItem(oldSlot)
  }
}

export async function restoreModelPreferences() {
  const config = initialConnection
  const original = readLocal(keyPrefix)
  const hasLegacySelection = Boolean(
    isProviderId(storedProvider) || config.providerBaseUrl || config.providerModel || original
  )
  const oldScope = keyPrefix + ':' + config.provider
  const scope = apiKeyScope(config)
  // Move scoped entries before the oldest single-key format so an older key cannot replace a newer one.
  if (nativeStore()) {
    const keys = Object.keys(localStorage).filter((s) =>
      /^chat-demo:api-key:(?:nvidia|deepseek|modelscope|custom)(?::.+)?$/.test(s)
    )
    for (const slot of keys) {
      if (slot === oldScope && scope !== oldScope) {
        continue
      }
      if (slot === keyPrefix + ':custom') {
        continue
      }
      await migrateKey(slot, slot)
    }
  }
  if (scope !== oldScope && config.providerBaseUrl.trim()) {
    await migrateKey(oldScope, scope)
  }
  if (original) {
    const legacyScope =
      original.startsWith('nvapi-') && config.provider !== 'nvidia' ? keyPrefix + ':nvidia' : scope
    if (
      (legacyScope !== keyPrefix + ':nvidia' || original.startsWith('nvapi-')) &&
      (config.provider !== 'custom' ||
        !!config.providerBaseUrl.trim() ||
        legacyScope === keyPrefix + ':nvidia')
    ) {
      await migrateKey(keyPrefix, legacyScope)
    }
  }
  const profiles = Object.keys(PROVIDER_PRESETS) as ProviderId[]
  await Promise.all(
    profiles.map(async (id) => {
      const previous = connections.get(id)
      const snapshot =
        parseConfig(readLocal(configSlot(id)), id) ??
        (hasLegacySelection && id === config.provider ? config : undefined)
      const stored = snapshot
        ? await entry('seed', configSlot(id), serializeConnection(snapshot))
        : await entry('read', configSlot(id))
      const restored = parseConfig(stored, id)
      if (restored && connections.get(id) === previous) {
        connections.set(id, restored)
      }
    })
  )
  const active = hasLegacySelection
    ? await entry('seed', activeSlot, config.provider)
    : await entry('read', activeSlot)
  const connection = connectionFor(isProviderId(active) ? active : config.provider)
  return { connection, apiKey: await readModelKey(connection) }
}

let writes: Promise<unknown> = Promise.resolve()
function enqueue<T>(operation: () => Promise<T>) {
  const promise = writes.then(operation, operation)
  writes = promise.catch(() => {})
  return promise
}
export function saveModelConnection(config: ModelConnection) {
  connections.set(config.provider, config)
  try {
    localStorage.setItem('chat-demo:provider', config.provider)
    localStorage.setItem('chat-demo:provider-base-url', config.providerBaseUrl)
    localStorage.setItem('chat-demo:provider-model', config.providerModel)
  } catch {
    /* The native store can persist independently of the web cache. */
  }
  return enqueue(async () => {
    await entry('save', configSlot(config.provider), serializeConnection(config))
    await entry('save', activeSlot, config.provider)
  })
}

export function saveModelKey(config: ModelConnection, key: string | null) {
  const scope = apiKeyScope(config)
  return enqueue(async () => {
    // Keep an explicit empty entry when forgotten so an older WebView cannot re-import a revoked key.
    await entry('save', scope, key ?? '')
    if (nativeStore()) {
      try {
        localStorage.removeItem(scope)
      } catch {
        /* Native storage has already acknowledged the write. */
      }
    }
  })
}
