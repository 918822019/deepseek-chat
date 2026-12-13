export type BookOutlineItem = {
  id: string
  title: string
  page: number
  level: number
}

export type BookBookmark = {
  id: string
  page: number
  title: string
  note?: string
  createdAt: number
}

export type BookStudyMode = 'explain' | 'summary' | 'concepts' | 'quiz' | 'feynman' | 'translate' | 'ask'
export type BookSelectionAction = 'explain' | 'translate' | 'ask' | 'quiz'
export type BookContextScope = 'page' | 'chapter' | 'window'

export type BookNote = {
  id: string
  bookId: string
  page: number
  endPage?: number
  chapterTitle?: string
  mode: BookStudyMode
  title: string
  content: string
  quote?: string
  createdAt: number
}

export type BookFlashcardMastery = 'new' | 'learning' | 'mastered'
export type BookFlashcardRating = 'again' | 'good' | 'easy'

export type BookFlashcard = {
  id: string
  bookId: string
  page: number
  endPage?: number
  chapterTitle?: string
  front: string
  back: string
  mastery: BookFlashcardMastery
  reviewCount: number
  nextReviewAt: number
  createdAt: number
}

export type BookPlanItem = {
  id: string
  day: number
  title: string
  startPage: number
  endPage: number
  focus: string
  completed: boolean
}

export type BookStudyPlan = {
  goal: string
  totalDays: number
  createdAt: number
  items: BookPlanItem[]
}

export type BookRecord = {
  id: string
  title: string
  author: string
  fileName: string
  size: number
  pageCount: number
  addedAt: number
  lastOpenedAt: number
  currentPage: number
  furthestPage: number
  outline: BookOutlineItem[]
  bookmarks: BookBookmark[]
  notes: BookNote[]
  flashcards?: BookFlashcard[]
  studyPlan?: BookStudyPlan
  chatHistory?: BookChatTurn[]
}

export type BookChatTurn = {
  id: string
  role: 'user' | 'assistant'
  mode: BookStudyMode
  scopeLabel: string
  pageRange: [number, number]
  content: string
  reasoning?: string
  createdAt: number
  error?: string
  streaming?: boolean
}

export type BookSearchHit = {
  page: number
  snippet: string
  matchCount: number
}
