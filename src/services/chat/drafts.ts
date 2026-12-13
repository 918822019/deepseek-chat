import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import {
  cancelUpload,
  isImage,
  resolveMimeType,
  uploadAttachment,
  validateFiles,
  type UploadTask,
} from '../attachments.js'
import { validateInlineFiles } from './inlineFiles.js'
import type { FileAttachment } from './types.js'

export type DraftAttachment = {
  /** 本地标识，也是 IndexedDB 原件与上传任务的 key */
  id: string
  file: File
  isImage: boolean
  previewUrl: string | null
  local: boolean
}

type Draft = { text: string; attachments: DraftAttachment[] }

export const EMPTY_DRAFT: Draft = { text: '', attachments: [] }

const DRAFT_INDEX = 'chat-demo:drafts'
const draftKey = (id: string | null) =>
  id === null ? DRAFT_INDEX + ':new' : DRAFT_INDEX + ':session:' + id

function savedDraftIds(): (string | null)[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(DRAFT_INDEX) ?? '[]')
    return Array.isArray(ids)
      ? ids.filter((id) => id === null || typeof id === 'string').slice(0, 20)
      : []
  } catch {
    return []
  }
}

function restoreDrafts() {
  const drafts = new Map<string | null, Draft>()
  try {
    for (const id of savedDraftIds()) {
      const text = localStorage.getItem(draftKey(id))
      if (text) {
        drafts.set(id, { text, attachments: [] })
      }
    }
  } catch {
    // Storage can be unavailable in private windows.
  }
  return drafts
}

export const useDrafts = create<{ drafts: Map<string | null, Draft> }>(() => ({
  drafts: restoreDrafts(),
}))

const pendingDrafts = new Map<string | null, ReturnType<typeof setTimeout>>()

function persistDraft(id: string | null) {
  clearTimeout(pendingDrafts.get(id))
  pendingDrafts.delete(id)
  try {
    const text = getDraft(id).text
    const ids = savedDraftIds().filter((saved) => saved !== id)
    if (text) {
      localStorage.setItem(draftKey(id), text)
      ids.unshift(id)
    } else {
      localStorage.removeItem(draftKey(id))
    }
    for (const expired of ids.splice(20)) {
      localStorage.removeItem(draftKey(expired))
    }
    localStorage.setItem(DRAFT_INDEX, JSON.stringify(ids))
  } catch {
    // Keep the in-memory draft when storage is blocked or full.
  }
}

export const flushDrafts = () => {
  for (const id of pendingDrafts.keys()) {
    persistDraft(id)
  }
}

export const getDraft = (sessionId: string | null): Draft =>
  useDrafts.getState().drafts.get(sessionId) ?? EMPTY_DRAFT

const updateDraft = (sessionId: string | null, update: (draft: Draft) => Draft) =>
  useDrafts.setState((state) => {
    const draft = update(state.drafts.get(sessionId) ?? EMPTY_DRAFT)
    const drafts = new Map(state.drafts)
    if (draft.text || draft.attachments.length > 0) {
      drafts.set(sessionId, draft)
    } else {
      drafts.delete(sessionId)
    }
    return { drafts }
  })

export const setDraftText = (sessionId: string | null, text: string) => {
  updateDraft(sessionId, (draft) => ({ ...draft, text }))
  clearTimeout(pendingDrafts.get(sessionId))
  if (text) {
    pendingDrafts.set(
      sessionId,
      setTimeout(() => persistDraft(sessionId), 300)
    )
  } else {
    persistDraft(sessionId)
  }
}

const upload = (attachment: DraftAttachment, apiKey: string) => {
  // 上传任务负责记录错误，输入框的附件卡片展示失败及重试入口。
  void uploadAttachment(
    apiKey,
    attachment.id,
    attachment.file,
    attachment.file.name,
    attachment.isImage
  ).catch(() => {})
}

/** 整批校验通过后才创建预览和开始上传。 */
export const addDraftFiles = (
  sessionId: string | null,
  files: File[],
  apiKey: string | null,
  allowedImages = 0
): TranslationMessage | null => {
  if (files.length === 0) {
    return null
  }
  const attachments = getDraft(sessionId).attachments
  const error = apiKey
    ? validateFiles(files, attachments.length)
    : validateInlineFiles([...attachments.map((item) => item.file), ...files], allowedImages)
  return error ?? appendDraftFiles(sessionId, files, apiKey)
}

/** 截屏先留在本地草稿，发送时按所选模型处理图片。 */
export const addDraftScreenshot = (sessionId: string | null, file: File) => {
  const error = validateFiles([file], getDraft(sessionId).attachments.length)
  return error ?? appendDraftFiles(sessionId, [file], null)
}

function appendDraftFiles(sessionId: string | null, files: File[], apiKey: string | null) {
  const added = files.map((file): DraftAttachment => {
    const image = isImage(resolveMimeType(file))
    return {
      id: createId(),
      file,
      isImage: image,
      previewUrl: image ? URL.createObjectURL(file) : null,
      local: !apiKey,
    }
  })
  updateDraft(sessionId, (draft) => ({ ...draft, attachments: [...draft.attachments, ...added] }))
  if (apiKey) {
    added.forEach((attachment) => upload(attachment, apiKey))
  }
  return null
}

export const retryDraftAttachment = (
  sessionId: string | null,
  attachmentId: string,
  apiKey: string
) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (attachment) {
    upload(attachment, apiKey)
  }
}

/** 发送按钮和实际提交共用规则：有内容，且全部附件已上传成功。 */
export const prepareDraftMessage = (
  draft: Draft,
  tasks: Record<string, UploadTask>,
  native = true
) => {
  const text = draft.text.trim()
  if (!text && draft.attachments.length === 0) {
    return null
  }
  const files: (FileAttachment & { blob: Blob })[] = []
  for (const attachment of draft.attachments) {
    const task = tasks[attachment.id]
    const serverId = task?.status === 'done' ? task.serverId : null
    if (native && !attachment.local && !serverId) {
      return null
    }
    files.push({
      id: attachment.id,
      serverId,
      name: attachment.file.name,
      size: attachment.file.size,
      isImage: attachment.isImage,
      mimeType: resolveMimeType(attachment.file),
      blob: attachment.file,
    })
  }
  return { text, files }
}

const releaseAttachment = (attachment: DraftAttachment) => {
  cancelUpload(attachment.id)
  if (attachment.previewUrl) {
    URL.revokeObjectURL(attachment.previewUrl)
  }
}

export const removeDraftAttachment = (sessionId: string | null, attachmentId: string) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (!attachment) {
    return
  }
  releaseAttachment(attachment)
  updateDraft(sessionId, (draft) => ({
    ...draft,
    attachments: draft.attachments.filter((item) => item.id !== attachmentId),
  }))
}

/** 发送后原件与 serverId 已交给会话，释放预览和草稿上传任务。 */
export const clearSentDraft = (sessionId: string | null) => {
  clearDraft(sessionId)
}

/** 删除会话或替换历史成功后，释放尚未发送的草稿及上传任务。 */
export const clearDraft = (sessionId: string | null) => {
  getDraft(sessionId).attachments.forEach(releaseAttachment)
  setDraftText(sessionId, '')
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

export const clearAllDrafts = () => {
  for (const draft of useDrafts.getState().drafts.values()) {
    draft.attachments.forEach(releaseAttachment)
  }
  useDrafts.setState({ drafts: new Map() })
  for (const id of new Set([...savedDraftIds(), ...pendingDrafts.keys()])) {
    persistDraft(id)
  }
}
