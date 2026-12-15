import clsx from 'clsx'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { clearOverlayStage, openBooksStage } from '../../app/stage.js'
import { useTranslate } from '../../i18n/index.js'
import { modelCapabilities } from '../../services/api/modelCapabilities.js'
import { useBookLibraryStore } from '../../services/books/index.js'
import { addDraftFiles, getDraft, setDraftText } from '../../services/chat/drafts.js'
import { useChatStore } from '../../services/chat/store.js'
import { getDesktopBridge } from '../../services/desktopBridge.js'
import { getRecentLogId } from '../../services/logReporter.js'
import { useSettings } from '../../services/settings.js'
import { goToChat } from '../../services/tasks/store.js'
import {
  checkZlibraryStatus,
  deleteZlibraryCfAccount,
  downloadZlibraryBook,
  fetchZlibraryBook,
  getPopularZlibrary,
  loadZlibraryCredentials,
  loginZlibrary,
  registerZlibraryMcpPlugin,
  saveZlibraryCfAccount,
  saveZlibraryCredentials,
  searchZlibrary,
  type ZlibraryBook,
  type ZlibraryCredentials,
} from '../../services/zlibrary.js'
import {
  buildPageTokens,
  normalizeZlibraryPagination,
  parseJumpPage,
  type ZlibraryPaginationState,
} from '../../services/zlibraryPagination.js'
import { Button } from '../base/Button.js'
import { showToast } from '../base/toastState.js'
import { BookIcon } from '../books/BookIcon.js'
import { ensureModelConnection } from '../settings/settingsDialogState.js'
import { effectiveModel } from '../settings/useModelCatalog.js'
import styles from './ZlibraryPanel.module.css'

const SEARCH_PAGE_SIZE = 12

type ActiveSearch = {
  query: string
  extensions?: string
  languages?: string
}

