import clsx from 'clsx'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useReportAccount } from '../../services/reportSharing.js'
import {
  formatByteSize,
  getPublicationDetail,
  isPublicationExpired,
  openPublishDialog,
  refreshPublications,
  RemotePublishError,
  resolvePublishTarget,
  revokePublication,
  usePublishStore,
  type PublishedItem,
  type PublishKind,
} from '../../services/remotePublish.js'
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconPanelLeftOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { PublishBackendSettings, PublishHistoryAuth } from './PublishBackendPanel.js'
import { makeShareQrDataUrl } from './PublishDialog.js'
import styles from './Publish.module.css'

const kindTabs: Array<{ value: PublishKind | ''; label: TranslationKey }> = [
  { value: '', label: 'publishKindAll' },
  { value: 'task', label: 'publishKindTask' },
  { value: 'chat', label: 'publishKindChat' },
  { value: 'notes', label: 'publishKindNotes' },
  { value: 'book', label: 'publishKindBook' },
]

const kindBadgeMap: Record<PublishKind, TranslationKey> = {
  task: 'publishKindTask',
  chat: 'publishKindChat',
  notes: 'publishKindNotes',
  book: 'publishKindBook',
}

export function PublishCenter({ onBack }: { onBack?: () => void }) {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const items = usePublishStore((s) => s.items)
  const loading = usePublishStore((s) => s.loading)
  const error = usePublishStore((s) => s.error)
  const config = usePublishStore((s) => s.config)
  const ownHistoryToken = usePublishStore((s) => s.historyToken)
  const reportToken = useReportAccount((s) => s.account?.token ?? '')
  const target = resolvePublishTarget(config)
  const needsHistoryAuth = target.requiresHistoryKey && !ownHistoryToken && !reportToken

  const [kindFilter, setKindFilter] = useState<PublishKind | ''>('')
  const [query, setQuery] = useState('')
  const [showSettings, setShowSettings] = useState(false)
  const [confirmSlug, setConfirmSlug] = useState<string | null>(null)
  const [busySlugs, setBusySlugs] = useState<string[]>([])
  const [qrItem, setQrItem] = useState<PublishedItem | null>(null)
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

  const load = useCallback(() => {
    if (needsHistoryAuth || target.invalidCustomUrl) {
      return
    }
    const { controller, release } = trackController()
    void refreshPublications(controller.signal)
      .catch(() => undefined)
      .finally(release)
  }, [needsHistoryAuth, target.invalidCustomUrl, trackController])

  useEffect(() => {
    if (needsHistoryAuth || target.invalidCustomUrl) {
      return undefined
    }
    const timer = window.setTimeout(load, config.customBaseUrl ? 350 : 0)
    return () => window.clearTimeout(timer)
  }, [load, config.mode, config.customBaseUrl, needsHistoryAuth, target.invalidCustomUrl])

  const visible = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase()
    return items.filter((item) => {
      if (kindFilter && item.kind !== kindFilter) {
        return false
      }
      if (!keyword) {
        return true
      }
      return [item.title, item.summary, item.slug].some((value) =>
        value.toLocaleLowerCase().includes(keyword)
      )
    })
  }, [items, kindFilter, query])

  const qrDataUrl = useMemo(() => (qrItem ? makeShareQrDataUrl(qrItem.url) : ''), [qrItem])

  const setSlugBusy = (slug: string, busy: boolean) => {
    if (!mountedRef.current) {
      return
    }
    setBusySlugs((prev) => {
      if (busy) {
        return prev.includes(slug) ? prev : [...prev, slug]
      }
      return prev.filter((item) => item !== slug)
    })
  }

  const handleEdit = async (item: PublishedItem) => {
    if (busySlugs.includes(item.slug)) {
      return
    }
    const { controller, release } = trackController()
    setSlugBusy(item.slug, true)
    try {
      const detail = await getPublicationDetail(item.slug, controller.signal)
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      openPublishDialog({
        kind: detail.kind,
        title: detail.title,
        summary: detail.summary,
        content: detail.content,
        sourceRef: detail.sourceRef,
        editing: detail,
      })
    } catch (failure) {
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      showToast({
        key: 'publishLoadDetailFailed',
        type: 'error',
      })
      if (failure instanceof RemotePublishError && failure.needsAuth) {
        load()
      }
    } finally {
      release()
      setSlugBusy(item.slug, false)
    }
  }

  const handleRevoke = async (slug: string) => {
    if (busySlugs.includes(slug)) {
      return
    }
    const { controller, release } = trackController()
    setSlugBusy(slug, true)
    try {
      await revokePublication(slug, controller.signal)
      if (!mountedRef.current || controller.signal.aborted) {
        return
      }
      setConfirmSlug((current) => (current === slug ? null : current))
      setQrItem((current) => (current?.slug === slug ? null : current))
      showToast({ key: 'publishRevoked' })
    } catch {
      if (mountedRef.current && !controller.signal.aborted) {
        showToast({ key: 'reportOperationFailed', type: 'error' })
      }
    } finally {
      release()
      setSlugBusy(slug, false)
    }
  }

  const handleCopy = async (url: string) => {
    showToast({ key: (await copyText(url)) ? 'publishLinkCopied' : 'copyFailed' })
  }

  return (
    <section className={styles.stage} aria-label={t('publishCenterTitle')}>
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
            <h1 className={styles.stageHeadTitle}>{t('publishCenterTitle')}</h1>
            <p className={styles.stageHeadSub}>{t('publishCenterSubtitle')}</p>
          </div>
        </div>
        <div className={styles.stageHeadActions}>
          <Button
            size="s"
            variant="outlined"
            onClick={() => setShowSettings((value) => !value)}
          >
            {t('publishBackendConfig')}
          </Button>
          <Button
            size="s"
            variant="outlined"
            disabled={loading || needsHistoryAuth || target.invalidCustomUrl}
            onClick={load}
          >
            {t('publishRefresh')}
          </Button>
          <Button
            size="s"
            onClick={() =>
              openPublishDialog({
                kind: 'notes',
                title: '',
                content: '',
              })
            }
          >
            + {t('publishNewCustom')}
          </Button>
        </div>
      </header>

      <div className={styles.filterBar}>
        <div className={styles.filterLeft}>
          {kindTabs.map((tab) => (
            <button
              key={tab.value || 'all'}
              type="button"
              className={clsx(styles.catBtn, kindFilter === tab.value && styles.catBtnActive)}
              aria-pressed={kindFilter === tab.value}
              onClick={() => setKindFilter(tab.value)}
            >
              {t(tab.label)}
            </button>
          ))}
        </div>
        <input
          type="search"
          className={styles.filterSearch}
          aria-label={t('publishSearchPlaceholder')}
          placeholder={t('publishSearchPlaceholder')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      <div className={styles.stageBody}>
        {showSettings ? <PublishBackendSettings /> : null}
        <PublishHistoryAuth onSignedIn={load} />

        {error ? (
          <div className={styles.errorText} role="alert" style={{ marginBottom: 14 }}>
            {error}
          </div>
        ) : null}

        {loading && !items.length ? (
          <div className={styles.empty} role="status">
            <TaskIcon name="globe" size={30} />
            <p>{t('publishLoading')}</p>
          </div>
        ) : !visible.length ? (
          <div className={styles.empty}>
            <TaskIcon name="globe" size={32} />
            <h3>{t(items.length ? 'publishNoMatch' : 'publishEmpty')}</h3>
            {items.length ? (
              <button
                type="button"
                className={styles.linkBtn}
                onClick={() => {
                  setKindFilter('')
                  setQuery('')
                }}
              >
                {t('publishResetFilters')}
              </button>
            ) : (
              <p>{t('publishEmptyHint')}</p>
            )}
          </div>
        ) : (
          <div className={styles.cardGrid}>
            {visible.map((item) => {
              const expired = isPublicationExpired(item)
              const isBusy = busySlugs.includes(item.slug)
              const confirming = confirmSlug === item.slug
              return (
                <article key={item.slug} className={styles.card}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                    <div className={styles.cardTop}>
                      <div className={styles.badgeRow}>
                        <span className={styles.badge}>{t(kindBadgeMap[item.kind])}</span>
                        <span
                          className={clsx(
                            styles.badge,
                            item.visibility === 'passcode' ? styles.badgeWarn : styles.badgeOk
                          )}
                        >
                          {t(
                            item.visibility === 'passcode'
                              ? 'publishBadgePasscode'
                              : 'publishBadgePublic'
                          )}
                        </span>
                        {expired ? (
                          <span className={clsx(styles.badge, styles.badgeErr)}>
                            {t('publishBadgeExpired')}
                          </span>
                        ) : null}
                      </div>
                      <span className={clsx(styles.badge, styles.badgeMuted)}>
                        {formatByteSize(item.size)}
                      </span>
                    </div>
                    <h2 className={styles.cardTitle}>{item.title}</h2>
                    {item.summary ? <p className={styles.cardSummary}>{item.summary}</p> : null}
                    <div className={styles.cardUrlRow}>
                      <a
                        className={styles.cardUrlText}
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {item.url}
                      </a>
                    </div>
                    <div className={styles.cardMeta}>
                      <span>{t('publishViews', { count: item.views })}</span>
                      <span>
                        {t('publishUpdatedAt', {
                          time: new Date(item.updatedAt).toLocaleString(),
                        })}
                      </span>
                      <span>
                        {item.expiresAt
                          ? t('publishExpiresAt', {
                              time: new Date(item.expiresAt).toLocaleDateString(),
                            })
                          : t('publishBadgePermanent')}
                      </span>
                    </div>
                  </div>
                  <div className={styles.cardActions}>
                    <button
                      type="button"
                      className={styles.actionBtn}
                      disabled={isBusy}
                      onClick={() => void handleCopy(item.url)}
                    >
                      {t('publishCopyLink')}
                    </button>
                    <button
                      type="button"
                      className={styles.actionBtn}
                      disabled={isBusy}
                      onClick={() => window.open(item.url, '_blank', 'noopener,noreferrer')}
                    >
                      <TaskIcon name="external" size={13} />
                      {t('publishOpenPage')}
                    </button>
                    <button
                      type="button"
                      className={styles.actionBtn}
                      disabled={isBusy}
                      onClick={() => setQrItem(item)}
                    >
                      {t('publishQrBtn')}
                    </button>
                    <button
                      type="button"
                      className={styles.actionBtn}
                      disabled={isBusy}
                      onClick={() => void handleEdit(item)}
                    >
                      {t('publishEditBtn')}
                    </button>
                    {confirming ? (
                      <>
                        <button
                          type="button"
                          className={clsx(styles.actionBtn, styles.actionDanger)}
                          disabled={isBusy}
                          onClick={() => void handleRevoke(item.slug)}
                        >
                          {t(isBusy ? 'publishRevoking' : 'publishRevokeConfirm')}
                        </button>
                        <button
                          type="button"
                          className={styles.actionBtn}
                          disabled={isBusy}
                          onClick={() => setConfirmSlug(null)}
                        >
                          {t('cancel')}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className={clsx(styles.actionBtn, styles.actionDanger)}
                        disabled={isBusy}
                        onClick={() => setConfirmSlug(item.slug)}
                      >
                        {t('publishRevokeBtn')}
                      </button>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>

      {qrItem ? (
        <Modal title={qrItem.title} closable onClose={() => setQrItem(null)}>
          <div className={styles.qrWrap}>
            {qrDataUrl ? (
              <img className={styles.qrImage} src={qrDataUrl} alt={t('publishQrAlt')} />
            ) : (
              <span className={styles.hint}>{t('publishQrUnavailable')}</span>
            )}
            <span className={styles.statusUrl}>{qrItem.url}</span>
            <div className={styles.buttonRow}>
              <Button size="s" onClick={() => void handleCopy(qrItem.url)}>
                {t('publishCopyLink')}
              </Button>
              <Button
                size="s"
                variant="outlined"
                onClick={() => window.open(qrItem.url, '_blank', 'noopener,noreferrer')}
              >
                {t('publishOpenPage')}
              </Button>
            </div>
          </div>
        </Modal>
      ) : null}
    </section>
  )
}
