export type * from './types.js'
export {
  extractPdfPagesText,
  getChapterRange,
  getScopeRange,
  inspectPdfBook,
  openPdfDocument,
  renderPdfPage,
  renderPdfTextLayer,
  searchPdfBook,
  type BookTextOptions,
  type BookTextResult,
} from './pdfReader.js'
export { exportBookNotesMarkdown, useBookLibraryStore, type BookLibraryState } from './library.js'
export {
  buildBookStudyMessages,
  generateBookFlashcards,
  generateBookStudyPlan,
  saveBookNoteToNotebook,
  streamBookStudyReply,
  type BookStudyDelta,
  type BookStudyParams,
  type BookStudyRequest,
} from './aiTutor.js'
