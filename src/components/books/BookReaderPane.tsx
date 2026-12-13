import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { getChapterRange, renderPdfPage, renderPdfTextLayer, searchPdfBook, useBookLibraryStore, type BookSearchHit } from '../../services/books/index.js'
import { copyText } from '../../utils/clipboard.js'
import { createId } from '../../utils/id.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16, IconSearchOutline16, IconTrashOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { useDialogFocus } from '../base/useDialogFocus.js'
import type { ReaderPanel, SelectionRequest, StudyPaneProps } from './BookStudyStageView.js'
import { BookIcon } from './BookIcon.js'
import styles from './BookStudy.module.css'

type Props = StudyPaneProps & { panel: ReaderPanel; setPanel: (panel: ReaderPanel) => void }

function SearchResults({ pdf, book, jump }: StudyPaneProps) {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<BookSearchHit[]>()
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  const needle = query.trim().replace(/\s+/g, ' ')
  useLayoutEffect(() => {
    setHits(undefined)
    setFailed(false)
    if (!needle) {return}
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void searchPdfBook(pdf, needle, controller.signal).then(
        result => { if (!controller.signal.aborted) {setHits(result)} },
        () => { if (!controller.signal.aborted) {setFailed(true)} }
      )
    }, 300)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [pdf, needle, book.currentPage, attempt])
  return <>
    <label className={styles.search}>
      <IconSearchOutline16 />
      <input autoFocus type="search" value={query} onChange={e => setQuery(e.target.value)}
        aria-label={t('bookSearch')} placeholder={t('bookSearch')} />
    </label>
    <div className={styles.results}>
      <div role="status" className={styles.hint}>
        {!needle ? t('bookSearchHint') : failed ? <Button variant="outlined" size="s" onClick={() => retry(n => n + 1)}>{t('retry')}</Button> :
          !hits ? t('bookSearching') : hits.length ? t('bookHits', { count: hits.length }) : t('bookNoHits')}
      </div>
      {hits?.map(hit => {
        const index = hit.snippet.toLowerCase().indexOf(needle.toLowerCase())
        return <button type="button" key={hit.page} className={styles.hit} onClick={() => jump(hit.page)}>
          <b>p.{hit.page} · ×{hit.matchCount}</b>
          {index < 0 ? hit.snippet : <>{hit.snippet.slice(0, index)}<mark>{hit.snippet.slice(index, index + needle.length)}</mark>{hit.snippet.slice(index + needle.length)}</>}
        </button>
      })}
    </div>
  </>
}

function ReaderDrawer({ panel, setPanel, book, jump, pdf }: Props) {
  const t = useTranslate()
  const drawer = useRef<HTMLDivElement>(null)
  const close = () => setPanel(null)
  useDialogFocus(drawer, true, close)
  const chapter = getChapterRange(book.outline, book.pageCount, book.currentPage)
  const active = book.outline.reduce<(typeof book.outline)[number] | undefined>((best, item) => {
    if (item.page > book.currentPage || item.title !== chapter.title) {return best}
    return !best || item.page >= best.page ? item : best
  }, undefined)
  const items = panel === 'outline' ? book.outline : book.bookmarks
  useLayoutEffect(() => {
    drawer.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [panel, book.currentPage])
  return <div className={styles.mask} onClick={e => { if (e.target === e.currentTarget) {close()} }}>
    <div ref={drawer} className={styles.drawer} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t(panel === 'search' ? 'bookSearch' : 'bookContents')}>
      <div className={styles.drawerHead}>
        {panel === 'search' ? <strong>{t('bookSearch')}</strong> :
          <div className={styles.tabs}>
            <button type="button" aria-pressed={panel === 'outline'} onClick={() => setPanel('outline')}>{t('bookOutline')}</button>
            <button type="button" aria-pressed={panel === 'bookmarks'} onClick={() => setPanel('bookmarks')}>{t('bookBookmarks')}</button>
          </div>}
        <IconButton size="m" icon={<IconCloseOutline16 />} tooltip={t('close')} onClick={close} />
      </div>
      {panel === 'search' ? <SearchResults book={book} pdf={pdf} jump={jump} /> :
        <div className={styles.results}>
          {!items.length && <div className={styles.hint}>{t('bookNoMarks')}</div>}
          {items.map(item => <div className={styles.anchorRow} key={item.id}>
            <button type="button" className={styles.anchor}
              style={{ paddingLeft: 10 + ('level' in item ? item.level * 12 : 0) }}
              aria-current={(panel === 'outline' ? item.id === active?.id : item.page === book.currentPage) ? 'location' : undefined}
              onClick={() => jump(item.page)}>
              <span>{item.title}</span><small>{item.page}</small>
            </button>
            {panel === 'bookmarks' && <IconButton icon={<IconTrashOutline16 />} tooltip={t('bookUnmark')}
              onClick={() => void useBookLibraryStore.getState().removeBookmark(book.id, item.id).catch(() => showToast({ key: 'bookWriteError', type: 'error' }))} />}
          </div>)}
        </div>}
    </div>
  </div>
}

