import clsx from 'clsx'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  AdminApiError,
  deleteAdminPublication,
  fetchAdminOverview,
  fetchAdminPublications,
  fetchAdminUsers,
  revokeUserSessions,
  updateAdminRole,
  type AdminDays,
  type AdminOverview,
  type AdminPublicationItem,
  type AdminSeriesPoint,
  type AdminUserItem,
} from '../../services/adminDashboard.js'
import { formatByteSize, type PublishKind } from '../../services/remotePublish.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconPanelLeftOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { AdminLogsPanel } from './AdminLogsPanel.js'
import styles from './AdminDashboard.module.css'

type AdminTab = 'overview' | 'users' | 'publications' | 'logs'
type ChartMetricKey =
  | 'dau'
  | 'nvidiaChat'
  | 'emailSent'
  | 'publishView'
  | 'reportShare'
  | 'zlibraryReq'

const PAGE_SIZE = 24
const DAYS_OPTIONS: AdminDays[] = [7, 14, 30]

const METRIC_OPTIONS: Array<{ key: ChartMetricKey; label: TranslationKey }> = [
  { key: 'dau', label: 'adminMetricDau' },
  { key: 'nvidiaChat', label: 'adminMetricAiChat' },
  { key: 'emailSent', label: 'adminMetricEmailSent' },
  { key: 'publishView', label: 'adminMetricPublishView' },
  { key: 'reportShare', label: 'adminMetricReportShare' },
  { key: 'zlibraryReq', label: 'adminMetricZlibrary' },
]

const KIND_TABS: Array<{ value: PublishKind | ''; label: TranslationKey }> = [
  { value: '', label: 'publishKindAll' },
  { value: 'task', label: 'publishKindTask' },
  { value: 'chat', label: 'publishKindChat' },
  { value: 'notes', label: 'publishKindNotes' },
  { value: 'book', label: 'publishKindBook' },
]

const KIND_BADGE_MAP: Record<PublishKind, TranslationKey> = {
  task: 'publishKindTask',
  chat: 'publishKindChat',
  notes: 'publishKindNotes',
  book: 'publishKindBook',
}

