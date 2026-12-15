import { create } from 'zustand'
import { getAccountSessionHeaders } from './appAuth.js'
import { getDesktopBridge } from './desktopBridge.js'
import { loggedFetch } from './logReporter.js'
import { isRecipientId, setReportAccount, useReportAccount } from './reportSharing.js'

export type PublishKind = 'task' | 'chat' | 'notes' | 'book'
export type PublishVisibility = 'public' | 'passcode'
export type PublishTtl = 'never' | '1d' | '7d' | '30d' | '90d'
export type PublishBackendMode = 'auto' | 'web' | 'history'

export const PUBLISH_MAX_CONTENT_BYTES = 1800 * 1024

const REQUEST_TIMEOUT_MS = 20_000
const WRITE_TIMEOUT_MS = 35_000
const RETRY_DELAY_MS = 400
const VALID_KINDS = new Set<PublishKind>(['task', 'chat', 'notes', 'book'])
const SLUG_RE = /^[a-z0-9]{12,32}$/

export type PublishedItem = {
  slug: string
  kind: PublishKind
  title: string
  summary: string
  visibility: PublishVisibility
  expiresAt: number | null
  createdAt: number
  updatedAt: number
  views: number
  size: number
  sourceRef: string
  url: string
}

export type PublishedDetail = PublishedItem & {
  content: string
}

export type PublishDraft = {
  kind: PublishKind
  title: string
  summary?: string
  content: string
  sourceRef?: string
  supportsThinkingToggle?: boolean
  initialIncludeThinking?: boolean
  buildContent?: (options: { includeThinking: boolean }) => string
  editing?: PublishedDetail
}

export type PublishBackendConfig = {
  mode: PublishBackendMode
  customBaseUrl: string
}

export type PublishTarget = {
  kind: 'web' | 'history'
  apiBase: string
  label: string
  requiresHistoryKey: boolean
  historyBaseUrl?: string
  invalidCustomUrl: boolean
}

export class RemotePublishError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly needsAuth = false,
    readonly retryable = false
  ) {
    super(message)
    this.name = 'RemotePublishError'
  }
}

const CONFIG_STORAGE_KEY = 'deepseek-chat:remote-publish-config:v1'
const APP_ACCESS_KEY_STORAGE = 'deepseek-chat:app-access-key:v1'
const DEFAULT_WEB_ORIGIN = 'https://deepseek-chat.cipherchat1.dpdns.org'
const DEFAULT_HISTORY_BASE = 'https://deepseek-history.cipherchat1.dpdns.org/deepseek-history/v1'
const PASSCODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

let historyTokenTimer: ReturnType<typeof setTimeout> | undefined
let refreshSeq = 0
let activeRefreshController: AbortController | null = null

function loadConfig(): PublishBackendConfig {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY)
    if (!raw) {
      return { mode: 'auto', customBaseUrl: '' }
    }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { mode: 'auto', customBaseUrl: '' }
    }
    const record = parsed as Record<string, unknown>
    const mode =
      record.mode === 'web' || record.mode === 'history' || record.mode === 'auto'
        ? record.mode
        : 'auto'
    const customBaseUrl = typeof record.customBaseUrl === 'string' ? record.customBaseUrl.trim() : ''
    return { mode, customBaseUrl }
  } catch {
    return { mode: 'auto', customBaseUrl: '' }
  }
}

function saveConfig(config: PublishBackendConfig) {
  try {
    localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config))
  } catch {
    // Keep config in memory if storage is unavailable.
  }
}

function getStoredAppAccessKey(): string {
  try {
    return localStorage.getItem(APP_ACCESS_KEY_STORAGE) || ''
  } catch {
    return ''
  }
}

export function normalizePublishBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) {
    return ''
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return ''
    }
    if (parsed.username || parsed.password) {
      return ''
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '')
  } catch {
    return ''
  }
}

