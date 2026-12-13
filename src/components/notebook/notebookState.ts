import { useEffect } from 'react'
import { create } from 'zustand'
import { openNotesStage } from '../../app/stage.js'
import type { StudyTrack } from '../../services/chat/study.js'
import type { Session } from '../../services/chat/types.js'
import { listNotes, type NoteDraft, type NoteText } from '../../services/notebook/notes.js'

export type NotebookEntry =
  | { page: 'library'; track?: StudyTrack }
  | { page: 'edit'; draft: NoteDraft; exercise?: NoteText }
  | { page: 'organize'; track: StudyTrack; session: Session }

export const useNotebookDialog = create<{ entry: NotebookEntry | null }>(() => ({ entry: null }))
export const useNoteCountStore = create<{ count: number | null }>(() => ({ count: null }))

let trigger: HTMLElement | null = null
let countInitialized = false

export async function refreshNoteCount() {
  try {
    const notes = await listNotes()
    useNoteCountStore.setState({ count: notes.length })
  } catch {
    /* Keep the previous count if IndexedDB is temporarily unavailable. */
  }
}

export function useNoteCount(): number | null {
  useEffect(() => {
    if (!countInitialized) {
      countInitialized = true
      void refreshNoteCount()
    }
  }, [])
  return useNoteCountStore((s) => s.count)
}

export function openNotebook(entry: NotebookEntry = { page: 'library' }) {
  if (entry.page === 'library') {
    trigger = null
    useNotebookDialog.setState({ entry: null })
    openNotesStage(entry.track)
    return
  }
  trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  useNotebookDialog.setState({ entry })
}

export function closeNotebook(restoreFocus = true) {
  const previous = trigger
  trigger = null
  useNotebookDialog.setState({ entry: null })
  if (restoreFocus) {
    requestAnimationFrame(() => previous?.isConnected && previous.focus({ preventScroll: true }))
  }
}
