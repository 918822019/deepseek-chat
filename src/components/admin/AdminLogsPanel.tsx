import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  clearAdminLogs,
  fetchAdminLogs,
  type AdminLogItem,
  type AdminLogLevel,
  type AdminLogsPage,
} from '../../services/adminDashboard.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import styles from './AdminDashboard.module.css'

const PAGE_SIZE = 20

const LEVEL_TABS: Array<{ value: AdminLogLevel | ''; label: TranslationKey }> = [
  { value: '', label: 'adminLogsLevelAll' },
  { value: 'error', label: 'adminLogsLevelError' },
  { value: 'warn', label: 'adminLogsLevelWarn' },
]

const PLATFORM_OPTIONS = [
  { value: 'web', label: 'Web' },
  { value: 'windows', label: 'Windows' },
  { value: 'mac', label: 'macOS' },
  { value: 'android', label: 'Android' },
  { value: 'server', label: 'Server' },
]

function formatTime(ms: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(ms)
  } catch {
    return new Date(ms).toLocaleString()
  }
}

export function AdminLogsPanel({
  refreshToken,
  onLoadingChange,
}: {
  refreshToken: number
  onLoadingChange: (loading: boolean) => void
}) {
  const t = useTranslate()
  const locale = useSettings((s) => s.locale)

  const [level, setLevel] = useState<AdminLogLevel | ''>('')
  const [platform, setPlatform] = useState('')
  const [queryInput, setQueryInput] = useState('')
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<AdminLogsPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set())
  const [confirmClear, setConfirmClear] = useState(false)
  const [clearing, setClearing] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true)
      setError('')
      try {
        const data = await fetchAdminLogs({ level, platform, q: query, limit: PAGE_SIZE, offset }, signal)
        if (mountedRef.current && !signal?.aborted) {
          setPage(data)
        }
      } catch (err) {
        if (mountedRef.current && !signal?.aborted) {
          setError(err instanceof Error ? err.message : t('adminLoadFailed'))
        }
      } finally {
        if (mountedRef.current && !signal?.aborted) {
          setLoading(false)
        }
      }
    },
    [level, platform, query, offset, t]
  )

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load, refreshToken])

  useEffect(() => {
    onLoadingChange(loading)
  }, [loading, onLoadingChange])

  const toggle = (id: number) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) {
        next.add(id)
      }
      return next
    })

  const handleClear = async () => {
    setClearing(true)
    try {
      await clearAdminLogs()
      if (!mountedRef.current) {
        return
      }
      setConfirmClear(false)
      setOffset(0)
      showToast({ key: 'adminLogsCleared' })
      void load()
    } catch {
      showToast({ key: 'adminOperationFailed', type: 'error' })
    } finally {
      if (mountedRef.current) {
        setClearing(false)
      }
    }
  }

  const items = page?.items ?? []
  const total = page?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const renderDetails = (item: AdminLogItem) => {
    const contextEntries = Object.entries(item.context)
    return (
      <div className={styles.logDetails}>
        <dl className={styles.logMeta}>
          <dt>{t('adminLogsIds')}</dt>
          <dd>{item.logIds.join('  ') || '—'}</dd>
          <dt>{t('adminLogsVersion')}</dt>
          <dd>{item.version || '—'}</dd>
          <dt>{t('adminLogsPage')}</dt>
          <dd>{item.page || '—'}</dd>
          <dt>{t('adminLogsUser')}</dt>
          <dd>{item.userName || item.userShareId || t('adminLogsAnonymous')}</dd>
        </dl>
        <p className={styles.metaTimestamp}>
          {t('adminLogsFirstSeen', { time: formatTime(item.firstSeen, locale) })}
        </p>
        {contextEntries.length ? (
          <>
            <h3 className={styles.logSectionTitle}>{t('adminLogsContext')}</h3>
            <pre className={styles.logPre}>
              {contextEntries.map(([key, value]) => `${key}: ${String(value)}`).join('\n')}
            </pre>
          </>
        ) : null}
        {item.stack ? (
          <>
            <h3 className={styles.logSectionTitle}>{t('adminLogsStack')}</h3>
            <pre className={styles.logPre}>{item.stack}</pre>
          </>
        ) : null}
      </div>
    )
  }

  return (
    <>
      <form
        className={styles.toolbar}
        onSubmit={(event) => {
          event.preventDefault()
          setOffset(0)
          setQuery(queryInput.trim())
        }}
      >
        <div className={styles.filterLeft}>
          {LEVEL_TABS.map((item) => (
            <button
              key={item.value || 'all'}
              type="button"
              className={clsx(styles.metricPill, level === item.value && styles.metricPillActive)}
              onClick={() => {
                setLevel(item.value)
                setOffset(0)
              }}
            >
              {t(item.label)}
            </button>
          ))}
        </div>
        <div className={styles.formRow}>
          <select
            className={styles.input}
            value={platform}
            aria-label={t('adminLogsPlatformAll')}
            onChange={(event) => {
              setPlatform(event.target.value)
              setOffset(0)
            }}
          >
            <option value="">{t('adminLogsPlatformAll')}</option>
            {PLATFORM_OPTIONS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          <input
            type="search"
            className={styles.input}
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            placeholder={t('adminLogsSearchPlaceholder')}
            aria-label={t('adminLogsSearchPlaceholder')}
          />
          <Button type="submit" size="s" variant="outlined" disabled={loading}>
            {t('adminSearchButton')}
          </Button>
          {query ? (
            <Button
              type="button"
              size="s"
              variant="outlined"
              onClick={() => {
                setQueryInput('')
                setQuery('')
                setOffset(0)
              }}
            >
              {t('adminClearSearch')}
            </Button>
          ) : null}
          <Button
            type="button"
            size="s"
            variant="dangerOutlined"
            disabled={loading || total === 0}
            onClick={() => setConfirmClear(true)}
          >
            {t('adminLogsClear')}
          </Button>
        </div>
      </form>

      {page ? (
        <span className={styles.metaTimestamp}>
          {t('adminLogsStats', { errors: page.stats.error24h, warns: page.stats.warn24h })}
        </span>
      ) : null}

      {error ? (
        <div className={styles.alertErr} role="alert">
          <span>{error}</span>
          <Button size="s" variant="outlined" onClick={() => void load()}>
            {t('retry')}
          </Button>
        </div>
      ) : loading && !page ? (
        <div className={styles.emptyState}>{t('adminLoading')}</div>
      ) : items.length === 0 ? (
        <div className={styles.emptyState}>{t('adminLogsEmpty')}</div>
      ) : (
        <>
          <div className={styles.logList}>
            {items.map((item) => {
              const open = expanded.has(item.id)
              return (
                <article key={item.id} className={styles.logItem}>
                  <div className={styles.cardTop}>
                    <div className={styles.badgeRow}>
                      <span
                        className={clsx(
                          styles.badge,
                          item.level === 'error' ? styles.badgeErr : styles.badgeWarn
                        )}
                      >
                        {t(item.level === 'error' ? 'adminLogsLevelError' : 'adminLogsLevelWarn')}
                      </span>
                      <span className={clsx(styles.badge, styles.badgeMuted)}>{item.platform}</span>
                      <span className={styles.monoId}>{item.source}</span>
                      {item.count > 1 ? (
                        <span className={styles.badge}>{t('adminLogsCount', { count: item.count })}</span>
                      ) : null}
                    </div>
                    <span className={styles.metaTimestamp}>
                      {t('adminLogsLastSeen', { time: formatTime(item.lastSeen, locale) })}
                    </span>
                  </div>
                  <p className={styles.logMessage}>{item.message}</p>
                  <div>
                    <Button
                      size="s"
                      variant="outlined"
                      aria-expanded={open}
                      onClick={() => toggle(item.id)}
                    >
                      {t(open ? 'adminLogsHideDetails' : 'adminLogsDetails')}
                    </Button>
                  </div>
                  {open ? renderDetails(item) : null}
                </article>
              )
            })}
          </div>
          {total > PAGE_SIZE ? (
            <div className={styles.pagination}>
              <span>
                {t('adminPageInfo', {
                  page: Math.floor(offset / PAGE_SIZE) + 1,
                  totalPages,
                  total,
                })}
              </span>
              <div className={styles.paginationBtns}>
                <Button
                  size="s"
                  variant="outlined"
                  disabled={loading || offset <= 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                >
                  {t('adminPrevPage')}
                </Button>
                <Button
                  size="s"
                  variant="outlined"
                  disabled={loading || offset + PAGE_SIZE >= total}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                >
                  {t('adminNextPage')}
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}

      {confirmClear ? (
        <Modal
          title={t('adminLogsClearTitle')}
          onClose={() => {
            if (!clearing) {
              setConfirmClear(false)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={clearing} onClick={() => setConfirmClear(false)}>
                {t('cancel')}
              </Button>
              <Button variant="danger" disabled={clearing} onClick={() => void handleClear()}>
                {t(clearing ? 'accountWorking' : 'adminLogsClear')}
              </Button>
            </>
          }
        >
          <p>{t('adminLogsClearDesc')}</p>
        </Modal>
      ) : null}
    </>
  )
}
