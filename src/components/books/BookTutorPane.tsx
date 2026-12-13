import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { canParseNvidiaPdf } from '../../services/api/nvidiaEndpoint.js'
import {
  exportBookNotesMarkdown, extractPdfPagesText, getChapterRange, getScopeRange, saveBookNoteToNotebook,
  streamBookStudyReply, useBookLibraryStore, type BookChatTurn, type BookContextScope,
  type BookNote, type BookRecord, type BookStudyMode, type BookTextResult
} from '../../services/books/index.js'
import { useSettings } from '../../services/settings.js'
import { openPublishDialog } from '../../services/remotePublish.js'
import { copyText } from '../../utils/clipboard.js'
import { createId } from '../../utils/id.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconBookOutline16, IconCloseOutline16, IconCopyOutline16, IconSendOutline16, IconStopFill16, IconTrashOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import { ScrollToBottomContext } from '../messages/scrollContext.js'
import { refreshNoteCount } from '../notebook/notebookState.js'
import { ensureModelConnection, openSettings } from '../settings/settingsDialogState.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { BookIcon } from './BookIcon.js'
import { BookFlashcardsPane } from './BookFlashcardsPane.js'
import { BookPlanPane } from './BookPlanPane.js'
import type { SelectionRequest, StudyPaneProps } from './BookStudyStageView.js'
import styles from './BookStudy.module.css'

const modes = {
  explain: { label: 'bookExplain', icon: <IconBookOutline16 /> },
  summary: { label: 'bookSummary', icon: <BookIcon name="outline" size={15} /> },
  concepts: { label: 'bookConcepts', icon: <BookIcon name="concepts" size={15} /> },
  quiz: { label: 'bookQuiz', icon: <TaskIcon name="tasks" size={15} /> },
  feynman: { label: 'bookFeynman', icon: <BookIcon name="teach" size={15} /> },
  translate: { label: 'bookTranslate', icon: <BookIcon name="translate" size={15} /> },
} as const
const tabs = {
  tutor: { label: 'bookTutorTab', icon: 'spark' },
  flashcards: { label: 'bookFlashcards', icon: 'cards' },
  plan: { label: 'bookPlan', icon: 'plan' },
  notes: { label: 'bookNotesTab', icon: 'outline' }
} as const
type Tab = keyof typeof tabs
const scopes = { page: 'bookCurrent', chapter: 'bookChapter', window: 'bookWindow' } as const
type Turn = BookChatTurn & { title?: string; chapterTitle?: string; notice?: string; quote?: string }
type NoteDraft = Omit<BookNote, 'id' | 'createdAt' | 'bookId'>
const pages = (first: number, last = first) => first === last ? 'p.' + first : 'p.' + first + '–' + last

