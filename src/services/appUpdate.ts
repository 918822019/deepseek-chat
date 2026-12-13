import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { create } from 'zustand'
import { showToast } from '../components/base/toastState.js'
import { prepareChatRestart } from './chat/store.js'
import { getDesktopBridge, isMacDesktop } from './desktopBridge.js'
import { useTaskStore } from './tasks/store.js'
import {
  decideUpdateAction,
  isAllowedUpdateUrl,
  isValidSemver,
  mergeRemoteManifests,
  normalizeSemver,
  parseGithubReleaseToManifest,
  parseUpdateManifest,
  type RemoteUpdateManifest,
  type UpdateDecision,
  type UpdatePlatform,
} from './appUpdateCore.js'

export {
  compareSemver,
  isAllowedUpdateUrl,
  type RemoteUpdateManifest,
  type UpdateDecision,
  type UpdateMode,
  type UpdatePlatform,
} from './appUpdateCore.js'

type NativeUpdateStatus = {
  nativeVersion: string
  bundledVersion: string
  activeOtaVersion: string
  rolledBack: boolean
}

type AndroidUpdatePlugin = {
  status(): Promise<NativeUpdateStatus>
  confirmBoot(): Promise<NativeUpdateStatus>
  resetOta(): Promise<NativeUpdateStatus>
  cancel(options: { id: string }): Promise<NativeUpdateStatus>
  applyOta(options: {
    id: string
    version: string
    minNativeVersion: string
    sha256: string
    urls: string[]
  }): Promise<NativeUpdateStatus>
  installPackage(options: {
    id: string
    version: string
    file: string
    sha256: string
    urls: string[]
  }): Promise<NativeUpdateStatus>
  addListener(
    eventName: 'progress',
    listenerFunc: (data: { id: string; downloaded: number; total: number }) => void
  ): Promise<PluginListenerHandle>
}

const AndroidAppUpdate = registerPlugin<AndroidUpdatePlugin>('AppUpdate')

type UpdateWindow = Window & {
  __workspaceAppUpdate?: number
}

const DESKTOP_CHANNEL = 'app-update'
const DESKTOP_PROGRESS_CHANNEL = 'app-update-progress'
const AUTO_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

const STORAGE_KEYS = {
  autoCheck: 'chat-demo:auto-check-update',
  customUrl: 'chat-demo:custom-update-url',
} as const

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // Ignore storage write errors in restricted browsing modes.
  }
}

export function readCurrentBundleVersion(): string {
  if (typeof document === 'undefined') {
    return '0.7.8'
  }
  const raw = document
    .querySelector('meta[name="application-version"]')
    ?.getAttribute('content')
    ?.trim()
  return raw && isValidSemver(raw) ? normalizeSemver(raw) : '0.7.8'
}

function detectPlatform(): {
  platform: UpdatePlatform
  isHostedWeb: boolean
  supportsNativeUpdater: boolean
} {
  if (typeof window === 'undefined') {
    return { platform: 'web', isHostedWeb: false, supportsNativeUpdater: false }
  }
  if (Capacitor.getPlatform() === 'android') {
    return { platform: 'android', isHostedWeb: false, supportsNativeUpdater: true }
  }
  if (getDesktopBridge()) {
    const nativeSupported = (window as UpdateWindow).__workspaceAppUpdate === 1
    return {
      platform: isMacDesktop() ? 'macos' : 'windows',
      isHostedWeb: false,
      supportsNativeUpdater: nativeSupported,
    }
  }
  const { protocol, hostname } = window.location
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
  const isHostedWeb = protocol === 'https:' || (protocol === 'http:' && !loopback)
  return { platform: 'web', isHostedWeb, supportsNativeUpdater: false }
}

