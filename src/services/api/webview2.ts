import { getDesktopBridge, isMacDesktop } from '../desktopBridge.js'
import { NVIDIA_BASE_URL, NVIDIA_LOCAL_PATH, NVIDIA_PARSE_URL, nvidiaRequest } from './nvidiaEndpoint.js'

type RelayEvent =
  | { id: string; type: 'headers'; status: number; contentType: string | null }
  | { id: string; type: 'chunk'; data: string }
  | { id: string; type: 'end' }
  | { id: string; type: 'error'; message: string }

const loopbackWeb = () =>
  (location.protocol === 'http:' || location.protocol === 'https:') &&
  ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)

export const remoteNvidiaBrowser = () => !getDesktopBridge() && !loopbackWeb()

let localServer: Promise<boolean> | undefined

// The portable and self-hosted web server marks its index. Check on loopback only,
// without sending credentials, before routing an official NVIDIA request through it.
export function hasLocalNvidiaServer(): Promise<boolean> {
  if (!loopbackWeb()) {
    return Promise.resolve(false)
  }
  return (localServer ??= fetch('/', {
    method: 'HEAD',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(2500),
  }).then(
    (response) => response.ok && response.headers.get('X-Chat-Demo-Web') === '1',
    () => {
      localServer = undefined
      return false
    }
  ))
}

export function fetchWithDesktopNvidia(url: string, init: RequestInit): Promise<Response> {
  const bridge = getDesktopBridge()
  const request = nvidiaRequest(url, init.method)
  if (
    !bridge &&
    request &&
    (url.startsWith(NVIDIA_BASE_URL + '/') || url === NVIDIA_PARSE_URL) &&
    loopbackWeb()
  ) {
    return hasLocalNvidiaServer().then((supported) =>
      supported
        ? fetch(request.path, { ...init, credentials: 'omit', redirect: 'error' })
        : fetch(url, init)
    )
  }
  if (!bridge || !request) {
    const origin = location.origin
    const path = url.startsWith(origin + '/') ? url.slice(origin.length) : url
    // The hosted relay uses the site's login cookie alongside NVIDIA's bearer key.
    if (
      !bridge &&
      !loopbackWeb() &&
      path.startsWith(NVIDIA_LOCAL_PATH + '/') &&
      nvidiaRequest(path, init.method)
    ) {
      return fetch(url, { ...init, credentials: 'same-origin', redirect: 'error' })
    }
    return fetch(url, init)
  }
  if (isMacDesktop()) {
    const headers = new Headers(init.headers)
    headers.set('X-Workspace-Relay', '1')
    return fetch(request.path, { ...init, headers, credentials: 'omit', redirect: 'error' })
  }
  if (request.route === 'parse') {
    // The WebView2 bridge carries JSON, so preserve the multipart bytes and boundary together.
    const multipart = new Response(init.body)
    return multipart.arrayBuffer().then((body) => {
      const bytes = new Uint8Array(body)
      let binary = ''
      for (let offset = 0; offset < bytes.length; offset += 8192) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
      }
      return sendDesktopNvidia(
        bridge,
        request.route,
        init,
        btoa(binary),
        multipart.headers.get('Content-Type')
      )
    })
  }
  return sendDesktopNvidia(
    bridge,
    request.route,
    init,
    typeof init.body === 'string' ? init.body : null
  )
}

function sendDesktopNvidia(
  bridge: NonNullable<ReturnType<typeof getDesktopBridge>>,
  route: string,
  init: RequestInit,
  body: string | null,
  contentType?: string | null
): Promise<Response> {
  const { signal } = init
  if (signal?.aborted) {
    return Promise.reject(signal.reason)
  }
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID()
    let controller: ReadableStreamDefaultController<Uint8Array>
    let responseStarted = false
    let timeout: ReturnType<typeof setTimeout>
    const resetTimeout = () => {
      clearTimeout(timeout)
      timeout = setTimeout(() => {
        fail(new Error('Desktop relay timed out'))
        cancel()
      }, 180_000)
    }
    const cleanup = () => {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      bridge.removeEventListener('message', receive)
    }
    const cancel = () => {
      cleanup()
      try {
        bridge.postMessage({ Id: id, Type: 'cancel' })
      } catch {
        // The WebView may have closed during cancellation.
      }
    }
    const fail = (error: unknown) => {
      cleanup()
      if (responseStarted) {
        controller.error(error)
      } else {
        reject(error)
      }
    }
    const abort = () => {
      fail(signal?.reason)
      cancel()
    }
    const stream = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value
      },
      cancel,
    })
    const receive = (event: MessageEvent<unknown>) => {
      const data = event.data as RelayEvent | null
      if (data?.id !== id) {
        return
      }
      try {
        resetTimeout()
        handle(data)
      } catch (error) {
        fail(error)
        cancel()
      }
    }
    const handle = (data: RelayEvent) => {
      if (
        (data.type === 'headers' && responseStarted) ||
        (!responseStarted && (data.type === 'chunk' || data.type === 'end'))
      ) {
        throw new Error('Unexpected desktop relay event')
      }
      switch (data.type) {
        case 'headers': {
          const { status, contentType } = data
          const body = status === 204 || status === 205 ? null : stream
          resolve(
            new Response(body, {
              status,
              headers: contentType ? { 'Content-Type': contentType } : {},
            })
          )
          responseStarted = true
          break
        }
        case 'chunk':
          controller.enqueue(Uint8Array.from(atob(data.data), (byte) => byte.charCodeAt(0)))
          break
        case 'end':
          controller.close()
          cleanup()
          break
        case 'error':
          fail(new Error(data.message))
          break
      }
    }
    resetTimeout()
    bridge.addEventListener('message', receive)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      bridge.postMessage({
        Id: id,
        Type: 'request',
        Route: route,
        Authorization: new Headers(init.headers).get('Authorization'),
        Body: body,
        ...(contentType ? { ContentType: contentType } : {}),
      })
    } catch (error) {
      fail(error)
    }
  })
}
