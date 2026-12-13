import { create } from 'zustand'
import {
  setAsrEngine,
  setLocalAsrModel,
  setLocalTtsModel,
  setTtsEngine,
  useSettings,
} from '../settings.js'
import {
  buildSpeechModelFileUrl,
  getSpeechModelDefinition,
  listSpeechModelsByKind,
  normalizeCustomMirrorOrigin,
  type LocalAsrModelId,
  type LocalSpeechModelId,
  type LocalTtsModelId,
} from './modelCatalog.js'
import {
  clearAllSpeechModelStorage,
  deleteSpeechModelStorage,
  getCachedModelFileSizes,
  listInstalledSpeechModels,
  markSpeechModelInstalled,
  saveSpeechModelAsset,
  type InstalledSpeechModel,
} from './modelStorage.js'
import { requestPersistentSpeechStorage } from './platform.js'

const MANIFEST_VERSION = 1

export type SpeechDownloadStatus = 'downloading' | 'error'

export type SpeechDownloadState = {
  modelId: LocalSpeechModelId
  status: SpeechDownloadStatus
  loadedBytes: number
  totalBytes: number
  /** 0 ~ 100 整数进度 */
  progress: number
  currentFile: string
  completedFiles: number
  totalFiles: number
  errorCode?: 'network' | 'storage' | 'invalidMirror'
  errorMessage?: string
}

type SpeechModelsStore = {
  ready: boolean
  loading: boolean
  storageError: boolean
  installed: Partial<Record<LocalSpeechModelId, InstalledSpeechModel>>
  downloads: Partial<Record<LocalSpeechModelId, SpeechDownloadState>>
}

export const useSpeechModels = create<SpeechModelsStore>(() => ({
  ready: false,
  loading: false,
  storageError: false,
  installed: {},
  downloads: {},
}))

const activeControllers = new Map<LocalSpeechModelId, AbortController>()
const unloadListeners = new Set<(modelId?: LocalSpeechModelId) => void>()

/** Worker 引擎可注册模型卸载回调，在删除本地模型时同步释放内存中的推理实例 */
export const onSpeechModelUnloaded = (listener: (modelId?: LocalSpeechModelId) => void) => {
  unloadListeners.add(listener)
  return () => {
    unloadListeners.delete(listener)
  }
}

const notifyModelUnloaded = (modelId?: LocalSpeechModelId) => {
  for (const listener of unloadListeners) {
    listener(modelId)
  }
}

let initPromise: Promise<void> | null = null

export const initSpeechModels = (): Promise<void> => {
  if (useSpeechModels.getState().ready) {
    return Promise.resolve()
  }
  if (initPromise) {
    return initPromise
  }
  useSpeechModels.setState({ loading: true })
  initPromise = listInstalledSpeechModels()
    .then((records) => {
      const installed: Partial<Record<LocalSpeechModelId, InstalledSpeechModel>> = {}
      for (const record of records) {
        if (getSpeechModelDefinition(record.modelId)) {
          installed[record.modelId] = record
        }
      }
      useSpeechModels.setState({
        ready: true,
        loading: false,
        storageError: false,
        installed,
      })
    })
    .catch(() => {
      useSpeechModels.setState({
        ready: true,
        loading: false,
        storageError: true,
      })
    })
    .finally(() => {
      initPromise = null
    })
  return initPromise
}

export const isSpeechModelInstalled = (modelId: LocalSpeechModelId): boolean =>
  Boolean(useSpeechModels.getState().installed[modelId])

export const totalInstalledSpeechBytes = (
  installed: Partial<Record<LocalSpeechModelId, InstalledSpeechModel>>
): number =>
  Object.values(installed).reduce((sum, record) => sum + (record?.totalBytes ?? 0), 0)

export const activateLocalSpeechModel = (modelId: LocalSpeechModelId) => {
  const def = getSpeechModelDefinition(modelId)
  if (!def) {
    return
  }
  if (def.kind === 'asr') {
    setLocalAsrModel(def.id as LocalAsrModelId)
    setAsrEngine('local')
  } else {
    setLocalTtsModel(def.id as LocalTtsModelId)
    setTtsEngine('local')
  }
}

const omitModelKey = <T>(
  record: Partial<Record<LocalSpeechModelId, T>>,
  target: LocalSpeechModelId
): Partial<Record<LocalSpeechModelId, T>> => {
  const next: Partial<Record<LocalSpeechModelId, T>> = {}
  for (const [key, value] of Object.entries(record) as [LocalSpeechModelId, T | undefined][]) {
    if (key !== target && value !== undefined) {
      next[key] = value
    }
  }
  return next
}

const updateDownloadState = (
  modelId: LocalSpeechModelId,
  next: SpeechDownloadState | undefined
) => {
  useSpeechModels.setState((state) => ({
    downloads:
      next === undefined
        ? omitModelKey(state.downloads, modelId)
        : { ...state.downloads, [modelId]: next },
  }))
}