export function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') {
    return false
  }
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function parsePublishedItem(raw: unknown): PublishedItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const obj = raw as Record<string, unknown>
  if (
    typeof obj.slug !== 'string' ||
    !SLUG_RE.test(obj.slug) ||
    typeof obj.kind !== 'string' ||
    !VALID_KINDS.has(obj.kind as PublishKind) ||
    typeof obj.title !== 'string' ||
    !isSafeHttpUrl(obj.url)
  ) {
    return null
  }
  const visibility: PublishVisibility = obj.visibility === 'passcode' ? 'passcode' : 'public'
  const expiresAt =
    typeof obj.expiresAt === 'number' && Number.isFinite(obj.expiresAt) ? obj.expiresAt : null
  const createdAt =
    typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? obj.createdAt : Date.now()
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : createdAt
  const views =
    typeof obj.views === 'number' && Number.isFinite(obj.views) && obj.views >= 0
      ? Math.floor(obj.views)
      : 0
  const size =
    typeof obj.size === 'number' && Number.isFinite(obj.size) && obj.size >= 0
      ? Math.floor(obj.size)
      : 0
  return {
    slug: obj.slug,
    kind: obj.kind as PublishKind,
    title: obj.title,
    summary: typeof obj.summary === 'string' ? obj.summary : '',
    visibility,
    expiresAt,
    createdAt,
    updatedAt,
    views,
    size,
    sourceRef: typeof obj.sourceRef === 'string' ? obj.sourceRef : '',
    url: obj.url,
  }
}

function parsePublishedDetail(raw: unknown): PublishedDetail | null {
  const item = parsePublishedItem(raw)
  if (!item) {
    return null
  }
  const content = (raw as Record<string, unknown>).content
  if (typeof content !== 'string') {
    return null
  }
  return { ...item, content }
}

function isStaticHostedClient(): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  const { protocol, hostname } = window.location
  if (protocol === 'file:' || protocol === 'capacitor:') {
    return true
  }
  if (hostname.endsWith('.github.io') || hostname === 'chat-demo.localhost') {
    return true
  }
  return false
}

export function resolvePublishTarget(config: PublishBackendConfig): PublishTarget {
  const rawCustom = config.customBaseUrl.trim()
  const custom = normalizePublishBaseUrl(rawCustom)
  const invalidCustomUrl = Boolean(rawCustom && !custom)
  const configuredHistory = __HISTORY_BASE_URL__ || DEFAULT_HISTORY_BASE
  const desktop = Boolean(getDesktopBridge())

  if (config.mode === 'history') {
    const base = custom || configuredHistory
    const apiBase = base.endsWith('/publications') ? base : `${base}/publications`
    return {
      kind: 'history',
      apiBase,
      label: base,
      requiresHistoryKey: true,
      historyBaseUrl: base.replace(/\/publications$/, ''),
      invalidCustomUrl,
    }
  }

  if (config.mode === 'web') {
    const origin = custom || (desktop ? DEFAULT_WEB_ORIGIN : '')
    const apiBase = origin ? `${origin}/api/publish` : '/api/publish'
    const label =
      origin || (typeof window !== 'undefined' ? window.location.origin : DEFAULT_WEB_ORIGIN)
    return {
      kind: 'web',
      apiBase,
      label,
      requiresHistoryKey: false,
      invalidCustomUrl,
    }
  }

  // Auto mode: use custom URL if supplied, otherwise match the active runtime environment.
  if (custom) {
    const looksHistory = /\/deepseek-history\/v1(\/publications)?$/i.test(custom)
    if (looksHistory) {
      const base = custom.replace(/\/publications$/, '')
      return {
        kind: 'history',
        apiBase: `${base}/publications`,
        label: base,
        requiresHistoryKey: true,
        historyBaseUrl: base,
        invalidCustomUrl: false,
      }
    }
    return {
      kind: 'web',
      apiBase: `${custom}/api/publish`,
      label: custom,
      requiresHistoryKey: false,
      invalidCustomUrl: false,
    }
  }

  if (desktop) {
    return {
      kind: 'web',
      apiBase: `${DEFAULT_WEB_ORIGIN}/api/publish`,
      label: DEFAULT_WEB_ORIGIN,
      requiresHistoryKey: false,
      invalidCustomUrl,
    }
  }

  if (isStaticHostedClient()) {
    return {
      kind: 'history',
      apiBase: `${configuredHistory}/publications`,
      label: configuredHistory,
      requiresHistoryKey: true,
      historyBaseUrl: configuredHistory,
      invalidCustomUrl,
    }
  }

  return {
    kind: 'web',
    apiBase: '/api/publish',
    label: typeof window !== 'undefined' ? window.location.origin : DEFAULT_WEB_ORIGIN,
    requiresHistoryKey: false,
    invalidCustomUrl,
  }
}

export function generatePublishPasscode(length = 8): string {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < length; i++) {
    out += PASSCODE_ALPHABET[bytes[i] % PASSCODE_ALPHABET.length]
  }
  return out
}

type PublishStoreState = {
  items: PublishedItem[]
  loaded: boolean
  loading: boolean
  error: string | null
  dialogOpen: boolean
  dialogSeq: number
  draft: PublishDraft | null
  config: PublishBackendConfig
  historyToken: string
  historyAccountId: string
}

