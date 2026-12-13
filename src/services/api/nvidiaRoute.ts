import { getDesktopBridge } from '../desktopBridge.js'
import { isLocalNvidiaAddress, NVIDIA_BASE_URL } from './nvidiaEndpoint.js'
import { fetchWithDesktopNvidia, hasLocalNvidiaServer } from './webview2.js'

export type NvidiaRoute = {
  kind: 'local' | 'direct' | 'relay'
  baseUrl: string
}

// The empty request exercises the same CORS preflight as a chat. It contains no key,
// model or messages. Only a recognizable API validation/auth response confirms the path.
async function acceptsChat(baseUrl: string) {
  try {
    const response = await fetchWithDesktopNvidia(baseUrl + '/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: '',
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: '{}',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(4500),
    })
    if (![400, 401, 422].includes(response.status)) {
      void response.body?.cancel().catch(() => {})
      return false
    }
    const body = await response.json()
    return (
      typeof body?.error?.message === 'string' ||
      typeof body?.detail === 'string' ||
      Array.isArray(body?.detail)
    )
  } catch {
    return false
  }
}

function configuredRelay() {
  const baseUrl = __NVIDIA_RELAY_BASE_URL__?.trim().replace(/\/+$/, '')
  if (!baseUrl || baseUrl === NVIDIA_BASE_URL) {
    return null
  }
  try {
    const url = new URL(baseUrl, location.origin)
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.origin === location.origin))
    ) {
      return null
    }
    return baseUrl
  } catch {
    return null
  }
}

async function findRoute(): Promise<NvidiaRoute | null> {
  const local = Boolean(getDesktopBridge()) || (await hasLocalNvidiaServer())
  if (await acceptsChat(NVIDIA_BASE_URL)) {
    return { kind: local ? 'local' : 'direct', baseUrl: NVIDIA_BASE_URL }
  }
  const relay = configuredRelay()
  if (relay && !(local && isLocalNvidiaAddress(relay)) && (await acceptsChat(relay))) {
    return { kind: 'relay', baseUrl: relay }
  }
  return null
}

type Detection = {
  promise: Promise<NvidiaRoute | null>
  route?: NvidiaRoute | null
  expires: number
}
let last: Detection | undefined

export function detectNvidiaRoute(signal?: AbortSignal): Promise<NvidiaRoute | null> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason)
  }
  if (!last || Date.now() >= last.expires) {
    const entry: Detection = { promise: findRoute().catch(() => null), expires: Infinity }
    last = entry
    void entry.promise.then((route) => {
      entry.route = route
      entry.expires = Date.now() + (route ? 60000 : 10000)
    })
  }
  const { promise } = last
  if (!signal) {
    return promise
  }
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason)
    signal.addEventListener('abort', aborted, { once: true })
    void promise.then((route) => {
      signal.removeEventListener('abort', aborted)
      resolve(route)
    })
  })
}

export function invalidateNvidiaRoute(failedUrl?: string) {
  const base = last?.route?.baseUrl
  if (
    !failedUrl ||
    (base && (failedUrl === base + '/models' || failedUrl === base + '/chat/completions'))
  ) {
    last = undefined
  }
}
