import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { inspectPdfBook } from './pdfReader.js'
import type {
  BookChatTurn,
  BookFlashcard,
  BookFlashcardRating,
  BookNote,
  BookRecord,
  BookStudyPlan,
} from './types.js'

export { exportBookNotesMarkdown } from './markdown.js'

interface BookDB extends DBSchema {
  books: { key: string; value: BookRecord }
  files: { key: string; value: { id: string; blob: Blob } }
}

type Database = IDBPDatabase<BookDB>
let opening: Promise<Database> | undefined

function database(): Promise<Database> {
  if (opening) {
    return opening
  }
  const reset = () => {
    if (opening === pending) {
      opening = undefined
    }
  }
  const pending = new Promise<Database>((resolve, reject) => {
    let blocked = false
    openDB<BookDB>('deepseek-chat-books', 1, {
      upgrade(db) {
        db.createObjectStore('books', { keyPath: 'id' })
        db.createObjectStore('files', { keyPath: 'id' })
      },
      blocked() {
        blocked = true
        reject(new Error('请关闭其他使用书库的窗口后重试。'))
      },
      blocking(_current, _requested, event) {
        const connection = event.target as IDBDatabase
        connection.close()
        reset()
      },
      terminated: reset,
    }).then((db) => {
      // blocked 后的打开请求无法撤销，不保留迟到的连接。
      if (blocked) {
        db.close()
      } else {
        resolve(db)
      }
    }, reject)
  })
  opening = pending
  void pending.catch(reset)
  return pending
}

// 只重试尚未创建事务的操作，避免翻转书签等写入执行两次。
async function begin<T>(start: (db: Database) => T): Promise<T> {
  const connection = database()
  const db = await connection
  try {
    return start(db)
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'InvalidStateError')) {
      throw error
    }
    if (opening === connection) {
      opening = undefined
    }
    return start(await database())
  }
}

const startWrite = (db: Database) => db.transaction(['books', 'files'], 'readwrite')