export const usePublishStore = create<PublishStoreState>(() => ({
  items: [],
  loaded: false,
  loading: false,
  error: null,
  dialogOpen: false,
  dialogSeq: 0,
  draft: null,
  config: loadConfig(),
  historyToken: '',
  historyAccountId: '',
}))

export function getActiveHistoryToken(): string {
  const own = usePublishStore.getState().historyToken
  if (own) {
    return own
  }
  return useReportAccount.getState().account?.token ?? ''
}

export function setPublishConfig(patch: Partial<PublishBackendConfig>) {
  const prev = usePublishStore.getState().config
  const next: PublishBackendConfig = { ...prev, ...patch }
  const prevTarget = resolvePublishTarget(prev).apiBase
  const nextTarget = resolvePublishTarget(next).apiBase
  saveConfig(next)
  if (prevTarget !== nextTarget) {
    activeRefreshController?.abort()
    activeRefreshController = null
    refreshSeq += 1
    usePublishStore.setState({
      config: next,
      items: [],
      loaded: false,
      loading: false,
      error: null,
    })
  } else {
    usePublishStore.setState({ config: next })
  }
}

export function clearPublishHistorySession() {
  clearTimeout(historyTokenTimer)
  historyTokenTimer = undefined
  activeRefreshController?.abort()
  activeRefreshController = null
  refreshSeq += 1
  usePublishStore.setState({
    historyToken: '',
    historyAccountId: '',
    loaded: false,
    loading: false,
    items: [],
    error: null,
    dialogOpen: false,
    draft: null,
  })
}

export function openPublishDialog(draft: PublishDraft) {
  usePublishStore.setState((state) => ({
    dialogOpen: true,
    dialogSeq: state.dialogSeq + 1,
    draft,
  }))
}

export function closePublishDialog() {
  usePublishStore.setState({ dialogOpen: false, draft: null })
}

function createTimedAbort(signal: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) {
      controller.abort()
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const cleanup = () => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup,
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function isAbortFailure(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

export async function signInHistoryPublish(personalKey: string, signal?: AbortSignal) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new RemotePublishError('当前处于离线状态，无法连接远程发布服务。', undefined, false, true)
  }
  const target = resolvePublishTarget(usePublishStore.getState().config)
  if (target.invalidCustomUrl) {
    throw new RemotePublishError('自定义 Worker 地址格式无效，请填写完整的 https:// 地址。')
  }
  const base = target.historyBaseUrl || __HISTORY_BASE_URL__ || DEFAULT_HISTORY_BASE
  const timed = createTimedAbort(signal, REQUEST_TIMEOUT_MS)
  let response: Response
  try {
    response = await loggedFetch('publish', `${base}/reports/account/session`, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: {
        Authorization: `Bearer ${personalKey.trim()}`,
        'Content-Type': 'application/json',
      },
      signal: timed.signal,
    })
  } catch (error) {
    if (timed.isTimedOut()) {
      throw new RemotePublishError('连接远程发布服务超时，请稍后重试。', undefined, false, true)
    }
    if (signal?.aborted || isAbortFailure(error)) {
      throw error
    }
    throw new RemotePublishError('无法连接远程发布服务，请检查网络或代理设置。', undefined, false, true)
  } finally {
    timed.cleanup()
  }

  if (response.status === 401) {
    throw new RemotePublishError('个人密钥无效，请核对后重试。', 401, true)
  }
  if (!response.ok) {
    throw new RemotePublishError(
      `登录远程发布服务失败（HTTP ${response.status}）。`,
      response.status,
      false,
      response.status >= 500
    )
  }
  const session = (await response.json().catch(() => null)) as {
    id?: unknown
    token?: unknown
    maxAge?: unknown
  } | null
  if (
    !session ||
    typeof session.id !== 'string' ||
    !isRecipientId(session.id) ||
    typeof session.token !== 'string' ||
    !/^r1\.[a-f0-9]{32}\.\d{10}\.[a-f0-9]{64}$/.test(session.token) ||
    typeof session.maxAge !== 'number' ||
    !Number.isInteger(session.maxAge) ||
    session.maxAge <= 0 ||
    session.maxAge > 24 * 60 * 60
  ) {
    throw new RemotePublishError('远程发布服务返回了无效的会话信息。')
  }
  const account = { id: session.id, token: session.token, maxAge: session.maxAge }
  clearTimeout(historyTokenTimer)
  usePublishStore.setState({ historyToken: account.token, historyAccountId: account.id })
  historyTokenTimer = setTimeout(() => {
    if (usePublishStore.getState().historyToken === account.token) {
      usePublishStore.setState({ historyToken: '', historyAccountId: '' })
    }
  }, account.maxAge * 1000)
  if (!__HISTORY_BASE_URL__ || base === __HISTORY_BASE_URL__) {
    setReportAccount(account)
  }
  return account
}

