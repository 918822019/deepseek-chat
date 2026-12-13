import { useEffect, useRef, useState } from 'react'
import { openBooksStage } from '../../app/stage.js'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { useBookLibraryStore, type BookRecord } from '../../services/books/index.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconBookOutline16, IconEditOutline16, IconMenuOutline20, IconSearchOutline16, IconTrashOutline16, IconUploadOutline14 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { BookIcon } from './BookIcon.js'
import styles from './BookStudy.module.css'

type Edit = { book: BookRecord; deleting: boolean }

function EditBook({ book, deleting, onClose }: Edit & { onClose: () => void }) {
  const t = useTranslate()
  const [title, setTitle] = useState(book.title)
  const [pending, setPending] = useState(false)
  const save = async () => {
    if (pending || (!deleting && !title.trim())) {return}
    setPending(true)
    try {
      const library = useBookLibraryStore.getState()
      if (deleting) {await library.deleteBook(book.id)}
      else {await library.renameBook(book.id, title)}
      showToast({ key: deleting ? 'bookDeleted' : 'bookRenamed' })
      onClose()
    } catch {
      setPending(false)
      showToast({ key: 'bookWriteError', type: 'error' })
    }
  }
  return <Modal title={t(deleting ? 'bookDelete' : 'bookRename')} onClose={() => !pending && onClose()}
    footer={<>
      <Button variant="outlined" disabled={pending} onClick={onClose}>{t('cancel')}</Button>
      <Button variant={deleting ? 'danger' : 'primary'} disabled={pending || (!deleting && !title.trim())} onClick={save}>{t(deleting ? 'delete' : 'bookSave')}</Button>
    </>}>
    {deleting ? <><strong>{book.title}</strong><div>{t('bookConfirm')}</div></> :
      <input autoFocus className={styles.field} aria-label={t('bookRename')} value={title}
        onChange={event => setTitle(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {void save()}
        }} />}
  </Modal>
}

function BookCard({ book, edit }: { book: BookRecord; edit: (action: Edit) => void }) {
  const t = useTranslate()
  const locale = useSettings(s => s.locale)
  const progress = Math.round(book.currentPage / book.pageCount * 100)
  return <article className={styles.card}>
    <button type="button" className={styles.resume} onClick={() => openBooksStage(book.id)} aria-label={t('bookContinue', { title: book.title })}>
      <span className={styles.cover} data-color={book.id.charCodeAt(0) % 4} aria-hidden="true"><IconBookOutline16 /></span>
      <span className={styles.metadata}>
        <strong title={book.title}>{book.title}</strong>
        {book.author && <span className={styles.ellipsis}>{book.author}</span>}
        <span>{t('bookPages', { count: book.pageCount })}</span>
      </span>
    </button>
    <div className={styles.stats}>
      <span>p.{book.currentPage} / {book.pageCount}</span>
      <span aria-label={t('bookNotes')} title={t('bookNotes')}><TaskIcon name="file" size={14} />{book.notes.length}</span>
      <span aria-label={t('bookBookmarks')} title={t('bookBookmarks')}><BookIcon name="bookmark" size={14} />{book.bookmarks.length}</span>
      <b>{progress}%</b>
    </div>
    <div className={styles.track}><div style={{ width: progress + '%' }} /></div>
    <footer className={styles.cardFoot}>
      <span>{t('bookLast', { time: new Date(book.lastOpenedAt).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) })}</span>
      <IconButton icon={<IconEditOutline16 />} tooltip={t('bookRename')} onClick={() => edit({ book, deleting: false })} />
      <IconButton icon={<IconTrashOutline16 />} tooltip={t('bookDelete')} onClick={() => edit({ book, deleting: true })} />
    </footer>
  </article>
}

