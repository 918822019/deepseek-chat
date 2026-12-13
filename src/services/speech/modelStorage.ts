import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { LocalSpeechModelId } from './modelCatalog.js'

const DB_NAME = 'chat-demo-speech-models'
const DB_VERSION = 1

export type StoredSpeechAsset = {
  /** `${modelId}:${path}` */
  key: string
  modelId: LocalSpeechModelId
  path: string
  blob: Blob
  size: number
  contentType: string
  updatedAt: number
}

export type InstalledSpeechModel = {
  modelId: LocalSpeechModelId
  installedAt: number
  totalBytes: number
  files: string[]
  version: number
}

interface SpeechModelDB extends DBSchema {
  modelAssets: {
    key: string
    value: StoredSpeechAsset
    indexes: { modelId: LocalSpeechModelId }
  }
  installedModels: {
    key: LocalSpeechModelId
    value: InstalledSpeechModel
  }
}

let dbPromise: Promise<IDBPDatabase<SpeechModelDB>> | null = null

export const assetStoreKey = (modelId: string, path: string): string => `${modelId}:${path}`

const getSpeechModelDB = (): Promise<IDBPDatabase<SpeechModelDB>> =>
  (dbPromise ??= openDB<SpeechModelDB>(DB_NAME, DB_VERSION, {
    blocking(_current, _requested, event) {
      const database = event.target as IDBDatabase
      database.close()
      dbPromise = null
    },
    terminated() {
      dbPromise = null
    },
    upgrade(db) {
      if (!db.objectStoreNames.contains('modelAssets')) {
        const store = db.createObjectStore('modelAssets', { keyPath: 'key' })
        store.createIndex('modelId', 'modelId', { unique: false })
      }
      if (!db.objectStoreNames.contains('installedModels')) {
        db.createObjectStore('installedModels', { keyPath: 'modelId' })
      }
    },
  }).catch((error: unknown) => {
    dbPromise = null
    throw error
  }))

export const listInstalledSpeechModels = async (): Promise<InstalledSpeechModel[]> => {
  const db = await getSpeechModelDB()
  return db.getAll('installedModels')
}

export const getInstalledSpeechModel = async (
  modelId: LocalSpeechModelId
): Promise<InstalledSpeechModel | undefined> => {
  const db = await getSpeechModelDB()
  return db.get('installedModels', modelId)
}

/** 读取某个模型当前已缓存到 IndexedDB 的各文件字节数，用于断点续传跳过已完成文件 */
export const getCachedModelFileSizes = async (
  modelId: LocalSpeechModelId
): Promise<Map<string, number>> => {
  const db = await getSpeechModelDB()
  const tx = db.transaction('modelAssets', 'readonly')
  const index = tx.store.index('modelId')
  const sizes = new Map<string, number>()
  for (let cursor = await index.openCursor(modelId); cursor; cursor = await cursor.continue()) {
    if (cursor.value.size > 0 && cursor.value.blob.size === cursor.value.size) {
      sizes.set(cursor.value.path, cursor.value.size)
    }
  }
  return sizes
}

export const saveSpeechModelAsset = async (
  modelId: LocalSpeechModelId,
  path: string,
  blob: Blob,
  contentType: string
): Promise<void> => {
  const db = await getSpeechModelDB()
  await db.put('modelAssets', {
    key: assetStoreKey(modelId, path),
    modelId,
    path,
    blob,
    size: blob.size,
    contentType: contentType || blob.type || 'application/octet-stream',
    updatedAt: Date.now(),
  })
}

export const loadSpeechModelAsset = async (
  modelId: string,
  path: string
): Promise<StoredSpeechAsset | undefined> => {
  const db = await getSpeechModelDB()
  return db.get('modelAssets', assetStoreKey(modelId, path))
}

export const markSpeechModelInstalled = async (record: InstalledSpeechModel): Promise<void> => {
  const db = await getSpeechModelDB()
  await db.put('installedModels', record)
}

export const deleteSpeechModelStorage = async (modelId: LocalSpeechModelId): Promise<void> => {
  const db = await getSpeechModelDB()
  const tx = db.transaction(['installedModels', 'modelAssets'], 'readwrite')
  await tx.objectStore('installedModels').delete(modelId)
  const index = tx.objectStore('modelAssets').index('modelId')
  for (let cursor = await index.openCursor(modelId); cursor; cursor = await cursor.continue()) {
    await cursor.delete()
  }
  await tx.done
}

export const clearAllSpeechModelStorage = async (): Promise<void> => {
  const db = await getSpeechModelDB()
  const tx = db.transaction(['installedModels', 'modelAssets'], 'readwrite')
  await Promise.all([
    tx.objectStore('installedModels').clear(),
    tx.objectStore('modelAssets').clear(),
    tx.done,
  ])
}