type AppUpdateState = {
  platform: UpdatePlatform
  isHostedWeb: boolean
  supportsNativeUpdater: boolean
  bundleVersion: string
  nativeVersion: string
  bundledVersion: string
  activeOtaVersion: string
  autoCheck: boolean
  customUpdateUrl: string
  checking: boolean
  lastCheckedAt: number | null
  checkError: string | null
  manifest: RemoteUpdateManifest | null
  decision: UpdateDecision
  dialogOpen: boolean
  applying: 'none' | 'ota' | 'package' | 'reset'
  progress: { downloaded: number; total: number } | null
  applyError: string | null
}

const initialEnv = detectPlatform()
const initialBundleVer = readCurrentBundleVersion()
const initialAutoCheck = readStorage(STORAGE_KEYS.autoCheck) !== '0'
const savedCustomUrl = readStorage(STORAGE_KEYS.customUrl)?.trim() ?? ''

export const useAppUpdateStore = create<AppUpdateState>(() => ({
  ...initialEnv,
  bundleVersion: initialBundleVer,
  nativeVersion: initialBundleVer,
  bundledVersion: initialBundleVer,
  activeOtaVersion: '',
  autoCheck: initialAutoCheck,
  customUpdateUrl: isAllowedUpdateUrl(savedCustomUrl) ? savedCustomUrl : '',
  checking: false,
  lastCheckedAt: null,
  checkError: null,
  manifest: null,
  decision: { hasUpdate: false, mode: 'none', canAlsoDownloadPackage: false },
  dialogOpen: false,
  applying: 'none',
  progress: null,
  applyError: null,
}))

let activeRequestId: string | null = null
let initialized = false

function callDesktopUpdater(
  action: 'status' | 'confirm-boot' | 'reset-ota' | 'apply-ota' | 'install-package' | 'cancel',
  payload?: Record<string, unknown>,
  requestId?: string,
  onProgress?: (downloaded: number, total: number) => void
): Promise<NativeUpdateStatus> {
  const bridge = getDesktopBridge()
  if (!bridge) {
    return Promise.reject(new Error('unavailable'))
  }
  const id = requestId ?? crypto.randomUUID()
  const timeoutMs = action === 'apply-ota' || action === 'install-package' ? 600_000 : 15_000

  return new Promise((resolve, reject) => {
    const onBridgeMessage = ({ data }: MessageEvent) => {
      const msg = data as {
        id?: string
        channel?: string
        value?: Record<string, unknown>
        error?: string
      } | null
      if (!msg || msg.id !== id) {
        return
      }
      if (msg.channel === DESKTOP_PROGRESS_CHANNEL) {
        const downloaded = typeof msg.value?.downloaded === 'number' ? msg.value.downloaded : 0
        const total = typeof msg.value?.total === 'number' ? msg.value.total : 0
        onProgress?.(downloaded, total)
        return
      }
      if (msg.channel !== DESKTOP_CHANNEL) {
        return
      }
      cleanup()
      if (msg.error) {
        reject(new Error(msg.error))
        return
      }
      const val = msg.value
      if (val && typeof val.nativeVersion === 'string') {
        resolve({
          nativeVersion: val.nativeVersion,
          bundledVersion: typeof val.bundledVersion === 'string' ? val.bundledVersion : val.nativeVersion,
          activeOtaVersion: typeof val.activeOtaVersion === 'string' ? val.activeOtaVersion : '',
          rolledBack: Boolean(val.rolledBack),
        })
      } else {
        reject(new Error('invalid_response'))
      }
    }

    const onCustomProgress = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; downloaded?: number; total?: number }>)
        .detail
      if (detail?.id === id && typeof detail.downloaded === 'number') {
        onProgress?.(detail.downloaded, typeof detail.total === 'number' ? detail.total : 0)
      }
    }

    const timer = window.setTimeout(() => {
      cleanup()
      reject(new Error('timeout'))
    }, timeoutMs)

    const cleanup = () => {
      bridge.removeEventListener('message', onBridgeMessage)
      window.removeEventListener('workspace-update-progress', onCustomProgress)
      window.clearTimeout(timer)
    }

    bridge.addEventListener('message', onBridgeMessage)
    window.addEventListener('workspace-update-progress', onCustomProgress)
    try {
      bridge.postMessage({
        Type: DESKTOP_CHANNEL,
        Id: id,
        Action: action,
        Payload: payload ? JSON.stringify(payload) : undefined,
      })
    } catch {
      cleanup()
      reject(new Error('unavailable'))
    }
  })
}

