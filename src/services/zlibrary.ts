import { getAccountSessionHeaders } from './appAuth.js'
import { getDesktopBridge, isMacDesktop } from './desktopBridge.js'
import { loggedFetch } from './logReporter.js'
import { savePlugin, usePlugins } from './plugins.js'
import type { ZlibraryPaginationRaw } from './zlibraryPagination.js'

export type ZlibraryCredentials = {
  remixUserid: string
  remixUserkey: string
  email: string
  password: string
  domain: string
  proxy: string
  cfUrl: string
  cfToken: string
}

export type ZlibraryBook = {
  id: string | number
  hash: string
  title?: string
  author?: string
  year?: string | number
  language?: string
  extension?: string
  filesizeString?: string
  cover?: string
  description?: string
  href?: string
}

export type ZlibraryLoginResult = {
  ok: boolean
  user: {
    id: string | number
    email?: string
    name?: string
    remix_userid: string
    remix_userkey: string
    downloads_limit?: number
    downloads_today?: number
  }
  downloads_left: number
}

const STORAGE_KEY = 'zlibrary:credentials:v1'
const APP_ACCESS_KEY_STORAGE = 'deepseek-chat:app-access-key:v1'
const ZLIB_MCP_ID = 'zlibrary-api-mcp-preset'
const DEFAULT_ZLIB_DOMAIN = 'zlib.bz'
const DEFAULT_ZLIB_CF_URL = 'https://deepseek-chat.cipherchat1.dpdns.org'

function getStoredAppAccessKey(): string {
  try {
    return localStorage.getItem(APP_ACCESS_KEY_STORAGE) || ''
  } catch {
    return ''
  }
}

function setStoredAppAccessKey(key: string): void {
  try {
    if (key) {
      localStorage.setItem(APP_ACCESS_KEY_STORAGE, key)
    } else {
      localStorage.removeItem(APP_ACCESS_KEY_STORAGE)
    }
  } catch {
    // ignore storage errors
  }
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const withSession = getAccountSessionHeaders(extra)
  const key = getStoredAppAccessKey()
  return key ? { ...withSession, 'x-app-key': key } : withSession
}

function resolveZlibraryUrl(path: string, cfUrlOverride?: string): string {
  if (!getDesktopBridge()) {
    return path
  }
  const base = (cfUrlOverride || loadZlibraryCredentials().cfUrl || DEFAULT_ZLIB_CF_URL)
    .trim()
    .replace(/\/+$/, '')
  return base ? `${base}${path}` : path
}

const EMPTY_CREDS: ZlibraryCredentials = {
  remixUserid: '',
  remixUserkey: '',
  email: '',
  password: '',
  domain: DEFAULT_ZLIB_DOMAIN,
  proxy: '',
  cfUrl: DEFAULT_ZLIB_CF_URL,
  cfToken: '',
}

export function loadZlibraryCredentials(): ZlibraryCredentials {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return { ...EMPTY_CREDS }
    }
    const parsed = JSON.parse(raw) as Partial<ZlibraryCredentials>
    return {
      remixUserid: typeof parsed.remixUserid === 'string' ? parsed.remixUserid : '',
      remixUserkey: typeof parsed.remixUserkey === 'string' ? parsed.remixUserkey : '',
      email: typeof parsed.email === 'string' ? parsed.email : '',
      password: typeof parsed.password === 'string' ? parsed.password : '',
      domain:
        typeof parsed.domain === 'string' && parsed.domain && parsed.domain !== '1lib.sk'
          ? parsed.domain
          : DEFAULT_ZLIB_DOMAIN,
      proxy: typeof parsed.proxy === 'string' ? parsed.proxy : '',
      cfUrl: typeof parsed.cfUrl === 'string' ? parsed.cfUrl : DEFAULT_ZLIB_CF_URL,
      cfToken: typeof parsed.cfToken === 'string' ? parsed.cfToken : '',
    }
  } catch {
    return { ...EMPTY_CREDS }
  }
}

export function saveZlibraryCredentials(creds: ZlibraryCredentials): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        remixUserid: creds.remixUserid,
        remixUserkey: creds.remixUserkey,
        email: creds.email,
        password: '',
        domain: creds.domain,
        proxy: creds.proxy,
        cfUrl: creds.cfUrl,
        cfToken: creds.cfToken,
      })
    )
  } catch {
    // ignore storage quota errors
  }
}

function toApiCredentials(creds: ZlibraryCredentials) {
  return {
    remix_userid: creds.remixUserid.trim() || undefined,
    remix_userkey: creds.remixUserkey.trim() || undefined,
    email: creds.email.trim() || undefined,
    password: creds.password || undefined,
    domain: creds.domain.trim() || undefined,
    proxy: creds.proxy.trim() || undefined,
    cf_url: creds.cfUrl.trim() || undefined,
    cf_token: creds.cfToken.trim() || undefined,
  }
}

