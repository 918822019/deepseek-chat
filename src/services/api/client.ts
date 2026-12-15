import { translate, type TranslationMessage } from '../../i18n/index.js'
import { readMessageEvent } from './parseEvent.js'
import { useSettings } from '../settings.js'
import { logError, logWarn } from '../logReporter.js'
import { redactUrl } from '../../../proxy/log-redact.mjs'
import { nativeReasoningParams, type ReasoningEffort } from './modelCapabilities.js'
import { streamOpenAI, type OpenAIProvider } from './openai.js'
import { resolveProvider } from './providers.js'
import { readServerSentEvents } from './sse.js'
import { fetchWithDesktopNvidia, remoteNvidiaBrowser } from './webview2.js'
import { NVIDIA_BASE_URL, nvidiaChatIssue, nvidiaRequest } from './nvidiaEndpoint.js'
import { detectNvidiaRoute, invalidateNvidiaRoute } from './nvidiaRoute.js'
import { chatModelIds } from './modelCatalog.js'
import type {
  ApiErrorBody,
  CreateMessageRequest,
  FileObject,
  FilePurpose,
  MessageStreamEvent,
} from './types.js'

/** 构建期 API 地址，默认 https://api.deepseek.com；本地开发支持开发服务器代理 */
export const API_ORIGIN = __API_ORIGIN__
/** Anthropic 兼容接口的前缀 */
const ANTHROPIC_BASE_URL = `${API_ORIGIN}/anthropic/v1`
/** 引用 Files API 上传的图片、调用 Anthropic 兼容 Files API 时必须携带 */
const FILES_BETA = 'files-api-2025-04-14'

export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      if (response.status === 401 && body.error.code === 'app_session_required') {
        return new ApiError(kind, { key: 'nvidiaRelaySignInRequired' }, response.status)
      }
      message = body.error.message
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status)
}

export const request = async (url: string, init: RequestInit): Promise<Response> => {
  const provider = useSettings.getState().provider
  init.signal?.throwIfAborted()
  let response: Response
  try {
    response = await fetchWithDesktopNvidia(url, init)
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    invalidateNvidiaRoute(url)
    logError('api.request', error, {
      phase: 'network',
      provider,
      method: init.method ?? 'GET',
      url: redactUrl(url),
    })
    if (
      url.startsWith(NVIDIA_BASE_URL + '/') &&
      nvidiaRequest(url, init.method) &&
      remoteNvidiaBrowser()
    ) {
      throw new ApiError('network', { key: 'nvidiaDirectUnavailable' })
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    const error = await readErrorResponse(response)
    init.signal?.throwIfAborted()
    if (response.status >= 500) {
      invalidateNvidiaRoute(url)
    }
    // 401/402/429 等由用户处理（密钥、余额、限流），不算缺陷；其余失败才上报
    if (response.status >= 500 || [400, 404, 422].includes(response.status)) {
      const report = response.status >= 500 ? logError : logWarn
      report('api.request', error, {
        phase: 'http',
        status: response.status,
        provider,
        method: init.method ?? 'GET',
        url: redactUrl(url),
      })
    }
    if (provider === 'nvidia' && url.endsWith('/chat/completions')) {
      const issue = nvidiaChatIssue(response.status, error.message)
      if (issue) {
        throw new ApiError('http', { key: issue }, response.status)
      }
    }
    throw error
  }
  return response
}

const anthropicHeaders = (apiKey: string, beta: boolean): Record<string, string> => ({
  // DeepSeek 兼容接口的鉴权方式，也可使用 Authorization: Bearer。
  'x-api-key': apiKey,
  // Files API 和通过 file_id 引用图片时必传；纯文本聊天无需携带。
  ...(beta ? { 'anthropic-beta': FILES_BETA } : {}),
})

/** 当前选择的非 DeepSeek 后端；DeepSeek 时为 null */
const activeProvider = () => {
  const { provider, providerBaseUrl, providerModel } = useSettings.getState()
  return resolveProvider(provider, { baseUrl: providerBaseUrl, model: providerModel })
}

const requestModels = (
  baseUrl: string,
  apiKey: string | null,
  signal?: AbortSignal,
  automatic = false
) =>
  request(`${baseUrl.replace(/\/+$/, '')}/models`, {
    method: 'GET',
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
    ...(automatic ? { credentials: 'omit', redirect: 'error' } : {}),
    signal,
  })

async function routedProvider(provider: OpenAIProvider | null, signal?: AbortSignal) {
  if (!provider?.autoNvidia) {
    return provider
  }
  const route = await detectNvidiaRoute(signal)
  signal?.throwIfAborted()
  if (!route) {
    throw new ApiError('network', { key: 'nvidiaAutoUnavailable' })
  }
  return { ...provider, baseUrl: route.baseUrl }
}

// NVIDIA publishes its catalog without authentication. Verify a saved key with
// one short, user-initiated chat and require output from the selected model.
export const verifyApiKey = async (apiKey: string, signal = AbortSignal.timeout(90000)) => {
  const isNvidia = useSettings.getState().provider === 'nvidia'
  const provider = await routedProvider(activeProvider(), signal)
  if (isNvidia && provider) {
    const response = await request(provider.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      signal,
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        model: provider.model,
        messages: [{ role: 'user', content: '回复 OK' }],
        stream: false,
      }),
    })
    const choice = (await response.json())?.choices?.[0]
    const msg = choice?.message
    if (typeof msg?.content === 'string' && msg.content.trim()) {
      return 'reply'
    }
    if (typeof msg?.reasoning_content === 'string' && msg.reasoning_content.trim()) {
      return 'thinking'
    }
    throw new ApiError('protocol', { key: 'nvidiaTestEmpty' })
  }
  const response = await requestModels(
    provider?.baseUrl ?? API_ORIGIN,
    apiKey,
    signal,
    provider?.autoNvidia
  )
  void response.body?.cancel().catch(() => {})
  return 'models'
}

