import { useCallback, useEffect, useState } from 'react'
import { openBooksStage, useStageStore } from '../../app/stage.js'
import { useTranslate } from '../../i18n/index.js'
import { getChapterRange, openPdfDocument, useBookLibraryStore, type BookRecord } from '../../services/books/index.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconSearchOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { BookIcon } from './BookIcon.js'
import { BookShelf } from './BookShelf.js'
import { BookReaderPane } from './BookReaderPane.js'
import { BookTutorPane } from './BookTutorPane.js'
import styles from './BookStudy.module.css'

export type StudyPaneProps = {
  book: BookRecord
  pdf: Awaited<ReturnType<typeof openPdfDocument>>['pdf']
  jump: (page: number) => void
}
export type ReaderPanel = 'outline' | 'bookmarks' | 'search' | null
export type SelectionRequest = {
  id: string
  text: string
  page: number
  action: 'explain' | 'translate' | 'ask'
}

export function BookStudyStageView({ onBack }: { onBack: () => void }) {
  const bookId = useStageStore(s => s.bookId)
  const book = useBookLibraryStore(s => s.books.find(item => item.id === bookId))
  const selectBook = useBookLibraryStore(s => s.selectBook)
  useEffect(() => {
    selectBook(bookId ?? null)
    return () => selectBook(null)
  }, [bookId, selectBook])
  return book ? <Workspace key={book.id} book={book} /> : <BookShelf onBack={onBack} />
}

function writeError() {
  showToast({ key: 'bookWriteError', type: 'error' })
}

function Workspace({ book }: { book: BookRecord }) {
  const t = useTranslate()
  const [pdf, setPdf] = useState<StudyPaneProps['pdf']>()
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  const [panel, setPanel] = useState<ReaderPanel>(null)
  const [tutor, setTutor] = useState(false)
  const [selectionRequest, setSelectionRequest] = useState<SelectionRequest>()
  const { id, currentPage, pageCount, outline } = book
  const { title } = getChapterRange(outline, pageCount, currentPage)
  const bookmarked = book.bookmarks.some(mark => mark.page === currentPage)
  const { getBookBlob, updateBookPage, toggleBookmark } = useBookLibraryStore.getState()

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let doc: Awaited<ReturnType<typeof openPdfDocument>> | undefined
    setFailed(false)
    async function load() {
      const blob = await getBookBlob(id)
      signal.throwIfAborted()
      if (!blob) {throw new Error('Missing PDF')}
      doc = await openPdfDocument(blob, signal)
      if (signal.aborted) {return void doc.destroy()}
      setPdf(doc.pdf)
      const current = useBookLibraryStore.getState().books.find(b => b.id === id)
      if (current) {void updateBookPage(id, current.currentPage).catch(writeError)}
    }
    void load().catch(() => { if (!signal.aborted) {setFailed(true)} })
    return () => {
      controller.abort()
      void doc?.destroy()
    }
  }, [id, attempt, getBookBlob, updateBookPage])

  const jump = useCallback((page: number) => {
    if (!Number.isFinite(page)) {return}
    setTutor(false)
    setPanel(null)
    if (page !== currentPage) {void updateBookPage(id, page).catch(writeError)}
  }, [id, currentPage, updateBookPage])
  const togglePanel = (next: ReaderPanel) => {
    setTutor(false)
    setPanel(panel === next ? null : next)
  }
  const contents = panel === 'outline' || panel === 'bookmarks'
  return <section className={styles.workspace} data-tutor={tutor}>
    <header className={styles.workspaceBar}>
      <IconButton size="m" icon={<TaskIcon name="back" />} tooltip={t('bookBackShelf')} onClick={() => openBooksStage()} />
      <div className={styles.heading}>
        <strong title={book.title}>{book.title}</strong>
        <span title={title}>{title}</span>
      </div>
      <span className={styles.progress}>p.{currentPage} / {pageCount}</span>
      <IconButton size="m" icon={<BookIcon name="bookmark" filled={bookmarked} />} aria-pressed={bookmarked}
        tooltip={t(bookmarked ? 'bookUnmark' : 'bookMark')} onClick={() => void toggleBookmark(id, currentPage, title).catch(writeError)} />
      <IconButton size="m" icon={<BookIcon name="outline" />} tooltip={t('bookContents')} disabled={!pdf}
        aria-expanded={contents} onClick={() => togglePanel(contents ? null : 'outline')} />
      <IconButton size="m" icon={<IconSearchOutline16 />} tooltip={t('bookSearch')} disabled={!pdf}
        aria-expanded={panel === 'search'} onClick={() => togglePanel('search')} />
    </header>
    {pdf ? <>
      <div className={styles.mobileTabs}>
        <button type="button" aria-pressed={!tutor} onClick={() => setTutor(false)}>{t('bookRead')}</button>
        <button type="button" aria-pressed={tutor} onClick={() => { setTutor(true); setPanel(null) }}>{t('bookTutor')}</button>
      </div>
      <div className={styles.split}>
        <BookReaderPane book={book} pdf={pdf} jump={jump} panel={panel} setPanel={setPanel}
          onSelection={request => {
            setSelectionRequest(request)
            setTutor(true)
          }} />
        <BookTutorPane book={book} pdf={pdf} jump={jump} selectionRequest={selectionRequest} />
      </div>
    </> : <div className={styles.status} role="status">
      {failed ? <>{t('bookLoadError')}<Button size="m" onClick={() => retry(n => n + 1)}>{t('retry')}</Button></> :
        <><span className={styles.spinner} />{t('bookLoading')}</>}
    </div>}
  </section>
}