function applyNativeStatus(status: NativeUpdateStatus): void {
  const current = useAppUpdateStore.getState()
  const nextNative = isValidSemver(status.nativeVersion)
    ? normalizeSemver(status.nativeVersion)
    : current.bundleVersion
  const nextBundled = isValidSemver(status.bundledVersion)
    ? normalizeSemver(status.bundledVersion)
    : nextNative
  const nextOta =
    status.activeOtaVersion && isValidSemver(status.activeOtaVersion)
      ? normalizeSemver(status.activeOtaVersion)
      : ''
  const nextDecision = current.manifest
    ? decideUpdateAction({
        platform: current.platform,
        isHostedWeb: current.isHostedWeb,
        bundleVersion: current.bundleVersion,
        nativeVersion: nextNative,
        manifest: current.manifest,
      })
    : current.decision

  useAppUpdateStore.setState({
    nativeVersion: nextNative,
    bundledVersion: nextBundled,
    activeOtaVersion: nextOta,
    decision: nextDecision,
  })
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 8000): Promise<unknown> {
  const res = await fetch(url, {
    method: 'GET',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  return res.json()
}

function withCacheBuster(url: string): string {
  try {
    const parsed = new URL(url, typeof window !== 'undefined' ? window.location.href : undefined)
    parsed.searchParams.set('_t', String(Date.now()))
    return parsed.toString()
  } catch {
    return url
  }
}

async function resolveRemoteManifest(state: AppUpdateState): Promise<RemoteUpdateManifest> {
  const customUrl = state.customUpdateUrl.trim()
  if (customUrl) {
    const raw = await fetchJsonWithTimeout(withCacheBuster(customUrl))
    const parsed = parseUpdateManifest(raw, 'custom', customUrl)
    if (!parsed) {
      throw new Error('invalid_manifest')
    }
    return parsed
  }

  // Hosted web checks its own deployed update.json so refreshing always loads the site's actual version.
  if (state.platform === 'web' && state.isHostedWeb) {
    const sameOriginUrl = new URL('./update.json', window.location.href).toString()
    const raw = await fetchJsonWithTimeout(withCacheBuster(sameOriginUrl))
    const parsed = parseUpdateManifest(raw, 'same-origin', sameOriginUrl)
    if (!parsed) {
      throw new Error('invalid_manifest')
    }
    return parsed
  }

  const primaryOrigin = (__UPDATE_PRIMARY_ORIGIN__ || '').trim().replace(/\/+$/, '')
  const secondaryBase = (__UPDATE_SECONDARY_BASE__ || '').trim().replace(/\/+$/, '')
  const githubRepo = (__UPDATE_GITHUB_REPO__ || '').trim()

  const candidates: RemoteUpdateManifest[] = []

  const tasks: Promise<void>[] = []
  let cfReleaseSucceeded = false

  if (primaryOrigin) {
    const cfManifestUrl = `${primaryOrigin}/update.json`
    tasks.push(
      fetchJsonWithTimeout(withCacheBuster(cfManifestUrl))
        .then((raw) => {
          const parsed = parseUpdateManifest(raw, 'cloudflare', cfManifestUrl)
          if (parsed) {
            candidates.push(parsed)
          }
        })
        .catch(() => undefined)
    )
    tasks.push(
      fetchJsonWithTimeout(`${primaryOrigin}/api/update/github-release`)
        .then((raw) => {
          const parsed = parseGithubReleaseToManifest(
            raw,
            { cloudflareOrigin: primaryOrigin, githubRepo },
            'github-release'
          )
          if (parsed) {
            cfReleaseSucceeded = true
            candidates.push(parsed)
          }
        })
        .catch(() => undefined)
    )
  }

  if (secondaryBase) {
    const pagesManifestUrl = `${secondaryBase}/update.json`
    tasks.push(
      fetchJsonWithTimeout(withCacheBuster(pagesManifestUrl))
        .then((raw) => {
          const parsed = parseUpdateManifest(raw, 'github-pages', pagesManifestUrl)
          if (parsed) {
            candidates.push(parsed)
          }
        })
        .catch(() => undefined)
    )
  }

  await Promise.allSettled(tasks)

  // Fall back to direct GitHub Releases API if Cloudflare proxy was unreachable or not configured.
  if (!cfReleaseSucceeded && githubRepo) {
    try {
      const raw = await fetchJsonWithTimeout(
        `https://api.github.com/repos/${githubRepo}/releases/latest`
      )
      const parsed = parseGithubReleaseToManifest(
        raw,
        { cloudflareOrigin: primaryOrigin, githubRepo },
        'github-release'
      )
      if (parsed) {
        candidates.push(parsed)
      }
    } catch {
      // Ignore fallback error if primary manifest already succeeded.
    }
  }

  const merged = mergeRemoteManifests(candidates)
  if (!merged) {
    throw new Error('network')
  }
  return merged
}

export async function checkForAppUpdates(options?: {
  manual?: boolean
  openDialogIfFound?: boolean
}): Promise<boolean> {
  const state = useAppUpdateStore.getState()
  if (state.checking) {
    return state.decision.hasUpdate
  }

  useAppUpdateStore.setState({ checking: true, checkError: null })
  try {
    const manifest = await resolveRemoteManifest(useAppUpdateStore.getState())
    const latest = useAppUpdateStore.getState()
    const decision = decideUpdateAction({
      platform: latest.platform,
      isHostedWeb: latest.isHostedWeb,
      bundleVersion: latest.bundleVersion,
      nativeVersion: latest.nativeVersion,
      manifest,
    })

    useAppUpdateStore.setState({
      checking: false,
      lastCheckedAt: Date.now(),
      checkError: null,
      manifest,
      decision,
      dialogOpen:
        (options?.openDialogIfFound && decision.hasUpdate) ? true : latest.dialogOpen,
    })

    if (options?.manual && !decision.hasUpdate) {
      showToast({ key: 'updateAlreadyLatest' })
    }
    return decision.hasUpdate
  } catch (error) {
    const code = error instanceof Error && error.message === 'invalid_manifest'
      ? 'invalid_manifest'
      : 'network'
    useAppUpdateStore.setState({
      checking: false,
      checkError: code,
    })
    if (options?.manual) {
      showToast({
        key: code === 'invalid_manifest' ? 'updateManifestInvalid' : 'updateCheckFailed',
        type: 'error',
      })
    }
    return false
  }
}

export function openUpdateDialog(): void {
  useAppUpdateStore.setState({ dialogOpen: true, applyError: null })
}

export function closeUpdateDialog(): void {
  const { applying } = useAppUpdateStore.getState()
  if (applying !== 'none') {
    return
  }
  useAppUpdateStore.setState({ dialogOpen: false, applyError: null })
}

export function setAutoCheckUpdates(enabled: boolean): void {
  writeStorage(STORAGE_KEYS.autoCheck, enabled ? '1' : '0')
  useAppUpdateStore.setState({ autoCheck: enabled })
}

export function setCustomUpdateUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    writeStorage(STORAGE_KEYS.customUrl, null)
    useAppUpdateStore.setState({ customUpdateUrl: '', checkError: null })
    return true
  }
  if (!isAllowedUpdateUrl(trimmed)) {
    return false
  }
  writeStorage(STORAGE_KEYS.customUrl, trimmed)
  useAppUpdateStore.setState({ customUpdateUrl: trimmed, checkError: null })
  return true
}

