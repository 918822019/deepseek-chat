import { create } from 'zustand'
import type { StudyTrack } from '../services/chat/study.js'

export type OverlayStage = 'none' | 'notes' | 'drill' | 'image' | 'zlibrary' | 'books' | 'publish' | 'admin'
export type DrillTab = 'practice' | 'papers' | 'tools'

type StageState = {
  overlayStage: OverlayStage
  bookId?: string | null
  notesTrack?: StudyTrack
  drillSessionId: string | null
  drillTab: DrillTab
}

export const useStageStore = create<StageState>(() => ({
  overlayStage: 'none',
  bookId: null,
  notesTrack: undefined,
  drillSessionId: null,
  drillTab: 'practice',
}))

export const openNotesStage = (track?: StudyTrack) =>
  useStageStore.setState({ overlayStage: 'notes', notesTrack: track })

export const openDrillStage = (sessionId: string | null, tab: DrillTab = 'practice') =>
  useStageStore.setState({
    overlayStage: 'drill',
    drillSessionId: sessionId,
    drillTab: tab,
  })

export const setDrillStageTab = (drillTab: DrillTab) => useStageStore.setState({ drillTab })

export const openImageStage = () => useStageStore.setState({ overlayStage: 'image' })

export const openZlibraryStage = () => useStageStore.setState({ overlayStage: 'zlibrary' })

export const openBooksStage = (bookId?: string) =>
  useStageStore.setState({ overlayStage: 'books', bookId: bookId ?? null })

export const openPublishStage = () => useStageStore.setState({ overlayStage: 'publish' })

export const openAdminStage = () => useStageStore.setState({ overlayStage: 'admin' })

export const clearOverlayStage = () => useStageStore.setState({ overlayStage: 'none', bookId: null })