function NoteActions({ book, note }: { book: BookRecord; note: BookNote | NoteDraft }) {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const save = async (action: 'save' | 'export' | 'delete') => {
    setBusy(true)
    try {
      const library = useBookLibraryStore.getState()
      if (action === 'export') {
        await saveBookNoteToNotebook(book, note)
        void refreshNoteCount()
        showToast({ key: 'bookExported' })
      } else if (action === 'delete' && 'id' in note) {
        await library.removeBookNote(book.id, note.id)
        showToast({ key: 'bookNoteDeleted' })
      } else {
        await library.addBookNote(book.id, note)
        showToast({ key: 'bookNoteSaved' })
      }
    } catch {
      showToast({ key: 'bookWriteError', type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const publishNote = () => {
    const location = [note.chapterTitle, pages(note.page, note.endPage)].filter(Boolean).join(' · ')
    const lines = [`# ${note.title}`, '', `- **${book.title}** · ${location}`, '']
    const quoteText = note.quote?.trim()
    if (quoteText) {
      lines.push(quoteText.replace(/\r\n?/g, '\n').replace(/^/gm, '> '), '')
    }
    lines.push(note.content.trim(), '')
    openPublishDialog({
      kind: 'book',
      title: `${book.title} · ${note.title}`,
      summary: location,
      content: lines.join('\n'),
      sourceRef: 'id' in note ? 'book-note:' + note.id : undefined,
    })
  }
  return <div className={styles.actions}>
    {!('id' in note) && <>
      <IconButton tooltip={t('copy')} icon={<IconCopyOutline16 />} onClick={async () => {
        showToast(await copyText(note.content) ? { key: 'copied' } : { key: 'copyFailed', type: 'error' })
      }} />
      <IconButton
        disabled={busy}
        tooltip={t('bookSaveNote')}
        icon={<><TaskIcon name="file" size={15} />{t('bookNotes')}</>}
        onClick={() => void save('save')}
      />
    </>}
    <IconButton
      disabled={busy}
      tooltip={t('bookExport')}
      icon={<><IconBookOutline16 />{t('bookExport')}</>}
      onClick={() => void save('export')}
    />
    <IconButton
      disabled={busy}
      tooltip={t('publishAction')}
      icon={<><TaskIcon name="globe" size={15} />{t('publishShort')}</>}
      onClick={publishNote}
    />
    {'id' in note && <IconButton disabled={busy} tooltip={t('bookDeleteNote')} icon={<IconTrashOutline16 />} onClick={() => void save('delete')} />}
  </div>
}

function BookNotes({ book, jump }: Pick<StudyPaneProps, 'book' | 'jump'>) {
  const t = useTranslate()
  const locale = useSettings(s => s.locale) === 'zh-CN' ? 'zh' : 'en'
  const download = () => {
    try {
      const markdown = exportBookNotesMarkdown(book, locale)
      const title = book.title.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'book'
      const anchor = document.createElement('a')
      const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
      anchor.href = url
      anchor.download = title + '-study-notes.md'
      document.body.append(anchor)
      try {
        anchor.click()
        showToast({ key: 'bookMarkdownReady' })
      } finally {
        anchor.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch {
      showToast({ key: 'bookMarkdownFailed', type: 'error' })
    }
  }
  const publishBook = () => {
    const markdown = exportBookNotesMarkdown(book, locale)
    openPublishDialog({
      kind: 'book',
      title: book.title,
      content: markdown,
      sourceRef: 'book:' + book.id,
    })
  }
  return <div className={styles.feed}>
    <div className={styles.sectionHead}>
      <strong>{t('bookNotes')}</strong>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <Button size="s" variant="outlined" onClick={publishBook}><TaskIcon name="globe" size={14} />{t('publishAction')}</Button>
        <Button size="s" variant="outlined" onClick={download}><BookIcon name="download" size={15} />{t('bookMarkdown')}</Button>
      </div>
    </div>
    {!book.notes.length && <div className={styles.empty}><TaskIcon name="file" size={30} />{t('bookNoNotes')}</div>}
    {book.notes.map(note => <article className={styles.note} key={note.id}>
      <strong>{note.title}</strong>
      <div className={styles.noteHead}>
        <button type="button" onClick={() => jump(note.page)}>{pages(note.page, note.endPage)}</button>
        <NoteActions book={book} note={note} />
      </div>
      {note.quote && <blockquote className={styles.quote}>{note.quote}</blockquote>}
      {note.quote !== note.content && <Markdown content={note.content} cacheKey={note.id} loading={false} disableLink={false} />}
    </article>)}
  </div>
}

function Reply({ book, turn }: { book: BookRecord; turn: Turn }) {
  const t = useTranslate()
  return <article className={styles.answer}>
    <div className={styles.source}><BookIcon name="spark" size={15} />{turn.scopeLabel}</div>
    {turn.reasoning && <details>
      <summary>{t('bookThinking')}</summary>
      <Markdown content={turn.reasoning} loading={!!turn.streaming} cacheKey={turn.id + '-reasoning'} disableLink />
    </details>}
    {turn.content && <Markdown content={turn.content} loading={!!turn.streaming} cacheKey={turn.id} disableLink={false} />}
    {turn.streaming && !turn.content && <span className={styles.hint} role="status"><span className={styles.spinner} />{t('bookWorking')}</span>}
    {turn.notice && <div className={styles.hint}>{turn.notice}</div>}
    {turn.error && <div role="status" className={styles.error}>{turn.error}</div>}
    {!turn.streaming && turn.content && <NoteActions book={book} note={{
      mode: turn.mode, title: turn.title || turn.scopeLabel, content: turn.content, page: turn.pageRange[0],
      endPage: turn.pageRange[1], chapterTitle: turn.chapterTitle, quote: turn.quote
    }} />}
  </article>
}

export function BookTutorPane({ book, pdf, jump, selectionRequest }: StudyPaneProps & { selectionRequest?: SelectionRequest }) {
  const t = useTranslate()
  const [tab, setTab] = useState<Tab>('tutor')
  const [quote, setQuote] = useState<SelectionRequest>()
  const handled = useRef<string>()
  const composer = useRef<HTMLTextAreaElement>(null)
  const [now, setNow] = useState(Date.now)
  const due = book.flashcards?.filter(card => card.nextReviewAt <= now) ?? []
  const tasks = book.studyPlan?.items
  const completed = tasks?.filter(item => item.completed).length ?? 0
  const badges = {
    tutor: undefined, flashcards: due.length || undefined,
    plan: tasks ? completed + '/' + tasks.length : undefined, notes: book.notes.length
  }
  useEffect(() => {
    let timer: number | undefined
    const refresh = () => {
      window.clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const next = book.flashcards?.reduce((earliest, card) =>
        card.nextReviewAt > time ? Math.min(earliest, card.nextReviewAt) : earliest, Infinity)
      if (next && Number.isFinite(next)) {
        timer = window.setTimeout(refresh, Math.min(next - time, 86400000))
      }
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [book.flashcards])
  const [scope, setScope] = useState<BookContextScope>('page')
  const [turns, setTurns] = useState<Turn[]>(() => book.chatHistory ?? [])
  const persist = useCallback((history: Turn[]) => {
    void useBookLibraryStore.getState().saveChatHistory(book.id, history)
      .catch(() => showToast({ key: 'bookWriteError', type: 'error' }))
  }, [book.id])
  const [question, setQuestion] = useState('')
  const [ocr, setOcr] = useState(false)
  const [preview, setPreview] = useState<BookTextResult>()
  const [pending, setPending] = useState(false)
  const active = useRef<AbortController>()
  const feed = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const { currentPage, pageCount, outline } = book
  const { startPage, endPage } = getScopeRange(scope, outline, pageCount, currentPage)
  const chapterTitle = getChapterRange(outline, pageCount, currentPage).title
  const range = pages(startPage, endPage)
  const nvidiaKey = useSettings(s => s.provider === 'nvidia' && canParseNvidiaPdf(s.apiKey, s.providerBaseUrl) ? s.apiKey ?? undefined : undefined)
  const needsOcr = !!preview?.emptyPages.length
  const scroll = useCallback(() => {
    const node = feed.current
    if (follow.current && node) {node.scrollTop = node.scrollHeight}
  }, [])
  useLayoutEffect(scroll, [scroll, turns, tab])

  useLayoutEffect(() => {
    const controller = new AbortController()
    setPreview(undefined)
    setOcr(false)
    void extractPdfPagesText(pdf, startPage, endPage, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) {setPreview(result)}
    }, () => { /* A study request retries extraction and reports errors inline. */ })
    return () => controller.abort()
  }, [pdf, startPage, endPage, currentPage])

  useLayoutEffect(() => () => active.current?.abort(), [currentPage, pdf])

  const send = useCallback(async (mode: BookStudyMode, passage = quote) => {
    const prompt = mode === 'ask' ? question.trim() : t(modes[mode].label)
    if (!prompt || active.current || !ensureModelConnection()) {return}
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    const first = passage?.page ?? startPage
    const last = passage?.page ?? endPage
    const chapter = passage ? getChapterRange(outline, pageCount, first).title : chapterTitle
    const user: Turn = {
      id: createId(),
      role: 'user',
      mode,
      scopeLabel: pages(first, last),
      pageRange: [first, last],
      createdAt: Date.now(),
      content: prompt,
      title: prompt.slice(0, 80),
      chapterTitle: chapter,
      quote: passage?.text,
    }
    const answer: Turn = { ...user, id: createId(), role: 'assistant', content: '', streaming: true }
    const update = (change: Partial<Turn>) => {
      Object.assign(answer, change)
      const snapshot = { ...answer }
      setTurns(items => items.map(item => item.id === snapshot.id ? snapshot : item))
    }
    follow.current = true
    setPending(true)
    setQuote(undefined)
    setTurns([...turns, user, { ...answer }])
    if (mode === 'ask') {setQuestion('')}
    try {
      const key = !passage && needsOcr && ocr ? nvidiaKey : undefined
      const source = (!key && first === startPage && last === endPage && preview) ||
        await extractPdfPagesText(pdf, first, last, { signal, nvidiaOcrKey: key })
      signal.throwIfAborted()
      if (!source.text.trim() && !passage) {throw new Error(t('bookNoText'))}
      const label = pages(...source.pageRange) + (source.usedOcr ? ' · OCR' : '')
      update({ pageRange: source.pageRange, scopeLabel: label, notice: source.truncated || source.emptyPages.length ? t('bookPartial') : undefined })
      const result = await streamBookStudyReply({
        bookTitle: book.title, author: book.author, chapterTitle: chapter, mode, pageRange: source.pageRange,
        selection: passage?.text,
        question: mode === 'ask' ? prompt : undefined, excerpt: source.text, history: turns, signal,
        onDelta: ({ content, reasoning }) => {
          if (!signal.aborted) {update({ content: answer.content + (content ?? ''), reasoning: (answer.reasoning ?? '') + (reasoning ?? '') })}
        },
        onReset: () => update({ content: '', reasoning: '' })
      })
      signal.throwIfAborted()
      update({ streaming: false, content: result.content, reasoning: result.reasoning, notice: result.truncated ? t('bookTruncated') : answer.notice })
    } catch (error) {
      update({ streaming: false, error: signal.aborted ? t('bookStopped') : error instanceof Error ? error.message : t('replyInterrupted') })
    } finally {
      persist([...turns, user, answer])
      active.current = undefined
      setPending(false)
    }
  }, [quote, question, t, startPage, endPage, outline, pageCount, chapterTitle, turns, needsOcr,
    ocr, nvidiaKey, preview, pdf, book.title, book.author, persist])

  useLayoutEffect(() => {
    if (!selectionRequest || handled.current === selectionRequest.id) {return}
    setTab('tutor')
    if (selectionRequest.action !== 'ask' && pending) {return}
    handled.current = selectionRequest.id
    setQuote(selectionRequest)
    if (selectionRequest.action === 'ask') {
      requestAnimationFrame(() => composer.current?.focus())
    } else {
      void send(selectionRequest.action, selectionRequest)
    }
  }, [selectionRequest, pending, send])

  return <aside className={styles.tutor} aria-label={t('bookTutor')}>
    <div className={styles.tabs}>
      {(Object.keys(tabs) as Tab[]).map(key => (
        <button type="button" key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>
          <BookIcon name={tabs[key].icon} size={15} />{t(tabs[key].label)}
          {badges[key] !== undefined && <span className={styles.badge}>{badges[key]}</span>}
        </button>
      ))}
    </div>
    {tab === 'notes' && <BookNotes book={book} jump={jump} />}
    <BookPlanPane book={book} jump={jump} completed={completed} visible={tab === 'plan'} />
    {(tab === 'tutor' || tab === 'flashcards') &&
      <div className={styles.context}>
        <div className={styles.segment} role="group" aria-label={t('bookScope')}>
          {(Object.keys(scopes) as BookContextScope[]).map(key =>
            <button type="button" key={key} aria-pressed={scope === key} disabled={pending} onClick={() => setScope(key)}>{t(scopes[key])}</button>)}
        </div>
        <div className={styles.range}><b>{range}</b><span className={styles.ellipsis} title={chapterTitle}>· {chapterTitle}</span></div>
        {needsOcr && <div className={styles.ocr}>
          {nvidiaKey ? <label><input type="checkbox" disabled={pending} checked={ocr} onChange={e => setOcr(e.target.checked)} />{t('bookUseOcr')}</label> :
            <button type="button" onClick={() => openSettings('connection')}>{t('bookSetupOcr')}</button>}
        </div>}
        {tab === 'tutor' && <div className={styles.chips}>
          {(Object.keys(modes) as (keyof typeof modes)[]).map(mode =>
            <button type="button" key={mode} disabled={pending} onClick={() => void send(mode)}>{modes[mode].icon}{t(modes[mode].label)}</button>)}
        </div>}
      </div>}
    <BookFlashcardsPane book={book} pdf={pdf} jump={jump} due={due} visible={tab === 'flashcards'}
      startPage={startPage} endPage={endPage} chapterTitle={chapterTitle} nvidiaOcrKey={ocr ? nvidiaKey : undefined} />
    {tab === 'tutor' && <>
      <div ref={feed} className={styles.feed} role="log" aria-label={t('bookTutor')} onScroll={e => {
        const node = e.currentTarget
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 60
      }}>
        {!turns.length && <div className={styles.status}><BookIcon name="spark" size={30} /><strong>{t('bookAskTitle')}</strong>{t('bookAskHint')}</div>}
        <ScrollToBottomContext.Provider value={scroll}>
          {turns.map(turn => turn.role === 'user' ? <div className={styles.question} key={turn.id}>
            {turn.quote && <blockquote className={styles.quote}>{turn.quote}</blockquote>}{turn.content}
          </div> :
            <Reply book={book} turn={turn} key={turn.id} />)}
        </ScrollToBottomContext.Provider>
      </div>
      <div className={styles.composer}>
        {quote && <div className={styles.attachment}>
          <div><strong>{t('bookQuoted')} · p.{quote.page}</strong><span>{quote.text}</span></div>
          <IconButton icon={<IconCloseOutline16 />} tooltip={t('bookRemoveQuote')} onClick={() => setQuote(undefined)} />
        </div>}
        <textarea ref={composer} rows={2} value={question} placeholder={t('bookAsk')} aria-label={t('bookAsk')}
          onChange={e => setQuestion(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault()
              void send('ask')
            }
          }} />
        <div className={styles.composeBar}>
          <IconButton icon={<IconTrashOutline16 />} tooltip={t('bookClear')} disabled={pending || !turns.length}
            onClick={() => { setTurns([]); persist([]) }} />
          <span>{quote ? pages(quote.page) : range}</span>
          <IconButton className={styles.send} size="m" icon={pending ? <IconStopFill16 /> : <IconSendOutline16 />}
            tooltip={t(pending ? 'bookStop' : 'send')} disabled={!pending && !question.trim()}
            onClick={() => pending ? active.current?.abort() : void send('ask')} />
        </div>
      </div>
    </>}
  </aside>
}
