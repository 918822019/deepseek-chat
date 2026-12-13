import { NVIDIA_LOCAL_PATH, NVIDIA_PARSE_PATH, NVIDIA_PARSE_URL } from './nvidiaEndpoint.js'
import { fetchWithDesktopNvidia, remoteNvidiaBrowser } from './webview2.js'

export async function parseNvidiaPage(image: Blob, apiKey: string, signal: AbortSignal) {
  const relay = __NVIDIA_RELAY_BASE_URL__?.trim().replace(/\/+$/, '') || NVIDIA_LOCAL_PATH
  const url = remoteNvidiaBrowser() ? relay + NVIDIA_PARSE_PATH : NVIDIA_PARSE_URL
  const body = new FormData()
  body.set('document', image, 'page.jpg')
  const response = await fetchWithDesktopNvidia(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    body,
    credentials: 'same-origin',
    redirect: 'error',
    signal,
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw new Error(`Nemotron Parse HTTP ${response.status}`)
  }
  const result: { content?: unknown; finish_reason?: unknown } = await response.json()
  if (typeof result?.content !== 'string' || typeof result.finish_reason !== 'string') {
    throw new Error('Invalid Nemotron Parse response')
  }
  return {
    content: result.content.replace(/<(?:[xy]_\d+(?:\.\d+)?|class_[\w-]+)>/g, '').trim(),
    truncated: result.finish_reason !== 'stop',
  }
}
