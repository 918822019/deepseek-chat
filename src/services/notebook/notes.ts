import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { StudyTrack } from '../chat/study.js'
import { createId } from '../../utils/id.js'

export const noteKinds = ['knowledge', 'mistake', 'vocabulary'] as const
export type NoteKind = (typeof noteKinds)[number]
export const kindLabels = {
  knowledge: 'notesKnowledge',
  mistake: 'notesMistakes',
  vocabulary: 'notesVocabulary',
} as const
export type NoteSource = { sessionId: string; messageId: string; replyTime: number }
export type NoteDraft = {
  id: string
  track: StudyTrack
  kind: NoteKind
  title: string
  cue: string
  body: string
  source?: NoteSource
}
export type StudyNote = NoteDraft & { mastered: boolean; updatedAt: number; revision: number }
export type NoteText = Pick<NoteDraft, 'title' | 'cue' | 'body'>

export const blankNote = (track: StudyTrack, kind: NoteKind): NoteDraft => ({
  id: createId(),
  track,
  kind,
  title: '',
  cue: '',
  body: '',
})

export const sourceNoteId = (source: NoteSource, origin: 'excerpt' | 'organized') =>
  JSON.stringify([origin, source.sessionId, source.messageId])

interface NotebookDB extends DBSchema {
  notes: { key: string; value: StudyNote }
}

// 笔记保留摘录，独立于聊天历史的替换和清理。
let opening: Promise<IDBPDatabase<NotebookDB>> | undefined
const database = () =>
  (opening ??= openDB<NotebookDB>('chat-demo-study-notebook', 1, {
    blocking(_current, _requested, event) {
      const database = event.target as IDBDatabase
      database.close()
      opening = undefined
    },
    terminated() {
      opening = undefined
    },
    upgrade(db) {
      db.createObjectStore('notes', { keyPath: 'id' })
    },
  }).catch((error: unknown) => {
    opening = undefined
    throw error
  }))

export const listNotes = async () =>
  (await (await database()).getAll('notes')).sort(
    (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)
  )

const clean = (draft: NoteDraft): NoteDraft => {
  const title = draft.title.trim()
  const body = draft.body.trim()
  if (!title || !body) {
    throw new Error('Empty note')
  }
  return { ...draft, title, cue: draft.cue.trim(), body }
}

/** 同一批草稿原子保存，重复采集同一来源时保留用户已经编辑过的版本。 */
export async function addNotes(drafts: NoteDraft[]) {
  const entries = drafts.map(clean)
  const tx = (await database()).transaction('notes', 'readwrite')
  let added = 0
  try {
    for (const draft of entries) {
      if ((await tx.store.getKey(draft.id)) !== undefined) {
        continue
      }
      await tx.store.add({ ...draft, mastered: false, updatedAt: Date.now(), revision: 1 })
      added++
    }
    await tx.done
  } catch (error) {
    try {
      tx.abort()
    } catch {
      /* 已结束的事务不能再次中止。 */
    }
    await tx.done.catch(() => {})
    throw error
  }
  return added
}

export class NoteChanged extends Error {}

/** 只更新当前记录，旧的编辑框不能覆盖另一个窗口刚保存的正文。 */
async function changeNote(id: string, revise: (current: StudyNote) => StudyNote | null) {
  const tx = (await database()).transaction('notes', 'readwrite')
  try {
    const current = await tx.store.get(id)
    if (!current) {
      throw new NoteChanged()
    }
    const next = revise(current)
    if (next) {
      await tx.store.put({ ...next, revision: current.revision + 1, updatedAt: Date.now() })
    } else {
      await tx.store.delete(id)
    }
    await tx.done
  } catch (error) {
    await tx.done.catch(() => {})
    throw error
  }
}

export const editNote = (draft: NoteDraft, revision: number) =>
  changeNote(draft.id, (current) => {
    if (revision !== current.revision) {
      throw new NoteChanged()
    }
    return { ...current, ...clean(draft), mastered: current.mastered }
  })

export const markNote = (id: string, mastered: boolean) =>
  changeNote(id, (current) => ({ ...current, mastered }))

export const deleteNote = (note: StudyNote) =>
  changeNote(note.id, (current) => {
    if (current.revision !== note.revision) {
      throw new NoteChanged()
    }
    return null
  })