async function write<T>(
  apply: (tx: ReturnType<typeof startWrite>) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const tx = await begin(startWrite)
  const abort = () => {
    try {
      tx.abort()
    } catch {
      // 已提交或已中止的事务不能再次中止。
    }
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    signal?.throwIfAborted()
    const result = await apply(tx)
    await tx.done
    return result
  } catch (error) {
    abort()
    await tx.done.catch(() => {})
    signal?.throwIfAborted()
    throw error
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

type NewBookNote = Omit<BookNote, 'id' | 'bookId' | 'createdAt'>
type NewFlashcard = Pick<BookFlashcard, 'page' | 'endPage' | 'chapterTitle' | 'front' | 'back'>

function savedTurns(turns: BookChatTurn[]) {
  return turns.slice(-40).map((turn) => {
    const copy = { ...turn }
    delete copy.streaming
    return copy
  })
}

function normalizeBook(book: BookRecord) {
  return {
    ...book,
    flashcards: book.flashcards ?? [],
    studyPlan: book.studyPlan ?? undefined,
    chatHistory: savedTurns(book.chatHistory ?? []),
  }
}

const reviewDays = { good: [1, 3, 7, 14], easy: [4, 14, 30] }

export type BookLibraryState = {
  books: BookRecord[]
  ready: boolean
  loading: boolean
  importing: boolean
  error: string | null
  activeBookId: string | null
  initBookLibrary: () => Promise<void>
  importPdfBook: (file: File, signal?: AbortSignal) => Promise<BookRecord>
  getBookBlob: (id: string) => Promise<Blob | undefined>
  selectBook: (id: string | null) => void
  updateBookPage: (id: string, page: number) => Promise<void>
  renameBook: (id: string, title: string) => Promise<void>
  deleteBook: (id: string) => Promise<void>
  toggleBookmark: (bookId: string, page: number, title?: string) => Promise<void>
  removeBookmark: (bookId: string, bookmarkId: string) => Promise<void>
  addBookNote: (bookId: string, note: NewBookNote) => Promise<BookNote>
  removeBookNote: (bookId: string, noteId: string) => Promise<void>
  addFlashcards: (bookId: string, cards: NewFlashcard[]) => Promise<BookFlashcard[]>
  reviewFlashcard: (
    bookId: string,
    cardId: string,
    rating: BookFlashcardRating
  ) => Promise<BookFlashcard | undefined>
  removeFlashcard: (bookId: string, cardId: string) => Promise<void>
  saveStudyPlan: (bookId: string, plan: Omit<BookStudyPlan, 'createdAt'>) => Promise<BookStudyPlan>
  togglePlanItem: (bookId: string, itemId: string) => Promise<void>
  clearStudyPlan: (bookId: string) => Promise<void>
  saveChatHistory: (bookId: string, turns: BookChatTurn[]) => Promise<void>
}

const recentFirst = (a: BookRecord, b: BookRecord) =>
  b.lastOpenedAt - a.lastOpenedAt || b.addedAt - a.addedAt

const bookPage = (book: BookRecord, page: number) =>
  Math.min(book.pageCount, Math.max(1, Math.trunc(page) || 1))

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const useBookLibraryStore = create<BookLibraryState>((set, get) => {
  let loading: Promise<void> | undefined
  let imports = 0

  async function run<T>(action: () => Promise<T>, signal?: AbortSignal) {
    set({ error: null })
    try {
      return await action()
    } catch (error) {
      signal?.throwIfAborted()
      set({ error: message(error) })
      throw error
    }
  }

  // 事务内读取最新版本，连续翻页、加书签和跨窗口写笔记不会相互覆盖。
  function revise<T>(id: string, update: (book: ReturnType<typeof normalizeBook>) => T) {
    return run(async () => {
      const { updated, result } = await write(async (tx) => {
        const store = tx.objectStore('books')
        const record = await store.get(id)
        if (!record) {
          throw new Error('书籍已被删除或不存在。')
        }
        const book = normalizeBook(record)
        const value = update(book)
        await store.put(book)
        return { updated: book, result: value }
      })
      set(({ books }) => ({
        books: [updated, ...books.filter((book) => book.id !== id)].sort(recentFirst),
      }))
      return result
    })
  }

  return {
    books: [],
    ready: false,
    loading: false,
    importing: false,
    error: null,
    activeBookId: null,

    initBookLibrary() {
      if (loading) {
        return loading
      }
      if (get().ready) {
        return Promise.resolve()
      }
      set({ loading: true })
      loading = run(async () => {
        const tx = await begin((db) => db.transaction('books'))
        const [books] = await Promise.all([tx.store.getAll(), tx.done])
        set({ books: books.map(normalizeBook).sort(recentFirst), ready: true })
      }).finally(() => {
        loading = undefined
        set({ loading: false })
      })
      return loading
    },

    async importPdfBook(file, signal) {
      imports++
      set({ importing: true })
      try {
        return await run(async () => {
          signal?.throwIfAborted()
          if (!/\.pdf$/i.test(file.name) || !file.size) {
            throw new Error('请选择非空的 PDF 文件。')
          }
          if (file.size > 120 * 1024 * 1024) {
            throw new Error('PDF 文件不能超过 120 MB。')
          }
          await get().initBookLibrary()
          const metadata = await inspectPdfBook(file, file.name, signal)
          signal?.throwIfAborted()
          if (metadata.pageCount < 1) {
            throw new Error('PDF 没有可阅读的页面。')
          }
          const now = Date.now()
          const book = normalizeBook({
            ...metadata,
            id: createId(),
            fileName: file.name,
            size: file.size,
            addedAt: now,
            lastOpenedAt: now,
            currentPage: 1,
            furthestPage: 1,
            bookmarks: [],
            notes: [],
          })
          await write(async (tx) => {
            await tx.objectStore('books').add(book)
            await tx.objectStore('files').add({ id: book.id, blob: file })
          }, signal)
          set(({ books }) => ({
            books: [book, ...books].sort(recentFirst),
            activeBookId: book.id,
          }))
          return book
        }, signal)
      } finally {
        imports--
        set({ importing: imports > 0 })
      }
    },

    getBookBlob(id) {
      return run(async () => {
        const tx = await begin((db) => db.transaction('files'))
        const [file] = await Promise.all([tx.store.get(id), tx.done])
        return file?.blob
      })
    },

    selectBook(id) {
      set({ activeBookId: id })
    },

    updateBookPage(id, page) {
      return revise(id, (book) => {
        book.currentPage = bookPage(book, page)
        book.furthestPage = Math.max(book.currentPage, book.furthestPage)
        book.lastOpenedAt = Date.now()
      })
    },

    renameBook(id, title) {
      return revise(id, (book) => {
        if (!title.trim()) {
          throw new Error('书名不能为空。')
        }
        book.title = title.trim()
      })
    },

    deleteBook(id) {
      return run(async () => {
        await write(async (tx) => {
          await tx.objectStore('books').delete(id)
          await tx.objectStore('files').delete(id)
        })
        set(({ books, activeBookId }) => ({
          books: books.filter((book) => book.id !== id),
          activeBookId: activeBookId === id ? null : activeBookId,
        }))
      })
    },

    toggleBookmark(id, page, title) {
      return revise(id, (book) => {
        const target = bookPage(book, page)
        const existing = book.bookmarks.findIndex((mark) => mark.page === target)
        if (existing >= 0) {
          book.bookmarks.splice(existing, 1)
        } else {
          book.bookmarks.push({
            id: createId(),
            page: target,
            title: title?.trim() || `p. ${target}`,
            createdAt: Date.now(),
          })
          book.bookmarks.sort((a, b) => a.page - b.page)
        }
      })
    },

    removeBookmark(id, bookmarkId) {
      return revise(id, (book) => {
        book.bookmarks = book.bookmarks.filter((mark) => mark.id !== bookmarkId)
      })
    },

    async addBookNote(bookId, draft) {
      const note: BookNote = {
        ...draft,
        id: createId(),
        bookId,
        title: draft.title.trim(),
        content: draft.content.trim(),
        createdAt: Date.now(),
      }
      await revise(bookId, (book) => {
        if (!note.title || !note.content) {
          throw new Error('笔记标题和正文不能为空。')
        }
        note.page = bookPage(book, note.page)
        if (note.endPage !== undefined) {
          note.endPage = Math.max(note.page, bookPage(book, note.endPage))
        }
        book.notes.unshift(note)
      })
      return note
    },

    removeBookNote(id, noteId) {
      return revise(id, (book) => {
        book.notes = book.notes.filter((note) => note.id !== noteId)
      })
    },

    addFlashcards(bookId, cards) {
      return revise(bookId, (book) => {
        const now = Date.now()
        const added = cards.map((draft): BookFlashcard => {
          const front = draft.front.trim()
          const back = draft.back.trim()
          if (!front || !back) {
            throw new Error('闪卡正面和背面不能为空。')
          }
          const page = bookPage(book, draft.page)
          const endPage = draft.endPage === undefined
            ? undefined
            : Math.max(page, bookPage(book, draft.endPage))
          return {
            id: createId(),
            bookId,
            page,
            endPage,
            chapterTitle: draft.chapterTitle,
            front,
            back,
            mastery: 'new',
            reviewCount: 0,
            nextReviewAt: now,
            createdAt: now,
          }
        })
        book.flashcards.push(...added)
        return added
      })
    },

    reviewFlashcard(bookId, cardId, rating) {
      return revise(bookId, (book) => {
        const card = book.flashcards.find((item) => item.id === cardId)
        if (!card) {
          return undefined
        }
        const now = Date.now()
        card.reviewCount++
        if (rating === 'again') {
          card.mastery = 'learning'
          card.nextReviewAt = now + 10 * 60 * 1000
        } else {
          const days = reviewDays[rating]
          const interval = days[Math.min(card.reviewCount - 1, days.length - 1)]
          card.mastery = rating === 'easy' || card.reviewCount >= 2 ? 'mastered' : 'learning'
          card.nextReviewAt = now + interval * 86_400_000
        }
        return card
      })
    },

    removeFlashcard(bookId, cardId) {
      return revise(bookId, (book) => {
        book.flashcards = book.flashcards.filter((card) => card.id !== cardId)
      })
    },

    saveStudyPlan(bookId, plan) {
      return revise(bookId, (book) => {
        const items = plan.items.map((item) => {
          const startPage = bookPage(book, item.startPage)
          const endPage = Math.max(startPage, bookPage(book, item.endPage))
          return { ...item, startPage, endPage }
        })
        book.studyPlan = { ...plan, items, createdAt: Date.now() }
        return book.studyPlan
      })
    },

    togglePlanItem(bookId, itemId) {
      return revise(bookId, (book) => {
        const item = book.studyPlan?.items.find((entry) => entry.id === itemId)
        if (item) {
          item.completed = !item.completed
        }
      })
    },

    clearStudyPlan(bookId) {
      return revise(bookId, (book) => {
        book.studyPlan = undefined
      })
    },

    saveChatHistory(bookId, turns) {
      return revise(bookId, (book) => {
        book.chatHistory = savedTurns(turns)
      })
    },
  }
})