const fetchFileBlobWithProgress = async (
  url: string,
  signal: AbortSignal,
  onProgress: (loadedInFile: number, fileTotal: number) => void
): Promise<{ blob: Blob; contentType: string }> => {
  const response = await fetch(url, { signal })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`)
  }
  const contentType = response.headers.get('content-type') || 'application/octet-stream'
  const total = Number(response.headers.get('content-length') ?? 0)
  if (!response.body) {
    const blob = await response.blob()
    onProgress(blob.size, blob.size)
    return { blob, contentType }
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let loaded = 0
  let finished = false
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) {
        finished = true
        break
      }
      if (value && value.byteLength > 0) {
        const copy = new Uint8Array(new ArrayBuffer(value.byteLength))
        copy.set(value)
        chunks.push(copy)
        loaded += copy.byteLength
        onProgress(loaded, total)
      }
    }
  } finally {
    if (!finished) {
      void reader.cancel().catch(() => {})
    }
    reader.releaseLock()
  }
  const blob = new Blob(chunks, { type: contentType })
  chunks.length = 0
  return { blob, contentType }
}

/**
 * 下载并离线持久化指定的本地 ASR / TTS 模型。
 * 支持断点续传（已完成落盘的子文件直接复用）与随时取消。
 */
export const downloadSpeechModel = async (
  modelId: LocalSpeechModelId,
  options: { autoActivate?: boolean } = {}
): Promise<boolean> => {
  const def = getSpeechModelDefinition(modelId)
  if (!def) {
    return false
  }
  if (activeControllers.has(modelId)) {
    return false
  }
  await initSpeechModels()
  void requestPersistentSpeechStorage()

  const { speechMirror, speechCustomMirror } = useSettings.getState()
  if (speechMirror === 'custom' && !normalizeCustomMirrorOrigin(speechCustomMirror)) {
    updateDownloadState(modelId, {
      modelId,
      status: 'error',
      loadedBytes: 0,
      totalBytes: def.estimatedBytes,
      progress: 0,
      currentFile: '',
      completedFiles: 0,
      totalFiles: def.files.length,
      errorCode: 'invalidMirror',
    })
    return false
  }

  const controller = new AbortController()
  activeControllers.set(modelId, controller)

  let cachedSizes: Map<string, number>
  try {
    cachedSizes = await getCachedModelFileSizes(modelId)
  } catch (error) {
    activeControllers.delete(modelId)
    updateDownloadState(modelId, {
      modelId,
      status: 'error',
      loadedBytes: 0,
      totalBytes: def.estimatedBytes,
      progress: 0,
      currentFile: '',
      completedFiles: 0,
      totalFiles: def.files.length,
      errorCode: 'storage',
      errorMessage: error instanceof Error ? error.message : String(error),
    })
    return false
  }

  let completedBytes = 0
  let completedFiles = 0
  for (const file of def.files) {
    const cached = cachedSizes.get(file)
    if (cached && cached > 0) {
      completedBytes += cached
      completedFiles++
    }
  }

  let estimatedTotal = Math.max(def.estimatedBytes, completedBytes)
  updateDownloadState(modelId, {
    modelId,
    status: 'downloading',
    loadedBytes: completedBytes,
    totalBytes: estimatedTotal,
    progress: Math.min(99, Math.round((completedBytes / estimatedTotal) * 100)),
    currentFile: def.files[0] ?? '',
    completedFiles,
    totalFiles: def.files.length,
  })

  try {
    for (const filePath of def.files) {
      controller.signal.throwIfAborted()
      const alreadyCached = cachedSizes.get(filePath)
      if (alreadyCached && alreadyCached > 0) {
        continue
      }

      const url = buildSpeechModelFileUrl(def.repo, filePath, speechMirror, speechCustomMirror)
      let knownFileTotal = 0
      let lastReportTime = 0

      updateDownloadState(modelId, {
        modelId,
        status: 'downloading',
        loadedBytes: completedBytes,
        totalBytes: estimatedTotal,
        progress: Math.min(99, Math.round((completedBytes / estimatedTotal) * 100)),
        currentFile: filePath,
        completedFiles,
        totalFiles: def.files.length,
      })

      const { blob, contentType } = await fetchFileBlobWithProgress(
        url,
        controller.signal,
        (inFileLoaded, fileTotal) => {
          if (fileTotal > knownFileTotal) {
            knownFileTotal = fileTotal
          }
          const currentLoaded = completedBytes + inFileLoaded
          if (currentLoaded > estimatedTotal) {
            estimatedTotal = currentLoaded
          }
          const now = Date.now()
          if (now - lastReportTime < 90 && inFileLoaded < fileTotal) {
            return
          }
          lastReportTime = now
          updateDownloadState(modelId, {
            modelId,
            status: 'downloading',
            loadedBytes: currentLoaded,
            totalBytes: estimatedTotal,
            progress: Math.min(99, Math.round((currentLoaded / estimatedTotal) * 100)),
            currentFile: filePath,
            completedFiles,
            totalFiles: def.files.length,
          })
        }
      )

      controller.signal.throwIfAborted()
      if (blob.size === 0) {
        throw new Error(`Empty response for ${filePath}`)
      }
      try {
        await saveSpeechModelAsset(modelId, filePath, blob, contentType)
      } catch (storageErr) {
        const tagged = new Error(
          storageErr instanceof Error ? storageErr.message : 'IndexedDB write failed'
        )
        tagged.name = 'SpeechStorageError'
        throw tagged
      }
      completedBytes += blob.size
      completedFiles++
      if (completedBytes > estimatedTotal) {
        estimatedTotal = completedBytes
      }
      updateDownloadState(modelId, {
        modelId,
        status: 'downloading',
        loadedBytes: completedBytes,
        totalBytes: estimatedTotal,
        progress: Math.min(99, Math.round((completedBytes / estimatedTotal) * 100)),
        currentFile: filePath,
        completedFiles,
        totalFiles: def.files.length,
      })
    }

    controller.signal.throwIfAborted()
    const record: InstalledSpeechModel = {
      modelId,
      installedAt: Date.now(),
      totalBytes: completedBytes,
      files: [...def.files],
      version: MANIFEST_VERSION,
    }
    await markSpeechModelInstalled(record)

    useSpeechModels.setState((state) => ({
      storageError: false,
      installed: { ...state.installed, [modelId]: record },
      downloads: omitModelKey(state.downloads, modelId),
    }))

    const shouldActivate =
      options.autoActivate ??
      (() => {
        const currentSettings = useSettings.getState()
        const installed = useSpeechModels.getState().installed
        const siblings = listSpeechModelsByKind(def.kind).filter((item) => installed[item.id])
        if (siblings.length <= 1) {
          return true
        }
        return def.kind === 'asr'
          ? currentSettings.localAsrModel === modelId
          : currentSettings.localTtsModel === modelId
      })()

    if (shouldActivate) {
      activateLocalSpeechModel(modelId)
    }
    return true
  } catch (error) {
    if (controller.signal.aborted) {
      updateDownloadState(modelId, undefined)
      return false
    }
    const isStorage = error instanceof Error && error.name === 'SpeechStorageError'
    updateDownloadState(modelId, {
      modelId,
      status: 'error',
      loadedBytes: completedBytes,
      totalBytes: estimatedTotal,
      progress: Math.min(99, Math.round((completedBytes / Math.max(1, estimatedTotal)) * 100)),
      currentFile: '',
      completedFiles,
      totalFiles: def.files.length,
      errorCode: isStorage ? 'storage' : 'network',
      errorMessage: error instanceof Error ? error.message : String(error),
    })
    return false
  } finally {
    if (activeControllers.get(modelId) === controller) {
      activeControllers.delete(modelId)
    }
  }
}

export const cancelSpeechModelDownload = (modelId: LocalSpeechModelId) => {
  const controller = activeControllers.get(modelId)
  if (controller) {
    activeControllers.delete(modelId)
    controller.abort()
  }
  updateDownloadState(modelId, undefined)
}

const clearKokoroVoiceCache = async () => {
  if (typeof caches === 'undefined') {
    return
  }
  try {
    await caches.delete('kokoro-voices')
  } catch {
    // 忽略 Cache API 不可用或拒绝访问的情况
  }
}

export const removeSpeechModel = async (modelId: LocalSpeechModelId): Promise<void> => {
  cancelSpeechModelDownload(modelId)
  notifyModelUnloaded(modelId)
  await deleteSpeechModelStorage(modelId)
  await clearKokoroVoiceCache()

  useSpeechModels.setState((state) => ({
    installed: omitModelKey(state.installed, modelId),
    downloads: omitModelKey(state.downloads, modelId),
  }))

  const def = getSpeechModelDefinition(modelId)
  if (!def) {
    return
  }
  const remaining = listSpeechModelsByKind(def.kind).find(
    (item) => item.id !== modelId && Boolean(useSpeechModels.getState().installed[item.id])
  )
  const settings = useSettings.getState()
  if (def.kind === 'asr' && settings.localAsrModel === modelId) {
    if (remaining) {
      setLocalAsrModel(remaining.id as LocalAsrModelId)
    } else if (settings.asrEngine === 'local') {
      setAsrEngine('cloud')
    }
  } else if (def.kind === 'tts' && settings.localTtsModel === modelId) {
    if (remaining) {
      setLocalTtsModel(remaining.id as LocalTtsModelId)
    } else if (settings.ttsEngine === 'local') {
      setTtsEngine('cloud')
    }
  }
}

export const clearAllSpeechModels = async (): Promise<void> => {
  for (const id of [...activeControllers.keys()]) {
    cancelSpeechModelDownload(id)
  }
  notifyModelUnloaded()
  await clearAllSpeechModelStorage()
  await clearKokoroVoiceCache()
  useSpeechModels.setState({ installed: {}, downloads: {} })
  const settings = useSettings.getState()
  if (settings.asrEngine === 'local') {
    setAsrEngine('cloud')
  }
  if (settings.ttsEngine === 'local') {
    setTtsEngine('cloud')
  }
}