export function BookReaderPane(props: Props & { onSelection: (request: SelectionRequest) => void }) {
  const { book: { currentPage, pageCount }, pdf, panel, jump } = props
  const t = useTranslate()
  const surface = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const textLayer = useRef<HTMLDivElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState('')
  const [width, setWidth] = useState(0)
  const [zoom, setZoom] = useState<number | null>(null)
  const [scale, setScale] = useState(1)
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [attempt, retry] = useState(0)


  useEffect(() => {
    const node = surface.current
    if (!node) {
      return
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) {
        setWidth(Math.floor(entry.contentRect.width))
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    surface.current?.scrollTo(0, 0)
  }, [currentPage])
  useLayoutEffect(() => {
    const target = canvas.current
    const layer = textLayer.current
    if (!width || !target || !layer) {
      return
    }
    const canvasEl: HTMLCanvasElement = target
    const textLayerEl = layer
    const controller = new AbortController()
    const { signal } = controller
    setStatus('loading')
    async function render() {
      const page = await pdf.getPage(currentPage)
      signal.throwIfAborted()
      const factor = zoom ?? width / page.getViewport({ scale: 1 }).width
      setScale(factor)
      // A missing or damaged text stream should never hide a readable canvas.
      void renderPdfTextLayer(pdf, currentPage, textLayerEl, factor, signal).catch(() => {
        if (!signal.aborted) {textLayerEl.replaceChildren()}
      })
      await renderPdfPage(pdf, currentPage, canvasEl, factor, signal)
      if (!signal.aborted) {setStatus('ready')}
    }
    void render().catch(() => { if (!signal.aborted) {setStatus('failed')} })
    return () => controller.abort()
  }, [pdf, currentPage, width, zoom, attempt])

  useLayoutEffect(() => {
    setSelection('')
    const layer = textLayer.current
    const host = surface.current
    if (!layer || !host || panel || status !== 'ready') {return}
    let timer = 0
    const dismiss = () => {
      clearTimeout(timer)
      setSelection('')
    }
    const update = () => {
      const range = window.getSelection()
      if (!range?.rangeCount || range.isCollapsed || !layer.contains(range.anchorNode) || !layer.contains(range.focusNode)) {
        dismiss()
        return
      }
      const text = range.toString().trim().slice(0, 2000)
      setSelection(text.length >= 2 ? text : '')
    }
    const schedule = () => {
      clearTimeout(timer)
      timer = window.setTimeout(update, 90)
    }
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !popover.current?.contains(event.target)) {
        dismiss()
        const range = window.getSelection()
        if (!layer.contains(event.target) && layer.contains(range?.anchorNode ?? null)) {range?.removeAllRanges()}
      }
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && layer.contains(window.getSelection()?.anchorNode ?? null)) {
        dismiss()
        window.getSelection()?.removeAllRanges()
      }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('selectionchange', schedule)
    document.addEventListener('keydown', escape)
    host.addEventListener('mouseup', schedule)
    host.addEventListener('keyup', schedule)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('selectionchange', schedule)
      document.removeEventListener('keydown', escape)
      host.removeEventListener('mouseup', schedule)
      host.removeEventListener('keyup', schedule)
    }
  }, [currentPage, zoom, width, status, panel])

  useLayoutEffect(() => {
    const menu = popover.current
    const host = surface.current
    const reader = menu?.parentElement
    if (!menu || !host || !reader || !selection) {return}
    const viewport = window.visualViewport
    const place = () => {
      const range = window.getSelection()
      if (!range?.rangeCount || !textLayer.current?.contains(range.anchorNode)) {return}
      const box = range.getRangeAt(0).getBoundingClientRect()
      const bounds = reader.getBoundingClientRect()
      const left = Math.max(bounds.left, viewport?.offsetLeft ?? 0) + 6
      const top = Math.max(host.getBoundingClientRect().top, viewport?.offsetTop ?? 0) + 6
      const right = Math.min(bounds.right, viewport ? viewport.offsetLeft + viewport.width : window.innerWidth) - 6
      const bottom = Math.min(bounds.bottom, viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - 6
      menu.hidden = box.bottom < top || box.top > bottom || box.right < left || box.left > right
      if (menu.hidden) {return}
      menu.style.maxWidth = (right - left) + 'px'
      menu.style.maxHeight = (bottom - top) + 'px'
      const x = box.left + (box.width - menu.offsetWidth) / 2
      const above = box.top - menu.offsetHeight - 10
      const y = above >= top ? above : box.bottom + 10
      menu.style.left = Math.max(left, Math.min(x, right - menu.offsetWidth)) - bounds.left + 'px'
      menu.style.top = Math.max(top, Math.min(y, bottom - menu.offsetHeight)) - bounds.top + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(menu)
    observer.observe(host)
    host.addEventListener('scroll', place)
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    return () => {
      observer.disconnect()
      host.removeEventListener('scroll', place)
      viewport?.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
    }
  }, [selection])

  const act = async (action: SelectionRequest['action'] | 'note' | 'copy') => {
    setSelection('')
    window.getSelection()?.removeAllRanges()
    if (action === 'copy') {
      showToast(await copyText(selection) ? { key: 'copied' } : { key: 'copyFailed', type: 'error' })
    } else if (action === 'note') {
      const chapterTitle = getChapterRange(props.book.outline, pageCount, currentPage).title
      try {
        await useBookLibraryStore.getState().addBookNote(props.book.id, {
          page: currentPage, chapterTitle, mode: 'ask', title: t('bookExcerptTitle', { page: currentPage }),
          quote: selection, content: selection
        })
        showToast({ key: 'bookNoteSaved' })
      } catch {
        showToast({ key: 'bookWriteError', type: 'error' })
      }
    } else {
      props.onSelection({ id: createId(), text: selection, page: currentPage, action })
    }
  }

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        !surface.current?.getClientRects().length || document.querySelector('[role="dialog"], [role="menu"], dialog[open]') ||
        (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable],[role="textbox"]'))) {return}
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') {return}
      event.preventDefault()
      jump(Math.max(1, Math.min(pageCount, currentPage + (event.key === 'ArrowRight' ? 1 : -1))))
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [jump, currentPage, pageCount])

  const adjust = (step: number) => setZoom(Math.max(.1, Math.min(4, Math.round((scale + step) * 10) / 10)))
  return <section className={styles.reader} aria-label={t('bookRead')}>
    <div className={styles.toolbar}>
      <IconButton icon={<BookIcon name="prev" />} tooltip={t('bookPrev')} disabled={currentPage <= 1} onClick={() => jump(currentPage - 1)} />
      <input key={currentPage} aria-label={t('bookPage')} inputMode="numeric" defaultValue={currentPage}
        style={{ width: Math.max(3, String(pageCount).length + 1) + 'ch' }}
        onFocus={e => e.currentTarget.select()}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) {return}
          if (e.key === 'Escape') {e.currentTarget.value = String(currentPage)}
          if (e.key === 'Enter' || e.key === 'Escape') {e.currentTarget.blur()}
        }}
        onBlur={e => {
          const page = Number(e.target.value)
          e.target.value = String(currentPage)
          if (Number.isInteger(page) && page > 0) {jump(Math.min(page, pageCount))}
        }} />
      <span>/ {pageCount}</span>
      <IconButton icon={<BookIcon name="next" />} tooltip={t('bookNext')} disabled={currentPage >= pageCount} onClick={() => jump(currentPage + 1)} />
      <i />
      <IconButton icon={<BookIcon name="minus" />} tooltip={t('bookZoomOut')} disabled={scale <= .1} onClick={() => adjust(-.1)} />
      <button type="button" title={t('bookActual')} onClick={() => setZoom(1)}>{Math.round(scale * 100)}%</button>
      <IconButton icon={<BookIcon name="plus" />} tooltip={t('bookZoomIn')} disabled={scale >= 4} onClick={() => adjust(.1)} />
      <IconButton icon={<BookIcon name="fit" />} tooltip={t('bookFit')} aria-pressed={zoom === null} onClick={() => setZoom(null)} />
    </div>
    <div ref={surface} className={styles.surface} aria-busy={status === 'loading'}>
      <div className={styles.page} hidden={status !== 'ready'}>
        <canvas ref={canvas} aria-label={t('bookPageNumber', { page: currentPage })} />
        <div ref={textLayer} className={styles.textLayer} />
      </div>
      {status !== 'ready' && <div className={styles.status} role="status">
        {status === 'loading' ? <><span className={styles.spinner} />{t('bookLoading')}</> :
          <>{t('bookRenderError')}<Button size="m" onClick={() => retry(n => n + 1)}>{t('retry')}</Button></>}
      </div>}
    </div>
    {selection && <div ref={popover} className={styles.popover} onMouseDown={e => e.preventDefault()}>
      <button type="button" onClick={() => void act('explain')}><BookIcon name="spark" size={15} />{t('bookExplainSelection')}</button>
      <button type="button" onClick={() => void act('translate')}>{t('bookTranslate')}</button>
      <button type="button" onClick={() => void act('ask')}>{t('bookFollowUp')}</button>
      <button type="button" onClick={() => void act('note')}>{t('bookExcerpt')}</button>
      <button type="button" onClick={() => void act('copy')}>{t('copy')}</button>
    </div>}
    {panel && <ReaderDrawer {...props} />}
  </section>
}