async function postJson<T>(
  url: string,
  body: Record<string, unknown>,
  options?: { cfUrlOverride?: string; signal?: AbortSignal }
): Promise<T> {
  const response = await loggedFetch('zlibrary', resolveZlibraryUrl(url, options?.cfUrlOverride), {
    method: 'POST',
    signal: options?.signal,
    credentials: 'same-origin',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify(body),
  })
  const data = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null
  if (!response.ok || !data?.ok) {
    throw new Error(data?.error || `Request failed (${response.status})`)
  }
  return data as T
}

export async function checkZlibraryStatus(): Promise<{
  ok: boolean
  version?: string
  error?: string
}> {
  try {
    const response = await loggedFetch('zlibrary', resolveZlibraryUrl('/api/zlibrary/status'), {
      credentials: 'same-origin',
      headers: authHeaders(),
    })
    const data = (await response.json()) as { ok: boolean; version?: string; error?: string }
    return data
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Service unavailable' }
  }
}

export async function checkAppAuthStatus(): Promise<{
  ok: boolean
  authRequired: boolean
  authenticated: boolean
}> {
  if (isMacDesktop()) {
    return { ok: false, authRequired: false, authenticated: true }
  }
  try {
    const response = await loggedFetch('zlibrary', resolveZlibraryUrl('/api/zlibrary/auth/status'), {
      credentials: 'same-origin',
      headers: authHeaders(),
    })
    if (!response.ok) {
      return { ok: false, authRequired: false, authenticated: true }
    }
    const data = (await response.json()) as {
      ok?: boolean
      authRequired?: boolean
      authenticated?: boolean
    }
    if (data.authRequired && !data.authenticated) {
      setStoredAppAccessKey('')
    }
    return {
      ok: Boolean(data.ok),
      authRequired: Boolean(data.authRequired),
      authenticated: data.authenticated !== false,
    }
  } catch {
    return { ok: false, authRequired: false, authenticated: true }
  }
}

export async function loginAppAccess(accessKey: string): Promise<void> {
  const response = await loggedFetch('zlibrary', resolveZlibraryUrl('/api/zlibrary/auth/login'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ access_key: accessKey }),
  })
  const data = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null
  if (!response.ok || !data?.ok) {
    throw new Error(data?.error || `Login failed (${response.status})`)
  }
  setStoredAppAccessKey(accessKey)
}

export async function loginZlibrary(creds: ZlibraryCredentials): Promise<ZlibraryLoginResult> {
  return postJson<ZlibraryLoginResult>('/api/zlibrary/login', {
    credentials: toApiCredentials(creds),
  })
}

export async function saveZlibraryCfAccount(
  creds: ZlibraryCredentials
): Promise<ZlibraryLoginResult & { cf_token: string; domain?: string }> {
  return postJson('/api/zlibrary/cf-account/save', {
    credentials: toApiCredentials(creds),
  })
}

export async function deleteZlibraryCfAccount(
  creds: ZlibraryCredentials
): Promise<{ ok: boolean }> {
  return postJson('/api/zlibrary/cf-account/delete', {
    credentials: toApiCredentials(creds),
  })
}

export type ZlibrarySearchResult = {
  ok: boolean
  books: ZlibraryBook[]
  pagination?: ZlibraryPaginationRaw | null
  exactBooksCount?: number | string | null
}

export async function searchZlibrary(
  creds: ZlibraryCredentials,
  params: {
    query: string
    extensions?: string
    languages?: string
    yearFrom?: number
    yearTo?: number
    page?: number
    limit?: number
  },
  signal?: AbortSignal
): Promise<ZlibrarySearchResult> {
  return postJson<ZlibrarySearchResult>(
    '/api/zlibrary/search',
    {
      credentials: toApiCredentials(creds),
      ...params,
    },
    { signal }
  )
}

export async function getPopularZlibrary(
  creds: ZlibraryCredentials,
  signal?: AbortSignal
): Promise<{ ok: boolean; books: ZlibraryBook[] }> {
  return postJson(
    '/api/zlibrary/popular',
    {
      credentials: toApiCredentials(creds),
    },
    { signal }
  )
}

type BookRef = { id: string | number; hash?: string }
type ZlibraryData<T = unknown> = { ok: boolean; data: T }
type ZlibraryBookList = { books?: ZlibraryBook[]; pagination?: unknown } & Record<string, unknown>
type ZlibraryPaging = { order?: string; page?: number; limit?: number }

const callZlibrary = <T = unknown>(
  endpoint: string,
  creds: ZlibraryCredentials,
  extra: Record<string, unknown> = {}
) =>
  postJson<ZlibraryData<T>>(`/api/zlibrary/${endpoint}`, {
    credentials: toApiCredentials(creds),
    ...extra,
  }).then((r) => r.data)

export const getZlibraryBookInfo = (
  creds: ZlibraryCredentials,
  book: BookRef,
  switchLanguage?: string
) =>
  postJson<{ ok: boolean; info: unknown; formats: unknown }>('/api/zlibrary/book', {
    credentials: toApiCredentials(creds),
    book_id: book.id,
    hash_id: book.hash,
    switch_language: switchLanguage,
  })

export const getZlibraryDownloadsLeft = (creds: ZlibraryCredentials) =>
  postJson<{ ok: boolean; downloads_left: number }>('/api/zlibrary/downloads-left', {
    credentials: toApiCredentials(creds),
  })

