import { getDesktopBridge } from './desktopBridge.js'

const channel = 'desktop-proxy'
type ProxyWindow = Window & {
  __workspaceDesktopProxy?: number
  __workspaceDesktopProxyRestart?: number
}
export type DesktopProxySettings = { address: string; active: string }

export const supportsDesktopProxy = () =>
  (window as ProxyWindow).__workspaceDesktopProxy === 1 && Boolean(getDesktopBridge())

export const supportsDesktopProxyRestart = () =>
  supportsDesktopProxy() && (window as ProxyWindow).__workspaceDesktopProxyRestart === 1

export const desktopProxySettings = (address?: string) =>
  requestDesktopProxy(address === undefined ? 'read' : 'save', address)

export const restartDesktopProxy = (address: string) => requestDesktopProxy('restart', address)

async function requestDesktopProxy(
  action: 'read' | 'save' | 'restart',
  address?: string
): Promise<DesktopProxySettings> {
  const bridge = getDesktopBridge()
  if (!bridge) {
    throw new Error('storage')
  }
  const id = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    const done = () => {
      bridge.removeEventListener('message', receive)
      clearTimeout(timer)
    }
    const receive = ({ data }: MessageEvent) => {
      if (data?.channel !== channel || data.id !== id) {
        return
      }
      done()
      if (typeof data.value?.address === 'string' && typeof data.value.active === 'string') {
        resolve(data.value)
      } else {
        reject(new Error(data.error === 'invalid' ? 'invalid' : 'storage'))
      }
    }
    const timer = setTimeout(() => {
      done()
      reject(new Error('storage'))
    }, 10000)
    bridge.addEventListener('message', receive)
    try {
      bridge.postMessage({
        Type: channel,
        Id: id,
        Action: action,
        Value: address,
      })
    } catch {
      done()
      reject(new Error('storage'))
    }
  })
}