async function ensureIdleBeforeUpdate(): Promise<boolean> {
  const { runs, live } = useTaskStore.getState()
  const taskRunning = runs.some((run) => run.status === 'running' || live[run.id]?.phase === 'saving')
  if (taskRunning || !(await prepareChatRestart())) {
    useAppUpdateStore.setState({ applyError: 'busy_active_work' })
    return false
  }
  return true
}

export async function reloadWebForUpdate(): Promise<void> {
  if (!(await ensureIdleBeforeUpdate())) {
    return
  }
  window.location.reload()
}

export async function applyOtaUpdate(): Promise<void> {
  const state = useAppUpdateStore.getState()
  if (state.applying !== 'none' || !state.manifest?.ota || !state.supportsNativeUpdater) {
    return
  }
  if (!(await ensureIdleBeforeUpdate())) {
    return
  }
  const { version, minNativeVersion, ota } = state.manifest
  const reqId = crypto.randomUUID()
  activeRequestId = reqId
  useAppUpdateStore.setState({
    applying: 'ota',
    progress: { downloaded: 0, total: ota.size },
    applyError: null,
  })

  let androidListener: PluginListenerHandle | null = null
  try {
    if (state.platform === 'android') {
      androidListener = await AndroidAppUpdate.addListener('progress', (ev) => {
        if (ev.id === reqId) {
          useAppUpdateStore.setState({
            progress: { downloaded: ev.downloaded, total: ev.total },
          })
        }
      })
      const status = await AndroidAppUpdate.applyOta({
        id: reqId,
        version,
        minNativeVersion,
        sha256: ota.sha256,
        urls: ota.urls,
      })
      applyNativeStatus(status)
    } else {
      const status = await callDesktopUpdater(
        'apply-ota',
        {
          version,
          minNativeVersion,
          sha256: ota.sha256,
          urls: ota.urls,
        },
        reqId,
        (downloaded, total) => {
          useAppUpdateStore.setState({ progress: { downloaded, total } })
        }
      )
      applyNativeStatus(status)
    }
    useAppUpdateStore.setState({ applying: 'none', progress: null, dialogOpen: false })
  } catch (error) {
    const code = error instanceof Error ? error.message : 'failed'
    if (code === 'cancelled') {
      useAppUpdateStore.setState({ applying: 'none', progress: null, applyError: null })
    } else {
      useAppUpdateStore.setState({ applying: 'none', progress: null, applyError: code })
    }
  } finally {
    activeRequestId = null
    await androidListener?.remove().catch(() => undefined)
  }
}