function formatDateTime(ms: number | null, locale: string): string {
  if (!ms) {
    return '—'
  }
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

function quotaRatioClass(used: number, limit: number): string {
  if (limit <= 0) {
    return ''
  }
  const ratio = used / limit
  if (ratio >= 0.9) {
    return styles.quotaFillErr
  }
  if (ratio >= 0.7) {
    return styles.quotaFillWarn
  }
  return ''
}

function pctWidth(value: number, total: number): string {
  if (total <= 0 || value <= 0) {
    return '0%'
  }
  return `${Math.min(100, Math.max(4, Math.round((value / total) * 100)))}%`
}

export function AdminDashboard({ onBack }: { onBack?: () => void }) {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((s) => s.locale)

  const [tab, setTab] = useState<AdminTab>('overview')
  const [days, setDays] = useState<AdminDays>(14)
  const [metric, setMetric] = useState<ChartMetricKey>('dau')

  const [overview, setOverview] = useState<AdminOverview | null>(null)
  const [overviewLoading, setOverviewLoading] = useState(false)
  const [overviewError, setOverviewError] = useState('')

  const [users, setUsers] = useState<AdminUserItem[]>([])
  const [usersTotal, setUsersTotal] = useState(0)
  const [usersQueryInput, setUsersQueryInput] = useState('')
  const [usersQuery, setUsersQuery] = useState('')
  const [usersOffset, setUsersOffset] = useState(0)
  const [usersLoading, setUsersLoading] = useState(false)
  const [usersError, setUsersError] = useState('')
  const [grantTarget, setGrantTarget] = useState('')
  const [grantPending, setGrantPending] = useState(false)

  const [pubs, setPubs] = useState<AdminPublicationItem[]>([])
  const [pubsTotal, setPubsTotal] = useState(0)
  const [pubKind, setPubKind] = useState<PublishKind | ''>('')
  const [pubQueryInput, setPubQueryInput] = useState('')
  const [pubQuery, setPubQuery] = useState('')
  const [pubOffset, setPubOffset] = useState(0)
  const [pubsLoading, setPubsLoading] = useState(false)
  const [pubsError, setPubsError] = useState('')

  const [confirmRevokeAdmin, setConfirmRevokeAdmin] = useState<AdminUserItem | null>(null)
  const [confirmForceLogout, setConfirmForceLogout] = useState<AdminUserItem | null>(null)
  const [confirmDeletePub, setConfirmDeletePub] = useState<AdminPublicationItem | null>(null)
  const [actionBusy, setActionBusy] = useState(false)

  const [logsRefresh, setLogsRefresh] = useState(0)
  const [logsLoading, setLogsLoading] = useState(false)

  const mountedRef = useRef(true)
  const controllersRef = useRef<Set<AbortController>>(new Set())

  useEffect(() => {
    mountedRef.current = true
    const controllers = controllersRef.current
    return () => {
      mountedRef.current = false
      for (const controller of controllers) {
        controller.abort()
      }
      controllers.clear()
    }
  }, [])

  const trackController = useCallback(() => {
    const controller = new AbortController()
    controllersRef.current.add(controller)
    const release = () => {
      controllersRef.current.delete(controller)
    }
    return { controller, release }
  }, [])

  const loadOverview = useCallback(
    async (targetDays: AdminDays) => {
      const { controller, release } = trackController()
      setOverviewLoading(true)
      setOverviewError('')
      try {
        const data = await fetchAdminOverview(targetDays, controller.signal)
        if (!mountedRef.current || controller.signal.aborted) {
          return
        }
        setOverview(data)
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted) {
          return
        }
        setOverviewError(err instanceof Error ? err.message : t('adminLoadFailed'))
      } finally {
        release()
        if (mountedRef.current) {
          setOverviewLoading(false)
        }
      }
    },
    [t, trackController]
  )

  const loadUsers = useCallback(
    async (q: string, offset: number) => {
      const { controller, release } = trackController()
      setUsersLoading(true)
      setUsersError('')
      try {
        const data = await fetchAdminUsers(
          { q, limit: PAGE_SIZE, offset },
          controller.signal
        )
        if (!mountedRef.current || controller.signal.aborted) {
          return
        }
        setUsers(data.users)
        setUsersTotal(data.total)
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted) {
          return
        }
        setUsersError(err instanceof Error ? err.message : t('adminLoadFailed'))
      } finally {
        release()
        if (mountedRef.current) {
          setUsersLoading(false)
        }
      }
    },
    [t, trackController]
  )

  const loadPublications = useCallback(
    async (kind: PublishKind | '', q: string, offset: number) => {
      const { controller, release } = trackController()
      setPubsLoading(true)
      setPubsError('')
      try {
        const data = await fetchAdminPublications(
          { kind, q, limit: PAGE_SIZE, offset },
          controller.signal
        )
        if (!mountedRef.current || controller.signal.aborted) {
          return
        }
        setPubs(data.items)
        setPubsTotal(data.total)
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted) {
          return
        }
        setPubsError(err instanceof Error ? err.message : t('adminLoadFailed'))
      } finally {
        release()
        if (mountedRef.current) {
          setPubsLoading(false)
        }
      }
    },
    [t, trackController]
  )

  useEffect(() => {
    void loadOverview(days)
  }, [days, loadOverview])

  useEffect(() => {
    if (tab === 'users') {
      void loadUsers(usersQuery, usersOffset)
    }
  }, [tab, usersQuery, usersOffset, loadUsers])

  useEffect(() => {
    if (tab === 'publications') {
      void loadPublications(pubKind, pubQuery, pubOffset)
    }
  }, [tab, pubKind, pubQuery, pubOffset, loadPublications])

  const handleRefresh = () => {
    void loadOverview(days)
    if (tab === 'users') {
      void loadUsers(usersQuery, usersOffset)
    } else if (tab === 'publications') {
      void loadPublications(pubKind, pubQuery, pubOffset)
    } else if (tab === 'logs') {
      setLogsRefresh((value) => value + 1)
    }
  }

  const handleGrantByInput = async (event: FormEvent) => {
    event.preventDefault()
    const target = grantTarget.trim()
    if (!target || grantPending) {
      return
    }
    const { controller, release } = trackController()
    setGrantPending(true)
    try {
      await updateAdminRole('grant', target, controller.signal)
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      setGrantTarget('')
      showToast({ key: 'adminGrantSuccess' })
      void loadUsers(usersQuery, usersOffset)
      void loadOverview(days)
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      if (err instanceof AdminApiError && err.message) {
        showToast(err.message)
      } else {
        showToast({ key: 'adminOperationFailed', type: 'error' })
      }
    } finally {
      release()
      if (mountedRef.current) {
        setGrantPending(false)
      }
    }
  }

  const handleGrantRow = async (user: AdminUserItem) => {
    if (actionBusy) {
      return
    }
    const { controller, release } = trackController()
    setActionBusy(true)
    try {
      await updateAdminRole('grant', user.shareId, controller.signal)
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      showToast({ key: 'adminGrantSuccess' })
      void loadUsers(usersQuery, usersOffset)
      void loadOverview(days)
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      if (err instanceof AdminApiError && err.message) {
        showToast(err.message)
      } else {
        showToast({ key: 'adminOperationFailed', type: 'error' })
      }
    } finally {
      release()
      if (mountedRef.current) {
        setActionBusy(false)
      }
    }
  }

  const handleRevokeRoleConfirm = async () => {
    if (!confirmRevokeAdmin || actionBusy) {
      return
    }
    const { controller, release } = trackController()
    setActionBusy(true)
    try {
      await updateAdminRole('revoke', confirmRevokeAdmin.shareId, controller.signal)
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      setConfirmRevokeAdmin(null)
      showToast({ key: 'adminRevokeSuccess' })
      void loadUsers(usersQuery, usersOffset)
      void loadOverview(days)
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      if (err instanceof AdminApiError && err.message) {
        showToast(err.message)
      } else {
        showToast({ key: 'adminOperationFailed', type: 'error' })
      }
    } finally {
      release()
      if (mountedRef.current) {
        setActionBusy(false)
      }
    }
  }

  const handleForceLogoutConfirm = async () => {
    if (!confirmForceLogout || actionBusy) {
      return
    }
    const { controller, release } = trackController()
    setActionBusy(true)
    try {
      const res = await revokeUserSessions(confirmForceLogout.shareId, controller.signal)
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      setConfirmForceLogout(null)
      showToast({ key: 'adminForceLogoutSuccess', params: { count: res.revokedCount } })
      void loadUsers(usersQuery, usersOffset)
      void loadOverview(days)
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      if (err instanceof AdminApiError && err.message) {
        showToast(err.message)
      } else {
        showToast({ key: 'adminOperationFailed', type: 'error' })
      }
    } finally {
      release()
      if (mountedRef.current) {
        setActionBusy(false)
      }
    }
  }

  const handleDeletePubConfirm = async () => {
    if (!confirmDeletePub || actionBusy) {
      return
    }
    const { controller, release } = trackController()
    setActionBusy(true)
    try {
      await deleteAdminPublication(confirmDeletePub.slug, controller.signal)
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      setConfirmDeletePub(null)
      showToast({ key: 'publishRevoked' })
      void loadPublications(pubKind, pubQuery, pubOffset)
      void loadOverview(days)
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      if (err instanceof AdminApiError && err.message) {
        showToast(err.message)
      } else {
        showToast({ key: 'adminOperationFailed', type: 'error' })
      }
    } finally {
      release()
      if (mountedRef.current) {
        setActionBusy(false)
      }
    }
  }

  const isRefreshing =
    overviewLoading ||
    (tab === 'users' && usersLoading) ||
    (tab === 'publications' && pubsLoading) ||
    (tab === 'logs' && logsLoading)

  return (
    <section className={styles.stage} aria-label={t('adminDashboardTitle')}>
      <header className={styles.stageHead}>
        <div className={styles.stageHeadLeft}>
          {isMobile ? (
            <IconButton
              size="m"
              icon={<IconPanelLeftOutline16 />}
              tooltip={t('expandSiderbarButton')}
              onClick={openMobileSider}
            />
          ) : null}
          {onBack ? (
            <Button size="s" variant="outlined" onClick={onBack}>
              <TaskIcon name="back" size={14} />
              {t('backLabel')}
            </Button>
          ) : null}
          <div>
            <h1 className={styles.stageHeadTitle}>{t('adminDashboardTitle')}</h1>
            <p className={styles.stageHeadSub}>{t('adminDashboardSubtitle')}</p>
          </div>
        </div>
        <div className={styles.stageHeadActions}>
          {tab === 'overview' ? (
            <div className={styles.rangeGroup} role="group" aria-label={t('adminRangeLabel')}>
              {DAYS_OPTIONS.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={clsx(styles.rangeBtn, days === option && styles.rangeBtnActive)}
                  onClick={() => setDays(option)}
                >
                  {t('adminRangeDays', { days: option })}
                </button>
              ))}
            </div>
          ) : null}
          <Button size="s" variant="outlined" disabled={isRefreshing} onClick={handleRefresh}>
            {t(isRefreshing ? 'adminRefreshing' : 'publishRefresh')}
          </Button>
        </div>
      </header>

      <div className={styles.filterBar}>
        <div className={styles.filterLeft} role="tablist" aria-label={t('adminDashboardTitle')}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'overview'}
            className={clsx(styles.tabBtn, tab === 'overview' && styles.tabBtnActive)}
            onClick={() => setTab('overview')}
          >
            {t('adminTabOverview')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'users'}
            className={clsx(styles.tabBtn, tab === 'users' && styles.tabBtnActive)}
            onClick={() => setTab('users')}
          >
            {t('adminTabUsers')}
            {overview ? <span className={clsx(styles.badge, styles.badgeMuted)}>{overview.accounts.totalUsers}</span> : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'publications'}
            className={clsx(styles.tabBtn, tab === 'publications' && styles.tabBtnActive)}
            onClick={() => setTab('publications')}
          >
            {t('adminTabPublications')}
            {overview ? <span className={clsx(styles.badge, styles.badgeMuted)}>{overview.publications.total}</span> : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'logs'}
            className={clsx(styles.tabBtn, tab === 'logs' && styles.tabBtnActive)}
            onClick={() => setTab('logs')}
          >
            {t('adminTabLogs')}
          </button>
        </div>
        {overview ? (
          <span className={styles.metaTimestamp}>
            {t('adminUpdatedAt', { time: formatDateTime(overview.generatedAt, locale) })}
          </span>
        ) : null}
      </div>

      <div className={styles.stageBody}>
        {tab === 'overview' ? (
          overviewError ? (
            <div className={styles.alertErr} role="alert">
              <span>{overviewError}</span>
              <Button size="s" variant="outlined" onClick={() => void loadOverview(days)}>
                {t('retry')}
              </Button>
            </div>
          ) : overview ? (
            <OverviewPanel
              overview={overview}
              metric={metric}
              onMetricChange={setMetric}
              locale={locale}
            />
          ) : (
            <div className={styles.emptyState}>{t('adminLoading')}</div>
          )
        ) : tab === 'users' ? (
          <>
            <form className={styles.grantCard} onSubmit={handleGrantByInput}>
              <div className={styles.panelHead}>
                <h2 className={styles.panelTitle}>{t('adminGrantCardTitle')}</h2>
                {overview ? (
                  <span className={styles.badge}>
                    {t('adminAdminCountBadge', { count: overview.accounts.adminCount })}
                  </span>
                ) : null}
              </div>
              <div className={styles.formRow}>
                <input
                  type="text"
                  className={styles.input}
                  value={grantTarget}
                  onChange={(e) => setGrantTarget(e.target.value)}
                  placeholder={t('adminGrantPlaceholder')}
                  aria-label={t('adminGrantPlaceholder')}
                />
                <Button type="submit" size="m" disabled={grantPending || !grantTarget.trim()}>
                  {t(grantPending ? 'accountWorking' : 'adminGrantButton')}
                </Button>
              </div>
              <p className={styles.hintText}>{t('adminEnvHint')}</p>
            </form>

            <form
              className={styles.toolbar}
              onSubmit={(e) => {
                e.preventDefault()
                setUsersOffset(0)
                setUsersQuery(usersQueryInput.trim())
              }}
            >
              <div className={styles.formRow}>
                <input
                  type="search"
                  className={styles.input}
                  value={usersQueryInput}
                  onChange={(e) => setUsersQueryInput(e.target.value)}
                  placeholder={t('adminUsersSearchPlaceholder')}
                  aria-label={t('adminUsersSearchPlaceholder')}
                />
                <Button type="submit" size="s" variant="outlined" disabled={usersLoading}>
                  {t('adminSearchButton')}
                </Button>
                {usersQuery ? (
                  <Button
                    type="button"
                    size="s"
                    variant="outlined"
                    onClick={() => {
                      setUsersQueryInput('')
                      setUsersQuery('')
                      setUsersOffset(0)
                    }}
                  >
                    {t('adminClearSearch')}
                  </Button>
                ) : null}
              </div>
              <span className={styles.metaTimestamp}>
                {t('adminTotalCount', { count: usersTotal })}
              </span>
            </form>

            {usersError ? (
              <div className={styles.alertErr} role="alert">
                <span>{usersError}</span>
                <Button
                  size="s"
                  variant="outlined"
                  onClick={() => void loadUsers(usersQuery, usersOffset)}
                >
                  {t('retry')}
                </Button>
              </div>
            ) : usersLoading && users.length === 0 ? (
              <div className={styles.emptyState}>{t('adminLoading')}</div>
            ) : users.length === 0 ? (
              <div className={styles.emptyState}>{t('adminUsersEmpty')}</div>
            ) : (
              <>
                <div className={styles.cardGrid}>
                  {users.map((user) => (
                    <article key={user.shareId} className={styles.itemCard}>
                      <div className={styles.cardTop}>
                        <div className={styles.badgeRow}>
                          {user.adminSource === 'env' ? (
                            <span className={styles.badge}>{t('adminRoleEnv')}</span>
                          ) : user.adminSource === 'db' ? (
                            <span className={clsx(styles.badge, styles.badgeOk)}>
                              {t('adminRoleDb')}
                            </span>
                          ) : (
                            <span className={clsx(styles.badge, styles.badgeMuted)}>
                              {t('adminRoleUser')}
                            </span>
                          )}
                          {user.isSelf ? (
                            <span className={clsx(styles.badge, styles.badgeWarn)}>
                              {t('adminSelfBadge')}
                            </span>
                          ) : null}
                        </div>
                        <span className={styles.monoId}>ID: {user.shareId}</span>
                      </div>

                      <h3 className={styles.itemTitle}>
                        {user.displayName || t('adminUnnamedUser', { id: user.shareId })}
                      </h3>

                      <div className={styles.itemMeta}>
                        <span>{t('adminUserSessions', { count: user.activeSessions })}</span>
                        <span>{t('adminUserLogins', { count: user.loginCount })}</span>
                        <span>{t('adminUserRecovery', { count: user.recoveryCodesRemaining })}</span>
                      </div>
                      <div className={styles.itemMeta}>
                        <span>
                          {t('adminUserLastLogin', {
                            time: formatDateTime(
                              user.lastLoginAt ? user.lastLoginAt * 1000 : null,
                              locale
                            ),
                          })}
                        </span>
                      </div>

                      <div className={styles.cardActions}>
                        {!user.isAdmin ? (
                          <Button
                            size="s"
                            variant="outlined"
                            disabled={actionBusy}
                            onClick={() => void handleGrantRow(user)}
                          >
                            {t('adminGrantAction')}
                          </Button>
                        ) : user.adminSource === 'db' && !user.isSelf ? (
                          <Button
                            size="s"
                            variant="dangerOutlined"
                            disabled={actionBusy}
                            onClick={() => setConfirmRevokeAdmin(user)}
                          >
                            {t('adminRevokeAction')}
                          </Button>
                        ) : user.adminSource === 'env' ? (
                          <span className={styles.metaTimestamp}>{t('adminRoleEnvLocked')}</span>
                        ) : null}

                        {!user.isSelf && user.activeSessions > 0 ? (
                          <Button
                            size="s"
                            variant="outlined"
                            disabled={actionBusy}
                            onClick={() => setConfirmForceLogout(user)}
                          >
                            {t('adminForceLogoutAction')}
                          </Button>
                        ) : null}
                      </div>
                    </article>
                  ))}
                </div>
                <PaginationBar
                  offset={usersOffset}
                  limit={PAGE_SIZE}
                  total={usersTotal}
                  disabled={usersLoading}
                  onPageChange={setUsersOffset}
                />
              </>
            )}
          </>
        ) : tab === 'logs' ? (
          <AdminLogsPanel refreshToken={logsRefresh} onLoadingChange={setLogsLoading} />
        ) : (
          <>
            <form
              className={styles.toolbar}
              onSubmit={(e) => {
                e.preventDefault()
                setPubOffset(0)
                setPubQuery(pubQueryInput.trim())
              }}
            >
              <div className={styles.filterLeft}>
                {KIND_TABS.map((item) => (
                  <button
                    key={item.value || 'all'}
                    type="button"
                    className={clsx(styles.metricPill, pubKind === item.value && styles.metricPillActive)}
                    onClick={() => {
                      setPubKind(item.value)
                      setPubOffset(0)
                    }}
                  >
                    {t(item.label)}
                  </button>
                ))}
              </div>
              <div className={styles.formRow}>
                <input
                  type="search"
                  className={styles.input}
                  value={pubQueryInput}
                  onChange={(e) => setPubQueryInput(e.target.value)}
                  placeholder={t('publishSearchPlaceholder')}
                  aria-label={t('publishSearchPlaceholder')}
                />
                <Button type="submit" size="s" variant="outlined" disabled={pubsLoading}>
                  {t('adminSearchButton')}
                </Button>
                {pubQuery ? (
                  <Button
                    type="button"
                    size="s"
                    variant="outlined"
                    onClick={() => {
                      setPubQueryInput('')
                      setPubQuery('')
                      setPubOffset(0)
                    }}
                  >
                    {t('adminClearSearch')}
                  </Button>
                ) : null}
              </div>
            </form>

            {pubsError ? (
              <div className={styles.alertErr} role="alert">
                <span>{pubsError}</span>
                <Button
                  size="s"
                  variant="outlined"
                  onClick={() => void loadPublications(pubKind, pubQuery, pubOffset)}
                >
                  {t('retry')}
                </Button>
              </div>
            ) : pubsLoading && pubs.length === 0 ? (
              <div className={styles.emptyState}>{t('adminLoading')}</div>
            ) : pubs.length === 0 ? (
              <div className={styles.emptyState}>{t('adminPublicationsEmpty')}</div>
            ) : (
              <>
                <div className={styles.cardGrid}>
                  {pubs.map((item) => {
                    const expired = Boolean(item.expiresAt && item.expiresAt <= Date.now())
                    return (
                      <article key={item.slug} className={styles.itemCard}>
                        <div className={styles.cardTop}>
                          <div className={styles.badgeRow}>
                            <span className={styles.badge}>{t(KIND_BADGE_MAP[item.kind])}</span>
                            <span
                              className={clsx(
                                styles.badge,
                                item.visibility === 'passcode' ? styles.badgeWarn : styles.badgeMuted
                              )}
                            >
                              {t(
                                item.visibility === 'passcode'
                                  ? 'publishVisibilityPasscode'
                                  : 'publishVisibilityPublic'
                              )}
                            </span>
                            {expired ? (
                              <span className={clsx(styles.badge, styles.badgeErr)}>
                                {t('publishBadgeExpired')}
                              </span>
                            ) : null}
                          </div>
                          <span className={styles.monoId}>
                            {item.ownerName
                              ? `${item.ownerName} (${item.ownerShareId})`
                              : item.ownerShareId}
                          </span>
                        </div>

                        <h3 className={styles.itemTitle}>{item.title}</h3>
                        {item.summary ? <p className={styles.itemSummary}>{item.summary}</p> : null}

                        <div className={styles.urlRow}>
                          <a
                            className={styles.urlLink}
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {item.url}
                          </a>
                        </div>

                        <div className={styles.itemMeta}>
                          <span>{t('publishViews', { count: item.views })}</span>
                          <span>{formatByteSize(item.size)}</span>
                          <span>{formatDateTime(item.updatedAt, locale)}</span>
                        </div>

                        <div className={styles.cardActions}>
                          <Button
                            size="s"
                            variant="dangerOutlined"
                            disabled={actionBusy}
                            onClick={() => setConfirmDeletePub(item)}
                          >
                            {t('adminRevokePublishAction')}
                          </Button>
                        </div>
                      </article>
                    )
                  })}
                </div>
                <PaginationBar
                  offset={pubOffset}
                  limit={PAGE_SIZE}
                  total={pubsTotal}
                  disabled={pubsLoading}
                  onPageChange={setPubOffset}
                />
              </>
            )}
          </>
        )}
      </div>

      {confirmRevokeAdmin ? (
        <Modal
          title={t('adminRevokeModalTitle')}
          onClose={() => {
            if (!actionBusy) {
              setConfirmRevokeAdmin(null)
            }
          }}
          footer={
            <>
              <Button
                variant="outlined"
                disabled={actionBusy}
                onClick={() => setConfirmRevokeAdmin(null)}
              >
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={actionBusy}
                onClick={() => void handleRevokeRoleConfirm()}
              >
                {t(actionBusy ? 'accountWorking' : 'adminRevokeAction')}
              </Button>
            </>
          }
        >
          <p>
            {t('adminRevokeModalDesc', {
              user: confirmRevokeAdmin.displayName || confirmRevokeAdmin.shareId,
            })}
          </p>
        </Modal>
      ) : null}

      {confirmForceLogout ? (
        <Modal
          title={t('adminForceLogoutModalTitle')}
          onClose={() => {
            if (!actionBusy) {
              setConfirmForceLogout(null)
            }
          }}
          footer={
            <>
              <Button
                variant="outlined"
                disabled={actionBusy}
                onClick={() => setConfirmForceLogout(null)}
              >
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={actionBusy}
                onClick={() => void handleForceLogoutConfirm()}
              >
                {t(actionBusy ? 'accountWorking' : 'adminForceLogoutAction')}
              </Button>
            </>
          }
        >
          <p>
            {t('adminForceLogoutModalDesc', {
              user: confirmForceLogout.displayName || confirmForceLogout.shareId,
              count: confirmForceLogout.activeSessions,
            })}
          </p>
        </Modal>
      ) : null}

      {confirmDeletePub ? (
        <Modal
          title={t('adminRevokePublishModalTitle')}
          onClose={() => {
            if (!actionBusy) {
              setConfirmDeletePub(null)
            }
          }}
          footer={
            <>
              <Button
                variant="outlined"
                disabled={actionBusy}
                onClick={() => setConfirmDeletePub(null)}
              >
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={actionBusy}
                onClick={() => void handleDeletePubConfirm()}
              >
                {t(actionBusy ? 'publishRevoking' : 'adminRevokePublishAction')}
              </Button>
            </>
          }
        >
          <p>{t('adminRevokePublishModalDesc', { title: confirmDeletePub.title })}</p>
        </Modal>
      ) : null}
    </section>
  )
}