export function BookShelf({ onBack }: { onBack: () => void }) {
  const t = useTranslate()
  const mobile = useIsMobile()
  const { books, ready, loading, initBookLibrary, importPdfBook } = useBookLibraryStore()
  const [query, setQuery] = useState('')
  const [edit, setEdit] = useState<Edit | null>(null)
  const [drag, setDrag] = useState(false)
  const [batch, setBatch] = useState<{ current: number; total: number } | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const importing = useRef<AbortController>()
  useEffect(() => () => importing.current?.abort(), [])
  const importFiles = async (files: File[]) => {
    if (!files.length || importing.current) {return}
    const controller = new AbortController()
    importing.current = controller
    let failed = 0
    for (const [index, file] of files.entries()) {
      setBatch({ current: index + 1, total: files.length })
      try {
        await importPdfBook(file, controller.signal)
      } catch {
        failed++
      }
      if (controller.signal.aborted) {return}
    }
    importing.current = undefined
    setBatch(null)
    if (failed < files.length) {setQuery('')}
    showToast({ key: failed ? 'bookImportFailed' : 'bookImported', params: { count: files.length - failed, failed }, type: failed ? 'error' : undefined })
  }
  const needle = query.trim().toLowerCase()
  const matches = books.filter(book => [book.title, book.author].some(field => field.toLowerCase().includes(needle)))
  const empty = ready && !books.length
  return <section className={styles.shelf} aria-label={t('bookStudy')} data-drag={drag}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) {return}
      event.preventDefault()
      event.dataTransfer.dropEffect = batch ? 'none' : 'copy'
      setDrag(!batch)
    }}
    onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {setDrag(false)}
    }}
    onDrop={event => {
      event.preventDefault()
      setDrag(false)
      void importFiles(Array.from(event.dataTransfer.files))
    }}>
    <header className={styles.shelfBar}>
      {mobile && <IconButton size="m" icon={<IconMenuOutline20 />} tooltip={t('expandSiderbarButton')} onClick={openMobileSider} />}
      <IconButton size="m" icon={<TaskIcon name="back" />} tooltip={t('bookBackChat')} onClick={onBack} />
      <h1>{t('bookStudy')}</h1>
      <label className={styles.search}>
        <IconSearchOutline16 />
        <input type="search" aria-label={t('bookFilter')} placeholder={t('bookFilter')} value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      <input hidden type="file" multiple accept=".pdf,application/pdf" ref={picker}
        onChange={event => {
          void importFiles(Array.from(event.target.files ?? []))
          event.target.value = ''
        }} />
      <Button size="m" disabled={!!batch} onClick={() => picker.current?.click()}><IconUploadOutline14 />{t('bookImport')}</Button>
    </header>
    <div className={styles.shelfBody}>
      <div className={styles.collection} data-empty={empty}>
        <button type="button" className={styles.drop} onClick={() => picker.current?.click()} disabled={!!batch}>
          {empty && <span className={styles.booksArt} aria-hidden="true"><i /><i /><i /><i /></span>}
          {!empty && !batch && <IconUploadOutline14 />}
          {batch && <span className={styles.spinner} />}
          <strong role="status">{batch ? t('bookImporting', batch) : t(drag ? 'bookRelease' : empty ? 'bookStart' : 'bookDrop')}</strong>
          <span>{t(empty ? 'bookDropDetail' : 'bookLimit')}</span>
        </button>
        {empty ? <div className={styles.features}>
          <div><IconBookOutline16 /><strong>{t('bookReadTitle')}</strong><span>{t('bookReadHint')}</span></div>
          <div><BookIcon name="spark" /><strong>{t('bookLearnTitle')}</strong><span>{t('bookLearnHint')}</span></div>
          <div><TaskIcon name="file" /><strong>{t('bookKeepTitle')}</strong><span>{t('bookKeepHint')}</span></div>
        </div> : !ready ? <div className={styles.status}>{loading ? <span className={styles.spinner} /> :
          <>{t('bookLibraryError')}<Button size="m" onClick={() => void initBookLibrary().catch(() => { })}>{t('retry')}</Button></>}</div> :
          <>
            <h2>{t('bookCollection')} <span>{matches.length}</span></h2>
            {!matches.length && <div className={styles.status}>{t('bookNoMatch')}</div>}
            <div className={styles.grid}>{matches.map(book => <BookCard book={book} key={book.id} edit={setEdit} />)}</div>
          </>}
      </div>
    </div>
    {edit && <EditBook {...edit} onClose={() => setEdit(null)} />}
  </section>
}