export async function installPackageUpdate(): Promise<void> {
  const state = useAppUpdateStore.getState()
  if (state.applying !== 'none' || !state.manifest) {
    return
  }
  const pkg = state.manifest.packages[state.platform]
  if (!pkg || pkg.urls.length === 0) {
    if (state.manifest.releaseUrl) {
      window.open(state.manifest.releaseUrl, '_blank', 'noopener,noreferrer')
    }
    return
  }

  // On portable Web or older desktop shell without native updater bridge, open the primary download URL directly.
  if (!state.supportsNativeUpdater) {
    window.open(pkg.urls[0], '_blank', 'noopener,noreferrer')
    return
  }
  if (state.platform === 'windows' && !(await ensureIdleBeforeUpdate())) {
    return
  }

  const reqId = crypto.randomUUID()
  activeRequestId = reqId
  useAppUpdateStore.setState({
    applying: 'package',
    progress: { downloaded: 0, total: pkg.size },
    applyError: null,
  })

  let androidListener: PluginListenerHandle | null = null
  try {
    if (state.platform === 'android') {
      androidListener = await AndroidAppUpdate.addListener('progress', (ev) => {
        if (ev.id === reqId) {
          useAppUpdateStore.setState({
            progress: { downloaded: ev.downloaded, total: ev.total },
          })
        }
      })
      const status = await AndroidAppUpdate.installPackage({
        id: reqId,
        version: state.manifest.version,
        file: pkg.file,
        sha256: pkg.sha256,
        urls: pkg.urls,
      })
      applyNativeStatus(status)
    } else {
      const status = await callDesktopUpdater(
        'install-package',
        {
          version: state.manifest.version,
          file: pkg.file,
          sha256: pkg.sha256,
          urls: pkg.urls,
        },
        reqId,
        (downloaded, total) => {
          useAppUpdateStore.setState({ progress: { downloaded, total } })
        }
      )
      applyNativeStatus(status)
    }
    useAppUpdateStore.setState({ applying: 'none', progress: null, dialogOpen: false })
  } catch (error) {
    const code = error instanceof Error ? error.message : 'failed'
    if (code === 'cancelled') {
      useAppUpdateStore.setState({ applying: 'none', progress: null, applyError: null })
    } else {
      useAppUpdateStore.setState({ applying: 'none', progress: null, applyError: code })
    }
  } finally {
    activeRequestId = null
    await androidListener?.remove().catch(() => undefined)
  }
}