async function publishFetchOnce(
  target: PublishTarget,
  suffix: string,
  options: {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
    body?: object
    signal?: AbortSignal
  }
): Promise<unknown> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new RemotePublishError('当前处于离线状态，无法连接远程发布服务。', undefined, false, true)
  }
  if (target.invalidCustomUrl) {
    throw new RemotePublishError('自定义 Worker 地址格式无效，请填写完整的 https:// 地址。')
  }
  const headers: Record<string, string> = {}
  if (options.body) {
    headers['Content-Type'] = 'application/json'
  }
  let credentials: RequestCredentials = 'same-origin'
  if (target.kind === 'history') {
    credentials = 'omit'
    const token = getActiveHistoryToken()
    if (!token) {
      throw new RemotePublishError('请先使用个人密钥登录云端发布服务。', 401, true)
    }
    headers.Authorization = `Bearer ${token}`
  } else {
    const withSession = getAccountSessionHeaders(headers)
    Object.assign(headers, withSession)
    const appKey = getStoredAppAccessKey()
    if (appKey) {
      headers['X-App-Key'] = appKey
    }
  }

  const url = suffix ? `${target.apiBase}/${encodeURIComponent(suffix)}` : target.apiBase
  const timeoutMs = options.method === 'GET' ? REQUEST_TIMEOUT_MS : WRITE_TIMEOUT_MS
  const timed = createTimedAbort(options.signal, timeoutMs)

  let response: Response
  try {
    response = await loggedFetch('publish', url, {
      method: options.method,
      credentials,
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: target.kind === 'history' ? 'no-referrer' : 'same-origin',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: timed.signal,
    })
  } catch (error) {
    if (timed.isTimedOut()) {
      throw new RemotePublishError('远程发布请求超时，请检查网络或稍后重试。', undefined, false, true)
    }
    if (options.signal?.aborted || isAbortFailure(error)) {
      throw error
    }
    throw new RemotePublishError('无法连接远程发布服务，请检查网络或代理设置。', undefined, false, true)
  } finally {
    timed.cleanup()
  }

  const contentType = response.headers.get('Content-Type') ?? ''
  const isJson = contentType.toLowerCase().includes('application/json')
  const data = isJson
    ? ((await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null)
    : null

  if (!response.ok || (data && data.ok === false)) {
    const needsAuth = response.status === 401
    if (needsAuth && target.kind === 'history') {
      clearTimeout(historyTokenTimer)
      historyTokenTimer = undefined
      usePublishStore.setState({ historyToken: '', historyAccountId: '' })
    }
    const retryable = response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504
    const fallback =
      response.status === 401
        ? target.kind === 'history'
          ? '个人密钥无效或会话已过期，请重新登录。'
          : '请先登录应用账号后再使用远程发布。'
        : response.status === 404
          ? '发布记录不存在或当前服务未启用远程发布接口。'
          : response.status === 413
            ? '发布内容超出大小限制（最大 1.8 MB）。'
            : response.status === 503
              ? '远程发布服务暂时不可用，请稍后重试。'
              : `远程发布请求失败（HTTP ${response.status}）。`
    throw new RemotePublishError(data?.error || fallback, response.status, needsAuth, retryable)
  }

  if (!data) {
    throw new RemotePublishError(
      '当前站点未启用远程发布接口，请在「发布服务设置」中切换到 Cloudflare 发布服务。',
      response.status
    )
  }

  return data
}

async function publishFetch(
  suffix: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
    body?: object
    signal?: AbortSignal
  } = {}
): Promise<unknown> {
  const method = options.method ?? 'GET'
  const target = resolvePublishTarget(usePublishStore.getState().config)
  // Retry once on transient network/5xx glitches ONLY for idempotent GET requests.
  const maxAttempts = method === 'GET' ? 2 : 1
  let lastError: unknown
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await publishFetchOnce(target, suffix, {
        method,
        body: options.body,
        signal: options.signal,
      })
    } catch (error) {
      lastError = error
      const canRetry =
        attempt + 1 < maxAttempts &&
        error instanceof RemotePublishError &&
        error.retryable &&
        !options.signal?.aborted
      if (!canRetry) {
        throw error
      }
      await sleep(RETRY_DELAY_MS, options.signal)
    }
  }
  throw lastError
}