function OverviewPanel({
  overview,
  metric,
  onMetricChange,
  locale,
}: {
  overview: AdminOverview
  metric: ChartMetricKey
  onMetricChange: (next: ChartMetricKey) => void
  locale: string
}) {
  const t = useTranslate()
  const { accounts, publications, reports, activity, zlibrary } = overview
  const pausedUntil =
    accounts.emailQuota.pausedUntil && accounts.emailQuota.pausedUntil * 1000 > Date.now()
      ? accounts.emailQuota.pausedUntil * 1000
      : null
  const apiTotal =
    activity.totals.nvidiaChat + activity.totals.nvidiaParse + activity.totals.zlibraryReq
  const pubKinds: PublishKind[] = ['task', 'chat', 'notes', 'book']

  return (
    <>
      {pausedUntil ? (
        <div className={styles.alertWarn} role="status">
          {t('adminEmailPausedAlert', { time: formatDateTime(pausedUntil, locale) })}
        </div>
      ) : null}

      <div className={styles.kpiGrid}>
        <div className={styles.kpiCard}>
          <div className={styles.kpiTop}>
            <span className={styles.kpiLabel}>{t('adminKpiUsers')}</span>
            <span className={styles.badge}>
              {t('adminAdminCountBadge', { count: accounts.adminCount })}
            </span>
          </div>
          <div className={styles.kpiValue}>{accounts.totalUsers}</div>
          <div className={styles.kpiSub}>
            {t('adminKpiUsersSub', { newUsers: accounts.newUsers7d })}
          </div>
        </div>

        <div className={styles.kpiCard}>
          <div className={styles.kpiTop}>
            <span className={styles.kpiLabel}>{t('adminKpiSessions')}</span>
            <span className={clsx(styles.badge, styles.badgeOk)}>
              DAU {activity.dauToday}
            </span>
          </div>
          <div className={styles.kpiValue}>{accounts.activeSessions}</div>
          <div className={styles.kpiSub}>
            {t('adminKpiSessionsSub', {
              activeUsers: accounts.activeUsers,
              wau: activity.wau7d,
              mau: activity.mau30d,
            })}
          </div>
        </div>

        <div className={styles.kpiCard}>
          <div className={styles.kpiTop}>
            <span className={styles.kpiLabel}>{t('adminKpiEmailQuota')}</span>
            <span className={clsx(styles.badge, styles.badgeMuted)}>
              {accounts.mailProvider === 'qq-smtp' ? 'QQ SMTP' : 'Resend'}
            </span>
          </div>
          <div className={styles.kpiValue}>
            {accounts.emailQuota.dailyUsed} / {accounts.emailQuota.dailyLimit}
          </div>
          <div className={styles.quotaTrackWrap}>
            <div className={styles.quotaRow}>
              <span>24h</span>
              <div className={styles.quotaTrack}>
                <div
                  className={clsx(
                    styles.quotaFill,
                    quotaRatioClass(accounts.emailQuota.dailyUsed, accounts.emailQuota.dailyLimit)
                  )}
                  style={{
                    width: pctWidth(accounts.emailQuota.dailyUsed, accounts.emailQuota.dailyLimit),
                  }}
                />
              </div>
            </div>
            <div className={styles.quotaRow}>
              <span>31d</span>
              <div className={styles.quotaTrack}>
                <div
                  className={clsx(
                    styles.quotaFill,
                    quotaRatioClass(
                      accounts.emailQuota.monthlyUsed,
                      accounts.emailQuota.monthlyLimit
                    )
                  )}
                  style={{
                    width: pctWidth(
                      accounts.emailQuota.monthlyUsed,
                      accounts.emailQuota.monthlyLimit
                    ),
                  }}
                />
              </div>
              <span>
                {accounts.emailQuota.monthlyUsed}/{accounts.emailQuota.monthlyLimit}
              </span>
            </div>
          </div>
        </div>

        <div className={styles.kpiCard}>
          <div className={styles.kpiTop}>
            <span className={styles.kpiLabel}>{t('adminKpiPublications')}</span>
            <span className={clsx(styles.badge, styles.badgeMuted)}>
              {formatByteSize(publications.totalBytes)}
            </span>
          </div>
          <div className={styles.kpiValue}>{publications.total}</div>
          <div className={styles.kpiSub}>
            {t('adminKpiPublicationsSub', {
              active: publications.active,
              views: publications.totalViews,
            })}
          </div>
        </div>

        <div className={styles.kpiCard}>
          <div className={styles.kpiTop}>
            <span className={styles.kpiLabel}>{t('adminKpiReports')}</span>
            <span className={clsx(styles.badge, styles.badgeMuted)}>
              {formatByteSize(reports.totalBytes)}
            </span>
          </div>
          <div className={styles.kpiValue}>{reports.totalSnapshots}</div>
          <div className={styles.kpiSub}>
            {t('adminKpiReportsSub', {
              deliveries: reports.totalDeliveries,
              autoSync: reports.autoSyncPairs,
            })}
          </div>
        </div>

        <div className={styles.kpiCard}>
          <div className={styles.kpiTop}>
            <span className={styles.kpiLabel}>{t('adminKpiApiCalls')}</span>
            <span className={clsx(styles.badge, styles.badgeMuted)}>
              {t('adminRangeDays', { days: overview.days })}
            </span>
          </div>
          <div className={styles.kpiValue}>{apiTotal}</div>
          <div className={styles.kpiSub}>
            {t('adminKpiApiCallsSub', {
              ai: activity.totals.nvidiaChat + activity.totals.nvidiaParse,
              zlib: activity.totals.zlibraryReq,
            })}
          </div>
        </div>
      </div>

      <TrendChartCard
        series={activity.series}
        metric={metric}
        onMetricChange={onMetricChange}
      />

      <div className={styles.breakdownGrid}>
        <div className={styles.panelCard}>
          <h2 className={styles.panelTitle}>{t('adminPublishBreakdownTitle')}</h2>
          <div className={styles.breakdownList}>
            {pubKinds.map((kind) => {
              const count = publications.byKind[kind] ?? 0
              return (
                <div key={kind} className={styles.breakdownRow}>
                  <div className={styles.breakdownLabelRow}>
                    <span>{t(KIND_BADGE_MAP[kind])}</span>
                    <span className={styles.breakdownVal}>{count}</span>
                  </div>
                  <div className={styles.quotaTrack}>
                    <div
                      className={styles.quotaFill}
                      style={{ width: pctWidth(count, Math.max(1, publications.total)) }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
          <div className={styles.statList}>
            <div className={styles.statItem}>
              <span>{t('publishVisibilityPublic')}</span>
              <span className={styles.statItemVal}>{publications.publicCount}</span>
            </div>
            <div className={styles.statItem}>
              <span>{t('publishVisibilityPasscode')}</span>
              <span className={styles.statItemVal}>{publications.passcodeCount}</span>
            </div>
            <div className={styles.statItem}>
              <span>{t('publishBadgeExpired')}</span>
              <span className={styles.statItemVal}>{publications.expired}</span>
            </div>
          </div>
        </div>

        <div className={styles.panelCard}>
          <h2 className={styles.panelTitle}>{t('adminReportBreakdownTitle')}</h2>
          <div className={styles.statList}>
            <div className={styles.statItem}>
              <span>{t('adminReportDirect')}</span>
              <span className={styles.statItemVal}>{reports.directDeliveries}</span>
            </div>
            <div className={styles.statItem}>
              <span>{t('adminReportAutoSync')}</span>
              <span className={styles.statItemVal}>{reports.syncDeliveries}</span>
            </div>
            <div className={styles.statItem}>
              <span>{t('adminReportAuthors')}</span>
              <span className={styles.statItemVal}>{reports.uniqueAuthors}</span>
            </div>
            <div className={styles.statItem}>
              <span>{t('adminReportReaders')}</span>
              <span className={styles.statItemVal}>{reports.uniqueReaders}</span>
            </div>
            <div className={styles.statItem}>
              <span>{t('adminReportWindowShares')}</span>
              <span className={styles.statItemVal}>{activity.totals.reportShare}</span>
            </div>
          </div>
        </div>

        <div className={styles.panelCard}>
          <h2 className={styles.panelTitle}>{t('adminSystemBreakdownTitle')}</h2>
          <div className={styles.statList}>
            <div className={styles.statItem}>
              <span>{t('adminEnvAdminsStat')}</span>
              <span className={styles.statItemVal}>{accounts.envAdminCount}</span>
            </div>
            <div className={styles.statItem}>
              <span>{t('adminPendingChallengesStat')}</span>
              <span className={styles.statItemVal}>{accounts.pendingChallenges}</span>
            </div>
            <div className={styles.statItem}>
              <span>{t('adminWindowRegistrationsStat')}</span>
              <span className={styles.statItemVal}>{activity.totals.loginRegister}</span>
            </div>
            <div className={styles.statItem}>
              <span>{t('adminWindowLoginsStat')}</span>
              <span className={styles.statItemVal}>{activity.totals.loginSuccess}</span>
            </div>
            <div className={styles.statItem}>
              <span>{t('adminZlibraryAccountsStat')}</span>
              <span className={styles.statItemVal}>
                {zlibrary.configured
                  ? zlibrary.truncated
                    ? `${zlibrary.boundAccounts}+`
                    : zlibrary.boundAccounts
                  : '—'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

function TrendChartCard({
  series,
  metric,
  onMetricChange,
}: {
  series: AdminSeriesPoint[]
  metric: ChartMetricKey
  onMetricChange: (next: ChartMetricKey) => void
}) {
  const t = useTranslate()
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)

  const chart = useMemo(() => {
    const width = 680
    const height = 210
    const padLeft = 36
    const padRight = 14
    const padTop = 16
    const padBottom = 26
    const plotW = width - padLeft - padRight
    const plotH = height - padTop - padBottom

    const values = series.map((pt) => pt[metric] ?? 0)
    const maxRaw = Math.max(0, ...values)
    const maxVal = maxRaw <= 4 ? 4 : Math.ceil(maxRaw * 1.15)
    const n = Math.max(1, series.length)
    const stepX = n > 1 ? plotW / (n - 1) : 0

    const points = series.map((pt, i) => {
      const x = n > 1 ? padLeft + i * stepX : padLeft + plotW / 2
      const val = pt[metric] ?? 0
      const y = padTop + plotH - (val / maxVal) * plotH
      return { x, y, val, day: pt.day, point: pt }
    })

    const linePath = points
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' ')
    const areaPath = points.length
      ? `${linePath} L${points[points.length - 1].x.toFixed(1)},${(padTop + plotH).toFixed(1)} L${points[0].x.toFixed(1)},${(padTop + plotH).toFixed(1)} Z`
      : ''

    const yTicks = [0, 0.5, 1].map((ratio) => ({
      value: Math.round(maxVal * ratio),
      y: padTop + plotH - ratio * plotH,
    }))

    return { width, height, padLeft, padRight, padTop, plotW, plotH, points, linePath, areaPath, yTicks }
  }, [series, metric])

  const activeIdx =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < chart.points.length
      ? hoveredIdx
      : chart.points.length - 1
  const activePoint = chart.points[activeIdx]
  const totalInRange = chart.points.reduce((sum, item) => sum + item.val, 0)
  const metricLabel = METRIC_OPTIONS.find((opt) => opt.key === metric)?.label ?? 'adminMetricDau'

  return (
    <div className={styles.panelCard}>
      <div className={styles.panelHead}>
        <h2 className={styles.panelTitle}>{t('adminTrendTitle')}</h2>
        <div className={styles.metricPills}>
          {METRIC_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              className={clsx(styles.metricPill, metric === opt.key && styles.metricPillActive)}
              onClick={() => onMetricChange(opt.key)}
            >
              {t(opt.label)}
            </button>
          ))}
        </div>
      </div>

      {activePoint ? (
        <div className={styles.chartReadout}>
          <span>
            {activePoint.day} · {t(metricLabel)}:{' '}
            <span className={styles.chartReadoutValue}>{activePoint.val}</span>
          </span>
          <span>
            {t('adminTrendTotal', { total: totalInRange })}
          </span>
        </div>
      ) : null}

      <svg
        viewBox={`0 0 ${chart.width} ${chart.height}`}
        className={styles.chartSvg}
        role="img"
        aria-label={t('adminTrendTitle')}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <defs>
          <linearGradient id="adminChartArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {chart.yTicks.map((tick) => (
          <g key={tick.y}>
            <line
              x1={chart.padLeft}
              x2={chart.width - chart.padRight}
              y1={tick.y}
              y2={tick.y}
              stroke="var(--border)"
              strokeDasharray="3 3"
            />
            <text
              x={chart.padLeft - 6}
              y={tick.y + 4}
              textAnchor="end"
              fontSize="11"
              fill="var(--text-mut)"
            >
              {tick.value}
            </text>
          </g>
        ))}

        {chart.areaPath ? <path d={chart.areaPath} fill="url(#adminChartArea)" /> : null}
        {chart.linePath ? (
          <path
            d={chart.linePath}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : null}

        {chart.points.map((pt, i) => {
          const isActive = i === activeIdx
          const showLabel =
            i === 0 ||
            i === chart.points.length - 1 ||
            (chart.points.length <= 14 ? i % 2 === 0 : i % 5 === 0)
          const hitWidth =
            chart.points.length > 1 ? chart.plotW / (chart.points.length - 1) : chart.plotW
          return (
            <g key={pt.day}>
              {isActive ? (
                <line
                  x1={pt.x}
                  x2={pt.x}
                  y1={chart.padTop}
                  y2={chart.padTop + chart.plotH}
                  stroke="var(--accent-border)"
                  strokeWidth="1"
                />
              ) : null}
              <circle
                cx={pt.x}
                cy={pt.y}
                r={isActive ? 4.5 : 2.5}
                fill={isActive ? 'var(--accent)' : 'var(--bg-surface)'}
                stroke="var(--accent)"
                strokeWidth="2"
              />
              {showLabel ? (
                <text
                  x={pt.x}
                  y={chart.height - 6}
                  textAnchor="middle"
                  fontSize="10.5"
                  fill="var(--text-mut)"
                >
                  {pt.day.slice(5)}
                </text>
              ) : null}
              <rect
                x={pt.x - hitWidth / 2}
                y={chart.padTop}
                width={hitWidth}
                height={chart.plotH + 16}
                fill="transparent"
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => setHoveredIdx(i)}
                onClick={() => setHoveredIdx(i)}
              />
            </g>
          )
        })}
      </svg>
    </div>
  )
}

function PaginationBar({
  offset,
  limit,
  total,
  disabled,
  onPageChange,
}: {
  offset: number
  limit: number
  total: number
  disabled: boolean
  onPageChange: (nextOffset: number) => void
}) {
  const t = useTranslate()
  if (total <= limit) {
    return null
  }
  const page = Math.floor(offset / limit) + 1
  const totalPages = Math.max(1, Math.ceil(total / limit))
  return (
    <div className={styles.pagination}>
      <span>{t('adminPageInfo', { page, totalPages, total })}</span>
      <div className={styles.paginationBtns}>
        <Button
          size="s"
          variant="outlined"
          disabled={disabled || offset <= 0}
          onClick={() => onPageChange(Math.max(0, offset - limit))}
        >
          {t('adminPrevPage')}
        </Button>
        <Button
          size="s"
          variant="outlined"
          disabled={disabled || offset + limit >= total}
          onClick={() => onPageChange(offset + limit)}
        >
          {t('adminNextPage')}
        </Button>
      </div>
    </div>
  )
}