export async function resetOtaToBundled(): Promise<void> {
  const state = useAppUpdateStore.getState()
  if (state.applying !== 'none' || !state.supportsNativeUpdater || !state.activeOtaVersion) {
    return
  }
  if (!(await ensureIdleBeforeUpdate())) {
    return
  }
  useAppUpdateStore.setState({ applying: 'reset', applyError: null })
  try {
    if (state.platform === 'android') {
      const status = await AndroidAppUpdate.resetOta()
      applyNativeStatus(status)
    } else {
      const status = await callDesktopUpdater('reset-ota')
      applyNativeStatus(status)
    }
    useAppUpdateStore.setState({ applying: 'none' })
  } catch (error) {
    const code = error instanceof Error ? error.message : 'failed'
    useAppUpdateStore.setState({ applying: 'none', applyError: code })
  }
}

export async function cancelAppUpdateDownload(): Promise<void> {
  const reqId = activeRequestId
  if (!reqId) {
    return
  }
  const { platform, supportsNativeUpdater } = useAppUpdateStore.getState()
  if (!supportsNativeUpdater) {
    return
  }
  try {
    if (platform === 'android') {
      await AndroidAppUpdate.cancel({ id: reqId })
    } else {
      await callDesktopUpdater('cancel', undefined, reqId)
    }
  } catch {
    // Ignore cancellation race if task already finished.
  }
}

export function initAppUpdater(): () => void {
  if (initialized) {
    return () => undefined
  }
  initialized = true

  const state = useAppUpdateStore.getState()
  const bootConfirm = async () => {
    if (!state.supportsNativeUpdater) {
      return
    }
    try {
      const status =
        state.platform === 'android'
          ? await AndroidAppUpdate.confirmBoot()
          : await callDesktopUpdater('confirm-boot')
      applyNativeStatus(status)
      if (status.rolledBack) {
        showToast({ key: 'updateAutoRolledBack', type: 'error' })
      }
    } catch {
      // Ignore bridge boot confirmation errors on older native shells.
    }
  }

  void bootConfirm().then(() => {
    if (useAppUpdateStore.getState().autoCheck) {
      window.setTimeout(() => {
        if (useAppUpdateStore.getState().autoCheck && navigator.onLine !== false) {
          void checkForAppUpdates({ manual: false })
        }
      }, 2500)
    }
  })

  const intervalId = window.setInterval(() => {
    const current = useAppUpdateStore.getState()
    if (current.autoCheck && navigator.onLine !== false && !current.checking) {
      void checkForAppUpdates({ manual: false })
    }
  }, AUTO_CHECK_INTERVAL_MS)

  const onVisibilityChange = () => {
    if (document.visibilityState !== 'visible') {
      return
    }
    const current = useAppUpdateStore.getState()
    if (
      current.autoCheck &&
      navigator.onLine !== false &&
      !current.checking &&
      (current.lastCheckedAt === null || Date.now() - current.lastCheckedAt >= AUTO_CHECK_INTERVAL_MS)
    ) {
      void checkForAppUpdates({ manual: false })
    }
  }

  document.addEventListener('visibilitychange', onVisibilityChange)

  return () => {
    window.clearInterval(intervalId)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}