export async function refreshPublications(signal?: AbortSignal): Promise<PublishedItem[]> {
  activeRefreshController?.abort()
  const controller = new AbortController()
  activeRefreshController = controller
  const mySeq = ++refreshSeq
  const onExternalAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) {
      controller.abort()
    } else {
      signal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  usePublishStore.setState({ loading: true, error: null })
  try {
    const raw = (await publishFetch('', {
      method: 'GET',
      signal: controller.signal,
    })) as { items?: unknown }
    if (mySeq !== refreshSeq || controller.signal.aborted) {
      return usePublishStore.getState().items
    }
    const items = Array.isArray(raw.items)
      ? raw.items.map(parsePublishedItem).filter((item): item is PublishedItem => item !== null)
      : []
    usePublishStore.setState({ items, loaded: true, loading: false, error: null })
    return items
  } catch (error) {
    if (mySeq !== refreshSeq || controller.signal.aborted || isAbortFailure(error)) {
      if (mySeq === refreshSeq) {
        usePublishStore.setState({ loading: false })
      }
      return usePublishStore.getState().items
    }
    const message =
      error instanceof RemotePublishError
        ? error.message
        : '无法连接远程发布服务，请检查网络或发布服务配置。'
    usePublishStore.setState({ loading: false, error: message })
    throw error
  } finally {
    signal?.removeEventListener('abort', onExternalAbort)
    if (activeRefreshController === controller) {
      activeRefreshController = null
    }
  }
}

export type CreatePublicationInput = {
  kind: PublishKind
  title: string
  summary?: string
  content: string
  visibility: PublishVisibility
  passcode?: string
  expiresIn?: PublishTtl
  sourceRef?: string
}

export async function createPublication(
  input: CreatePublicationInput,
  signal?: AbortSignal
): Promise<PublishedItem> {
  const targetAtStart = resolvePublishTarget(usePublishStore.getState().config).apiBase
  const raw = (await publishFetch('', {
    method: 'POST',
    body: input,
    signal,
  })) as { item?: unknown }
  const item = parsePublishedItem(raw.item)
  if (!item) {
    throw new RemotePublishError('远程发布服务返回了无效的发布记录。')
  }
  if (resolvePublishTarget(usePublishStore.getState().config).apiBase === targetAtStart) {
    usePublishStore.setState((state) => ({
      items: [item, ...state.items.filter((existing) => existing.slug !== item.slug)],
      loaded: true,
      error: null,
    }))
  }
  return item
}

export async function getPublicationDetail(
  slug: string,
  signal?: AbortSignal
): Promise<PublishedDetail> {
  const raw = (await publishFetch(slug, {
    method: 'GET',
    signal,
  })) as { item?: unknown }
  const detail = parsePublishedDetail(raw.item)
  if (!detail) {
    throw new RemotePublishError('远程发布服务返回了无效的正文数据。')
  }
  return detail
}

export type UpdatePublicationInput = {
  kind?: PublishKind
  title?: string
  summary?: string
  content?: string
  visibility?: PublishVisibility
  passcode?: string
  expiresIn?: PublishTtl
  sourceRef?: string
}

export async function updatePublication(
  slug: string,
  input: UpdatePublicationInput,
  signal?: AbortSignal
): Promise<PublishedItem> {
  const targetAtStart = resolvePublishTarget(usePublishStore.getState().config).apiBase
  const raw = (await publishFetch(slug, {
    method: 'PATCH',
    body: input,
    signal,
  })) as { item?: unknown }
  const item = parsePublishedItem(raw.item)
  if (!item) {
    throw new RemotePublishError('远程发布服务返回了无效的更新结果。')
  }
  if (resolvePublishTarget(usePublishStore.getState().config).apiBase === targetAtStart) {
    usePublishStore.setState((state) => ({
      items: [item, ...state.items.filter((existing) => existing.slug !== item.slug)],
      error: null,
    }))
  }
  return item
}

export async function revokePublication(slug: string, signal?: AbortSignal): Promise<void> {
  const targetAtStart = resolvePublishTarget(usePublishStore.getState().config).apiBase
  await publishFetch(slug, {
    method: 'DELETE',
    signal,
  })
  if (resolvePublishTarget(usePublishStore.getState().config).apiBase === targetAtStart) {
    usePublishStore.setState((state) => ({
      items: state.items.filter((existing) => existing.slug !== slug),
      error: null,
    }))
  }
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B'
  }
  if (bytes < 1024) {
    return `${Math.floor(bytes)} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function isPublicationExpired(item: Pick<PublishedItem, 'expiresAt'>, now = Date.now()): boolean {
  return Boolean(item.expiresAt && item.expiresAt <= now)
}