export const listChatModels = async (
  baseUrl: string,
  apiKey: string | null,
  signal: AbortSignal,
  automatic = false,
  onCatalog?: (data: unknown) => void
) => {
  const response = await requestModels(baseUrl, apiKey, signal, automatic)
  const data: unknown = await response.json().catch(() => null)
  signal.throwIfAborted()
  const models = chatModelIds(data)
  if (!models) {
    throw new ApiError('protocol', '')
  }
  onCatalog?.(data)
  return models
}

/**
 * POST /anthropic/v1/files 上传附件（不设过期时间，会话里的历史附件一直可用）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 */
export const uploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> => {
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', file)
  const response = await request(`${ANTHROPIC_BASE_URL}/files`, {
    method: 'POST',
    headers: anthropicHeaders(apiKey, true),
    body: form,
    signal,
  })
  const result = (await response.json()) as FileObject | null
  if (typeof result?.id !== 'string' || !result.id.trim()) {
    throw new ApiError('protocol', { key: 'uploadFileStatusFailed' })
  }
  return result
}

/** DELETE /anthropic/v1/files/{file_id} */
export const deleteFile = async (apiKey: string, fileId: string): Promise<void> => {
  await request(`${ANTHROPIC_BASE_URL}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: anthropicHeaders(apiKey, true),
  })
}

const hasFile = (body: CreateMessageRequest) =>
  body.messages.some(
    (message) =>
      typeof message.content !== 'string' &&
      message.content.some((block) => block.type === 'image' || block.type === 'document')
  )

/**
 * POST /anthropic/v1/messages（stream: true），逐个产出流式事件，收到 message_stop 时结束。
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal,
  {
    requireComplete = false,
    provider = activeProvider(),
    reasoningEffort,
  }: {
    requireComplete?: boolean
    provider?: OpenAIProvider | null
    reasoningEffort?: ReasoningEffort
  } = {}
): AsyncGenerator<MessageStreamEvent> {
  const connection = await routedProvider(provider, signal)
  if (connection) {
    yield* streamOpenAI(connection, apiKey, body, signal, request, requireComplete, reasoningEffort)
    return
  }
  const response = await request(`${ANTHROPIC_BASE_URL}/messages`, {
    method: 'POST',
    headers: {
      ...anthropicHeaders(apiKey, hasFile(body)),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      model: body.model,
      system: body.system,
      messages: body.messages,
      tools: body.tools,
      safety_check: body.safety_check,
      title: body.title,
      ...nativeReasoningParams(body.thinking.type === 'enabled', reasoningEffort),
      stream: true,
    }),
    signal,
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || contentType.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
    throw await readErrorResponse(response, 'protocol', '')
  }
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName !== 'error') {
        continue
      }
    }
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
    }
    if (eventName === 'error') {
      throw new ApiError('stream', data)
    }
    const event = readMessageEvent(payload)
    if (!event) {
      continue
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  // 服务端没有提供错误内容时保持为空，不推测断流原因。
  throw new ApiError('interrupted', '')
}
