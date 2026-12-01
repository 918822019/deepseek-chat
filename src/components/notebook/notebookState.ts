import { create } from 'zustand'
import type { StudyTrack } from '../../services/chat/study.js'
import type { Session } from '../../services/chat/types.js'
import type { NoteDraft, NoteText } from '../../services/notebook/notes.js'

export type NotebookEntry =
  | { page: 'library'; track?: StudyTrack }
  | { page: 'edit'; draft: NoteDraft; exercise?: NoteText }
  | { page: 'organize'; track: StudyTrack; session: Session }

export const useNotebookDialog = create<{ entry: NotebookEntry | null }>(() => ({ entry: null }))
let trigger: HTMLElement | null = null
export function openNotebook(entry: NotebookEntry = { page: 'library' }) {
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