export const getZlibraryProfile = (creds: ZlibraryCredentials) => callZlibrary('profile', creds)
export const getRecentZlibrary = (creds: ZlibraryCredentials) =>
  callZlibrary<ZlibraryBookList>('recently', creds)
export const getRecommendedZlibrary = (creds: ZlibraryCredentials) =>
  callZlibrary<ZlibraryBookList>('recommended', creds)
export const getSimilarZlibrary = (creds: ZlibraryCredentials, book: BookRef) =>
  callZlibrary<ZlibraryBookList>('similar', creds, { book_id: book.id, hash_id: book.hash })
export const getSavedZlibrary = (creds: ZlibraryCredentials, paging: ZlibraryPaging = {}) =>
  callZlibrary<ZlibraryBookList>('saved', creds, paging)
export const getDownloadedZlibrary = (creds: ZlibraryCredentials, paging: ZlibraryPaging = {}) =>
  callZlibrary<ZlibraryBookList>('downloaded', creds, paging)
export const saveZlibraryBook = (creds: ZlibraryCredentials, book: BookRef) =>
  callZlibrary('save', creds, { book_id: book.id })
export const unsaveZlibraryBook = (creds: ZlibraryCredentials, book: BookRef) =>
  callZlibrary('unsave', creds, { book_id: book.id })
export const deleteZlibraryHistoryBook = (creds: ZlibraryCredentials, book: BookRef) =>
  callZlibrary('delete', creds, { book_id: book.id })
export const sendZlibraryBook = (
  creds: ZlibraryCredentials,
  book: BookRef,
  toType: 'email' | 'kindle'
) => callZlibrary('send-to', creds, { book_id: book.id, hash_id: book.hash, to_type: toType })
export const getZlibraryLanguages = (creds: ZlibraryCredentials) => callZlibrary('languages', creds)
export const getZlibraryExtensions = (creds: ZlibraryCredentials) =>
  callZlibrary('extensions', creds)
export const getZlibraryDomains = (creds: ZlibraryCredentials) => callZlibrary('domains', creds)
export const getZlibraryInfo = (creds: ZlibraryCredentials, switchLanguage?: string) =>
  callZlibrary('info', creds, { switch_language: switchLanguage })
export const getZlibraryPlans = (creds: ZlibraryCredentials, switchLanguage?: string) =>
  callZlibrary('plans', creds, { switch_language: switchLanguage })
export const getZlibraryDonations = (creds: ZlibraryCredentials) => callZlibrary('donations', creds)

export async function fetchZlibraryBook(
  creds: ZlibraryCredentials,
  book: ZlibraryBook,
  signal?: AbortSignal
): Promise<File> {
  const response = await loggedFetch('zlibrary', resolveZlibraryUrl('/api/zlibrary/download', creds.cfUrl), {
    method: 'POST',
    signal,
    credentials: 'same-origin',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({
      credentials: toApiCredentials(creds),
      book_id: book.id,
      hash_id: book.hash,
    }),
  })
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { error?: string } | null
    throw new Error(data?.error || `Download failed (${response.status})`)
  }
  const encodedName = response.headers.get('x-zlibrary-filename')
  const pdf = book.extension?.trim().toLowerCase() === 'pdf'
  const extension = pdf ? 'pdf' : book.extension || 'bin'
  let name = book.title || 'book'
  if (!name.toLowerCase().endsWith('.' + extension.toLowerCase())) {
    name += '.' + extension
  }
  if (encodedName) {
    try {
      name = decodeURIComponent(encodedName).trim() || name
    } catch {
      // A malformed filename header can be ignored.
    }
  }
  if (pdf && !/\.pdf$/i.test(name)) {
    name += '.pdf'
  }
  const blob = await response.blob()
  return new File([blob], name, { type: pdf ? 'application/pdf' : blob.type })
}

export async function downloadZlibraryBook(
  creds: ZlibraryCredentials,
  book: ZlibraryBook
): Promise<string> {
  const file = await fetchZlibraryBook(creds, book)
  const objectUrl = URL.createObjectURL(file)
  try {
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = file.name
    document.body.appendChild(link)
    link.click()
    link.remove()
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
  return file.name
}

export function registerZlibraryMcpPlugin(creds: ZlibraryCredentials): boolean {
  const existing = usePlugins.getState().configs.find((c) => c.id === ZLIB_MCP_ID)
  const environment: Record<string, string> = {}
  const domain = creds.domain.trim()
  if (domain) {
    environment.ZLIB_DOMAIN = /^https?:\/\//i.test(domain) ? domain : `https://${domain}`
  }
  if (creds.proxy.trim()) {
    environment.ZLIB_PROXY = creds.proxy.trim()
  }

  savePlugin(
    {
      id: existing?.id ?? ZLIB_MCP_ID,
      name: 'Z-Library MCP (heartleo/zlib)',
      kind: 'stdio',
      command: 'zlib',
      args: ['mcp'],
      envKeys: Object.keys(environment),
      researchEnabled: true,
    },
    '',
    environment
  )
  return Boolean(existing)
}
