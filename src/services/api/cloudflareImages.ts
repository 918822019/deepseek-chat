import { getDesktopBridge } from '../desktopBridge.js'

const channel = 'cloudflare-images'
const errorKeys = [
  'imageBusy',
  'imageCapacity',
  'imageCanceled',
  'imageConnectionInvalid',
  'imageConnectionRequired',
  'imageGenerationFailed',
  'imageModelUnavailable',
  'imageNetwork',
  'imagePromptInvalid',
  'imageQuota',
  'imageResponseInvalid',
  'imageStorage',
  'imageTimeout',
  'imageUnauthorized',
] as const

export class CloudflareImageError extends Error {
  readonly key: (typeof errorKeys)[number]

  constructor(key: (typeof errorKeys)[number]) {
    super(key)
    this.key = key
  }
}

export const cloudflarePromptLimit = 2048
export const validCloudflareAccountId = (value: string) => /^[\da-f]{32}$/i.test(value.trim())
export const validCloudflareToken = (value: string) => /^[A-Za-z0-9_-]{32,200}$/.test(value.trim())

export const supportsCloudflareImages = () =>
  (window as Window & { __workspaceCloudflareImages?: number }).__workspaceCloudflareImages === 1 &&
  Boolean(getDesktopBridge())

type Action = 'status' | 'configure' | 'generate'
type Request = { AccountId?: string; ApiToken?: string; Content?: string }
export type CloudflareImageConnection = { accountId: string | null }

function call<T>(action: Action, payload: Request, signal: AbortSignal) {
  const bridge = supportsCloudflareImages() && getDesktopBridge()
  if (!bridge) {
    return Promise.reject(new CloudflareImageError('imageGenerationFailed'))
  }
  if (signal.aborted) {
    return Promise.reject(new CloudflareImageError('imageCanceled'))
  }

  const id = crypto.randomUUID()
  return new Promise<T>((resolve, reject) => {
    const finish = () => {
      bridge.removeEventListener('message', receive)
      signal.removeEventListener('abort', abort)
      clearTimeout(timer)
    }
    const cancel = (key: 'imageCanceled' | 'imageTimeout') => {
      finish()
      try {
        bridge.postMessage({ Type: channel, Id: id, Action: 'cancel' })
      } catch {
        // The window can close while an operation is pending.
      }
      reject(new CloudflareImageError(key))
    }
    const abort = () => cancel('imageCanceled')
    const receive = (event: MessageEvent<unknown>) => {
      const reply = event.data as {
        channel?: string
        id?: string
        error?: string
        value?: T
      } | null
      if (reply?.channel !== channel || reply.id !== id) {
        return
      }
      finish()
      if (reply.error || reply.value === undefined) {
        const key = errorKeys.find((item) => item === reply.error) ?? 'imageGenerationFailed'
        reject(new CloudflareImageError(key))
      } else {
        resolve(reply.value)
      }
    }
    const timer = window.setTimeout(
      () => cancel('imageTimeout'),
      action === 'generate' ? 70_000 : 20_000
    )
    bridge.addEventListener('message', receive)
    signal.addEventListener('abort', abort, { once: true })
    try {
      bridge.postMessage({ Type: channel, Id: id, Action: action, ...payload })
    } catch {
      finish()
      reject(new CloudflareImageError('imageGenerationFailed'))
    }
  })
}

export const readCloudflareImageConnection = (signal: AbortSignal) =>
  call<CloudflareImageConnection>('status', {}, signal)

export const configureCloudflareImages = (accountId: string, token: string, signal: AbortSignal) =>
  call<CloudflareImageConnection>(
    'configure',
    { AccountId: accountId.trim(), ApiToken: token.trim() },
    signal
  )

export async function generateCloudflareImage(prompt: string, signal: AbortSignal) {
  const result = await call<{ jpeg: string }>('generate', { Content: prompt.trim() }, signal)
  try {
    if (typeof result.jpeg !== 'string') {
      throw new Error('Missing JPEG')
    }
    const bytes = Uint8Array.from(atob(result.jpeg), (char) => char.charCodeAt(0))
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
      throw new Error('Invalid JPEG')
    }
    return new Blob([bytes], { type: 'image/jpeg' })
  } catch {
    throw new CloudflareImageError('imageResponseInvalid')
  }
}