export function ZlibraryPanel({ onBack }: { onBack?: () => void }) {
  const t = useTranslate()
  const activeId = useChatStore((s) => s.activeId)
  const desktop = Boolean(getDesktopBridge())

  const [creds, setCreds] = useState<ZlibraryCredentials>(() => loadZlibraryCredentials())
  const [authMode, setAuthMode] = useState<'token' | 'password'>(() =>
    creds.remixUserid && creds.remixUserkey ? 'token' : 'password'
  )
  const [bridgeReady, setBridgeReady] = useState<boolean | null>(null)
  const [bridgeVersion, setBridgeVersion] = useState<string>('')
  const [downloadsLeft, setDownloadsLeft] = useState<number | null>(null)
  const [accountName, setAccountName] = useState<string>('')

  const [query, setQuery] = useState('')
  const [extension, setExtension] = useState('')
  const [language, setLanguage] = useState('')
  const [books, setBooks] = useState<ZlibraryBook[]>([])
  const [viewMode, setViewMode] = useState<'idle' | 'search' | 'popular'>('idle')
  const [activeSearch, setActiveSearch] = useState<ActiveSearch | null>(null)
  const [pagination, setPagination] = useState<ZlibraryPaginationState | null>(null)
  const [jumpPage, setJumpPage] = useState('')
  const [loading, setLoading] = useState(false)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [importingPdfId, setImportingPdfId] = useState<string | null>(null)
  const [studyingPdfId, setStudyingPdfId] = useState<string | null>(null)
  const studyImport = useRef<AbortController | null>(null)
  const listRequest = useRef<AbortController | null>(null)
  const resultsTopRef = useRef<HTMLElement | null>(null)
  const busy = downloadingId !== null || importingPdfId !== null || studyingPdfId !== null
  const pdfImport = useRef<AbortController | null>(null)
  const [error, setError] = useState('')

  useEffect(() => () => pdfImport.current?.abort(), [activeId])
  useEffect(() => () => studyImport.current?.abort(), [])
  useEffect(() => () => listRequest.current?.abort(), [])

  useEffect(() => {
    void checkZlibraryStatus().then((res) => {
      setBridgeReady(res.ok)
      if (res.version) {
        setBridgeVersion(res.version)
      }
    })
  }, [])

  const hasSavedToken = Boolean(creds.remixUserid.trim() && creds.remixUserkey.trim())
  const hasSavedCf = Boolean(creds.cfToken.trim())
  const hasSavedAuth = hasSavedCf || hasSavedToken

  const activeCreds = (mode: 'auth' | 'saveCf' | 'query'): ZlibraryCredentials => {
    if (authMode === 'password') {
      if (mode === 'auth') {
        return { ...creds, remixUserid: '', remixUserkey: '', cfToken: '' }
      }
      if (mode === 'saveCf') {
        return { ...creds, remixUserid: '', remixUserkey: '' }
      }
      if (creds.password) {
        return { ...creds, remixUserid: '', remixUserkey: '', cfToken: '' }
      }
      return creds
    }
    if (mode === 'auth' || hasSavedToken) {
      return { ...creds, email: '', password: '', cfToken: '' }
    }
    return creds
  }

  const formatError = (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    if (message.includes('Missing Z-Library credentials')) {
      return t('zlibMissingCredentials')
    }
    if (
      message.includes('Invalid credentials') ||
      message.includes('Z-Library token authentication failed')
    ) {
      return t('zlibInvalidCredentials')
    }
    if (message.includes('Incorrect email or password')) {
      return t('zlibIncorrectEmailOrPassword')
    }
    if (message.includes('CF account token not found') || message.includes('Invalid cf_token')) {
      return t('zlibCfTokenInvalid')
    }
    // 网络失败 / 5xx 刚被上报过时，附上日志 ID，方便反馈后在后台定位
    const logId = getRecentLogId(15_000)
    return logId ? `（${t('logIdLabel', { id: logId })}）` : message
  }

  const updateCred = (patch: Partial<ZlibraryCredentials>) => {
    setCreds((prev) => {
      const next = { ...prev, ...patch }
      saveZlibraryCredentials(next)
      return next
    })
  }

  const handleLogin = async () => {
    setError('')
    setLoading(true)
    try {
      const res = await loginZlibrary(activeCreds('auth'))
      const next: ZlibraryCredentials = {
        ...creds,
        remixUserid: res.user.remix_userid || creds.remixUserid,
        remixUserkey: res.user.remix_userkey || creds.remixUserkey,
        email: res.user.email || creds.email,
      }
      setCreds(next)
      saveZlibraryCredentials(next)
      setDownloadsLeft(res.downloads_left)
      setAccountName(res.user.name || res.user.email || res.user.remix_userid)
      showToast(t('zlibLoginSuccess'))
    } catch (err) {
      setError(formatError(err))
    } finally {
      setLoading(false)
    }
  }

  const handleSaveToCf = async () => {
    setError('')
    setLoading(true)
    try {
      const res = await saveZlibraryCfAccount(activeCreds('saveCf'))
      const next: ZlibraryCredentials = {
        ...creds,
        cfToken: res.cf_token,
        domain: res.domain || creds.domain,
        remixUserid: res.user.remix_userid || creds.remixUserid,
        remixUserkey: res.user.remix_userkey || creds.remixUserkey,
        email: res.user.email || creds.email,
        password: '',
      }
      setCreds(next)
      saveZlibraryCredentials(next)
      setDownloadsLeft(res.downloads_left)
      setAccountName(res.user.name || res.user.email || res.user.remix_userid)
      showToast(t('zlibCfSaved'))
    } catch (err) {
      setError(formatError(err))
    } finally {
      setLoading(false)
    }
  }

  const handleClearCf = async () => {
    if (!creds.cfToken.trim()) {
      return
    }
    setError('')
    setLoading(true)
    try {
      await deleteZlibraryCfAccount(creds)
      const next: ZlibraryCredentials = { ...creds, cfToken: '' }
      setCreds(next)
      saveZlibraryCredentials(next)
      showToast(t('zlibCfCleared'))
    } catch (err) {
      setError(formatError(err))
    } finally {
      setLoading(false)
    }
  }

  const runSearch = async (
    search: ActiveSearch,
    targetPage: number,
    options?: { scrollToTop?: boolean }
  ) => {
    listRequest.current?.abort()
    const controller = new AbortController()
    listRequest.current = controller
    const safePage = Math.max(1, Math.floor(targetPage))
    setError('')
    setLoading(true)
    try {
      const res = await searchZlibrary(
        activeCreds('query'),
        {
          query: search.query,
          extensions: search.extensions,
          languages: search.languages,
          page: safePage,
          limit: SEARCH_PAGE_SIZE,
        },
        controller.signal
      )
      if (controller.signal.aborted) {
        return
      }
      const nextPagination = normalizeZlibraryPagination(
        res.pagination,
        safePage,
        SEARCH_PAGE_SIZE,
        res.books.length,
        res.exactBooksCount
      )
      setViewMode('search')
      setActiveSearch(search)
      setBooks(res.books)
      setPagination(nextPagination)
      setJumpPage('')
      if (options?.scrollToTop) {
        resultsTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(formatError(err))
      }
    } finally {
      if (listRequest.current === controller) {
        listRequest.current = null
        setLoading(false)
      }
    }
  }

  const handleSearch = async () => {
    const trimmed = query.trim()
    if (!trimmed) {
      return
    }
    await runSearch(
      {
        query: trimmed,
        extensions: extension || undefined,
        languages: language.trim() || undefined,
      },
      1
    )
  }

  const handlePageChange = async (targetPage: number) => {
    if (!activeSearch || loading) {
      return
    }
    const maxPage =
      pagination?.totalPages !== null && pagination?.totalPages !== undefined && pagination.totalPages >= 1
        ? pagination.totalPages
        : null
    const nextPage = maxPage !== null ? Math.min(Math.max(1, targetPage), maxPage) : Math.max(1, targetPage)
    if (pagination && nextPage === pagination.page) {
      return
    }
    await runSearch(activeSearch, nextPage, { scrollToTop: true })
  }

  const handleJumpSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!pagination) {
      return
    }
    const parsed = parseJumpPage(jumpPage, pagination.totalPages)
    if (parsed === null) {
      return
    }
    if (parsed === pagination.page) {
      setJumpPage('')
      return
    }
    void handlePageChange(parsed)
  }

  const handlePopular = async () => {
    listRequest.current?.abort()
    const controller = new AbortController()
    listRequest.current = controller
    setError('')
    setLoading(true)
    try {
      const res = await getPopularZlibrary(activeCreds('query'), controller.signal)
      if (controller.signal.aborted) {
        return
      }
      setViewMode('popular')
      setActiveSearch(null)
      setPagination(null)
      setJumpPage('')
      setBooks(res.books)
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(formatError(err))
      }
    } finally {
      if (listRequest.current === controller) {
        listRequest.current = null
        setLoading(false)
      }
    }
  }

  const handleDownload = async (book: ZlibraryBook) => {
    const key = `${book.id}:${book.hash}`
    setError('')
    setDownloadingId(key)
    try {
      const filename = await downloadZlibraryBook(activeCreds('query'), book)
      showToast(`${t('zlibDownloaded')}: ${filename}`)
    } catch (err) {
      setError(formatError(err))
    } finally {
      setDownloadingId(null)
    }
  }

  const openChat = () => {
    clearOverlayStage()
    if (desktop) {
      goToChat()
    }
  }

  const handleImportPdf = async (book: ZlibraryBook) => {
    if (pdfImport.current || useChatStore.getState().importingHistory || !ensureModelConnection()) {
      return
    }
    const controller = new AbortController()
    pdfImport.current = controller
    setError('')
    setImportingPdfId(`${book.id}:${book.hash}`)
    try {
      const file = await fetchZlibraryBook(activeCreds('query'), book, controller.signal)
      const header = await file.slice(0, 1024).text()
      const chat = useChatStore.getState()
      if (controller.signal.aborted || chat.activeId !== activeId || chat.importingHistory) {
        return
      }
      if (!/%PDF-[0-9]+\.[0-9]+/.test(header)) {
        setError(t('zlibPdfInvalid'))
        return
      }
      if (!ensureModelConnection()) {
        return
      }
      const current = useSettings.getState()
      const issue = addDraftFiles(
        activeId,
        [file],
        current.provider === 'deepseek' ? current.apiKey : null,
        modelCapabilities(current.provider, effectiveModel(current)).images
      )
      if (issue) {
        showToast(issue)
        return
      }
      if (!getDraft(activeId).text.trim()) {
        setDraftText(activeId, t('zlibPdfImportHint', { title: book.title || file.name }))
      }
      openChat()
      showToast(t('zlibPdfImported'))
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(formatError(err))
      }
    } finally {
      pdfImport.current = null
      setImportingPdfId(null)
    }
  }

  const handleStudyPdf = async (book: ZlibraryBook) => {
    if (busy || studyImport.current) {
      return
    }
    const controller = new AbortController()
    studyImport.current = controller
    const { signal } = controller
    setStudyingPdfId(`${book.id}:${book.hash}`)
    setError('')
    try {
      const file = await fetchZlibraryBook(activeCreds('query'), book, signal)
      signal.throwIfAborted()
      const record = await useBookLibraryStore.getState().importPdfBook(file, signal)
      signal.throwIfAborted()
      showToast({ key: 'zlibStudyImported', params: { title: record.title } })
      openBooksStage(record.id)
    } catch (err) {
      if (!signal.aborted) {
        showToast({ key: 'zlibStudyFailed', params: { reason: formatError(err) }, type: 'error' })
      }
    } finally {
      studyImport.current = null
      if (!signal.aborted) {
        setStudyingPdfId(null)
      }
    }
  }

  const handleSendToChat = (book: ZlibraryBook) => {
    const summary = [
      `请帮我介绍一下这本书并整理阅读重点：`,
      `- 书名：${book.title || '未知'}`,
      book.author ? `- 作者：${book.author}` : '',
      book.year ? `- 年份：${book.year}` : '',
      book.language ? `- 语言：${book.language}` : '',
      book.extension ? `- 格式：${book.extension}` : '',
      book.description ? `- 简介：${book.description}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    setDraftText(activeId, summary)
    openChat()
    showToast(t('zlibSentToChat'))
  }

  const handleRegisterMcp = () => {
    const updated = registerZlibraryMcpPlugin(creds)
    showToast(updated ? t('zlibMcpUpdated') : t('zlibMcpAdded'))
  }

  const pageSummary =
    viewMode === 'search' && pagination
      ? [
          pagination.totalPages !== null && pagination.totalPages >= 1
            ? t('zlibPageOfTotal', { page: pagination.page, total: pagination.totalPages })
            : t('zlibPageInfo', { page: pagination.page }),
          pagination.totalItems !== null ? t('zlibTotalBooks', { count: pagination.totalItems }) : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : viewMode === 'popular' && books.length > 0
        ? t('zlibPopularSummary', { count: books.length })
        : ''

  const showPagination =
    viewMode === 'search' &&
    pagination !== null &&
    (pagination.hasPrev ||
      pagination.hasNext ||
      (pagination.totalPages !== null && pagination.totalPages > 1))

  const pageTokens =
    pagination && pagination.totalPages !== null && pagination.totalPages > 1
      ? buildPageTokens(pagination.page, pagination.totalPages)
      : []

  const showJumpInput =
    pagination !== null && (pagination.totalPages === null || pagination.totalPages > 5)

  return (
    <div className={styles.stage}>
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <h1>{t('zlibTitle')}</h1>
          <p className={styles.subtitle}>{t('zlibSubtitle')}</p>
        </div>
        <div className={styles.headerActions}>
          <span className={styles.statusPill}>
            {bridgeReady === null
              ? t('zlibCheckingBridge')
              : bridgeReady
                ? `${t('zlibBridgeReady')} v${bridgeVersion}`
                : t('zlibBridgeOffline')}
          </span>
          <Button size="s" variant="outlined" onClick={handleRegisterMcp}>
            {t('zlibAddMcp')}
          </Button>
          {onBack ? (
            <Button size="s" variant="outlined" onClick={onBack}>
              {t('backLabel')}
            </Button>
          ) : null}
        </div>
      </div>

      <section className={styles.card}>
        <div className={styles.row}>
          <label className={styles.field}>
            <span>{t('zlibAuthMode')}</span>
            <select
              value={authMode}
              onChange={(e) => setAuthMode(e.target.value as 'token' | 'password')}
            >
              <option value="token">remix_userid + remix_userkey</option>
              <option value="password">{t('zlibEmailPassword')}</option>
            </select>
          </label>
          {authMode === 'token' ? (
            <>
              <label className={styles.field}>
                <span>remix_userid</span>
                <input
                  value={creds.remixUserid}
                  onChange={(e) => updateCred({ remixUserid: e.target.value })}
                  placeholder="123456"
                />
              </label>
              <label className={styles.field}>
                <span>remix_userkey</span>
                <input
                  type="password"
                  value={creds.remixUserkey}
                  onChange={(e) => updateCred({ remixUserkey: e.target.value })}
                  placeholder="abcdef..."
                />
              </label>
            </>
          ) : (
            <>
              <label className={styles.field}>
                <span>Email</span>
                <input
                  type="email"
                  value={creds.email}
                  onChange={(e) => updateCred({ email: e.target.value })}
                  placeholder="user@example.com"
                />
              </label>
              <label className={styles.field}>
                <span>Password</span>
                <input
                  type="password"
                  value={creds.password}
                  onChange={(e) => updateCred({ password: e.target.value })}
                  placeholder={t(
                    hasSavedAuth ? 'zlibPasswordOptionalPlaceholder' : 'zlibPasswordPlaceholder'
                  )}
                />
              </label>
            </>
          )}
          <Button size="m" disabled={loading} onClick={() => void handleLogin()}>
            {t('zlibVerifyLogin')}
          </Button>
        </div>
        <div className={styles.row}>
          <label className={styles.field}>
            <span>{t('zlibDomainLabel')}</span>
            <input
              value={creds.domain}
              onChange={(e) => updateCred({ domain: e.target.value })}
              placeholder="zlib.bz"
            />
          </label>
          <label className={styles.field}>
            <span>{t('zlibProxyLabel')}</span>
            <input
              value={creds.proxy}
              onChange={(e) => updateCred({ proxy: e.target.value })}
              placeholder="http://127.0.0.1:7897"
            />
          </label>
          <label className={styles.field}>
            <span>{t('zlibCfUrlLabel')}</span>
            <input
              value={creds.cfUrl}
              onChange={(e) => updateCred({ cfUrl: e.target.value })}
              placeholder="https://deepseek-chat.cipherchat1.dpdns.org"
            />
          </label>
          <label className={styles.field}>
            <span>{t('zlibCfTokenLabel')}</span>
            <input
              type="password"
              value={creds.cfToken}
              onChange={(e) => updateCred({ cfToken: e.target.value })}
              placeholder="zlib_cf_... (或自定义口令)"
            />
          </label>
          <Button
            size="m"
            variant="outlined"
            disabled={loading}
            onClick={() => void handleSaveToCf()}
          >
            {t('zlibSaveToCf')}
          </Button>
          {creds.cfToken.trim() ? (
            <Button
              size="m"
              variant="outlined"
              disabled={loading}
              onClick={() => void handleClearCf()}
            >
              {t('zlibClearCf')}
            </Button>
          ) : null}
        </div>
        {accountName || downloadsLeft !== null ? (
          <p className={styles.hint}>
            {accountName ? `${accountName} · ` : ''}
            {downloadsLeft !== null ? t('zlibDownloadsLeft', { count: downloadsLeft }) : ''}
          </p>
        ) : authMode === 'password' && !creds.password ? (
          <p className={styles.hint}>
            {t(
              hasSavedCf
                ? 'zlibCfCachedHint'
                : hasSavedToken
                  ? 'zlibTokenCachedHint'
                  : 'zlibPasswordHint'
            )}
          </p>
        ) : null}
      </section>

      <section ref={resultsTopRef} className={styles.card}>
        <div className={styles.searchBar}>
          <input
            className={styles.searchInput}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && !loading) {
                void handleSearch()
              }
            }}
            placeholder={t('zlibSearchPlaceholder')}
          />
          <select
            className={styles.filterSelect}
            value={extension}
            onChange={(e) => setExtension(e.target.value)}
          >
            <option value="">{t('zlibAllFormats')}</option>
            <option value="epub">EPUB</option>
            <option value="pdf">PDF</option>
            <option value="mobi">MOBI</option>
            <option value="azw3">AZW3</option>
            <option value="txt">TXT</option>
          </select>
          <input
            className={styles.filterSelect}
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && !loading) {
                void handleSearch()
              }
            }}
            placeholder={t('zlibLanguagePlaceholder')}
            style={{ width: 110 }}
          />
          <Button size="m" disabled={loading || !query.trim()} onClick={() => void handleSearch()}>
            {t('zlibSearchBtn')}
          </Button>
          <Button
            size="m"
            variant="outlined"
            disabled={loading}
            onClick={() => void handlePopular()}
          >
            {t('zlibPopularBtn')}
          </Button>
        </div>
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
      </section>

      {pageSummary && (books.length > 0 || showPagination) ? (
        <div className={styles.resultsToolbar}>
          <span className={styles.resultsSummary}>{pageSummary}</span>
          {showPagination && pagination ? (
            <div className={styles.quickPager}>
              <Button
                size="s"
                variant="outlined"
                disabled={loading || !pagination.hasPrev}
                onClick={() => void handlePageChange(pagination.page - 1)}
              >
                {t('zlibPrevPage')}
              </Button>
              <Button
                size="s"
                variant="outlined"
                disabled={loading || !pagination.hasNext}
                onClick={() => void handlePageChange(pagination.page + 1)}
              >
                {t('zlibNextPage')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {books.length > 0 ? (
        <div
          className={clsx(styles.bookGrid, loading && styles.bookGridLoading)}
          aria-busy={loading}
        >
          {books.map((book) => {
            const key = `${book.id}:${book.hash}`
            const isPdf = book.extension?.trim().toLowerCase() === 'pdf'
            return (
              <article key={key} className={styles.bookCard}>
                <div className={styles.bookTop}>
                  {book.cover ? (
                    <img className={styles.cover} src={book.cover} alt={book.title || 'cover'} />
                  ) : null}
                  <div className={styles.bookMeta}>
                    <h3 className={styles.bookTitle}>{book.title || 'Untitled'}</h3>
                    {book.author ? <p className={styles.bookAuthor}>{book.author}</p> : null}
                    <div className={styles.bookTags}>
                      {book.extension ? <span>{String(book.extension).toUpperCase()}</span> : null}
                      {book.year ? <span>{book.year}</span> : null}
                      {book.language ? <span>{book.language}</span> : null}
                      {book.filesizeString ? <span>{book.filesizeString}</span> : null}
                    </div>
                  </div>
                </div>
                <div className={styles.bookActions}>
                  <Button
                    size="s"
                    variant={isPdf ? 'outlined' : 'primary'}
                    disabled={busy}
                    onClick={() => void handleDownload(book)}
                  >
                    {downloadingId === key ? t('zlibDownloading') : t('zlibDownloadBtn')}
                  </Button>
                  {isPdf ? (
                    <>
                      <Button size="s" variant="outlined" disabled={busy} onClick={() => void handleImportPdf(book)}>
                        {t(importingPdfId === key ? 'zlibImportingPdf' : 'zlibImportPdf')}
                      </Button>
                      <Button size="m" block aria-busy={studyingPdfId === key} disabled={busy}
                        onClick={() => void handleStudyPdf(book)}>
                        <BookIcon name="shelf" />
                        {t(studyingPdfId === key ? 'zlibStudyingPdf' : 'zlibStudyPdf')}
                      </Button>
                    </>
                  ) : (
                    <Button size="s" variant="outlined" onClick={() => handleSendToChat(book)}>
                      {t('zlibAskAiBtn')}
                    </Button>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      ) : viewMode !== 'idle' && !loading && !error ? (
        <div className={styles.emptyState}>{t('zlibNoResults')}</div>
      ) : null}

      {showPagination && pagination ? (
        <nav className={styles.paginationBar} aria-label={t('zlibPaginationNav')}>
          <span className={styles.resultsSummary}>{pageSummary}</span>
          <div className={styles.paginationControls}>
            <Button
              size="s"
              variant="outlined"
              disabled={loading || !pagination.hasPrev}
              onClick={() => void handlePageChange(pagination.page - 1)}
            >
              {t('zlibPrevPage')}
            </Button>
            {pageTokens.length > 0 ? (
              <div className={styles.pageNumbers}>
                {pageTokens.map((token, idx) =>
                  token === 'ellipsis' ? (
                    <span
                      key={`ellipsis-${idx}`}
                      className={styles.pageEllipsis}
                      aria-hidden="true"
                    >
                      …
                    </span>
                  ) : (
                    <Button
                      key={token}
                      size="s"
                      variant={token === pagination.page ? 'primary' : 'outlined'}
                      className={styles.pageNumberBtn}
                      aria-current={token === pagination.page ? 'page' : undefined}
                      disabled={loading}
                      onClick={() => void handlePageChange(token)}
                    >
                      {token}
                    </Button>
                  )
                )}
              </div>
            ) : (
              <span className={styles.pageCurrentPill}>
                {t('zlibPageInfo', { page: pagination.page })}
              </span>
            )}
            <Button
              size="s"
              variant="outlined"
              disabled={loading || !pagination.hasNext}
              onClick={() => void handlePageChange(pagination.page + 1)}
            >
              {t('zlibNextPage')}
            </Button>
          </div>
          {showJumpInput ? (
            <form className={styles.paginationJump} onSubmit={handleJumpSubmit}>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={pagination.totalPages ?? undefined}
                className={styles.pageJumpInput}
                value={jumpPage}
                onChange={(e) => setJumpPage(e.target.value)}
                placeholder={t('zlibJumpPlaceholder')}
                aria-label={t('zlibJumpPlaceholder')}
                disabled={loading}
              />
              <Button
                type="submit"
                size="s"
                variant="outlined"
                disabled={loading || parseJumpPage(jumpPage, pagination.totalPages) === null}
              >
                {t('zlibJumpBtn')}
              </Button>
            </form>
          ) : null}
        </nav>
      ) : null}
    </div>
  )
}
