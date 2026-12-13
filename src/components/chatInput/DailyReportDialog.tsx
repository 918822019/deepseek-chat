import { useCallback, useEffect, useState } from 'react'
import type { DailyReport } from '../../../proxy/history/report-page.mjs'
import { useTranslate } from '../../i18n/index.js'
import { loadDailyReport } from '../../services/chat/dailyReport.js'
import { useChatStore } from '../../services/chat/store.js'
import {
  getDailyReportMe,
  ReportServiceError,
  searchReportUser,
  shareDailyReport,
  type AutoSyncRecipient,
  type ReportProfile,
  type SearchedReportUser,
} from '../../services/reportSharing.js'
import { copyText } from '../../utils/clipboard.js'
import { formatDate } from '../../utils/format.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import {
  formatReportUserLabel,
  ReportAutoSyncPanel,
  ReportInbox,
  useReportRequest,
} from './ReportAccount.js'
import { ReportRecord } from './ReportRecord.js'
import styles from './DailyReportDialog.module.css'

const views = ['reportMine', 'reportInbox', 'reportAutoSync'] as const

type MeLoadState =
  | { status: 'loading' }
  | { status: 'auth' }
  | { status: 'unavailable' }
  | { status: 'ready'; profile: ReportProfile; autoSyncRecipients: AutoSyncRecipient[] }

export function DailyReportDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslate()
  const [view, setView] = useState<(typeof views)[number]>('reportMine')
  const [meState, setMeState] = useState<MeLoadState>({ status: 'loading' })
  const [meRetry, setMeRetry] = useState(0)
  const [copiedId, setCopiedId] = useState(false)

  const reloadMe = useCallback(() => {
    setMeRetry((count) => count + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setMeState({ status: 'loading' })
    void getDailyReportMe(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setMeState({
            status: 'ready',
            profile: res.profile,
            autoSyncRecipients: res.autoSyncRecipients,
          })
        }
      })
      .catch((failure) => {
        if (controller.signal.aborted) {
          return
        }
        if (failure instanceof ReportServiceError && failure.code === 'auth') {
          setMeState({ status: 'auth' })
        } else {
          setMeState({ status: 'unavailable' })
        }
      })
    return () => controller.abort()
  }, [meRetry])

  const updateRecipients = useCallback((next: AutoSyncRecipient[]) => {
    setMeState((prev) =>
      prev.status === 'ready' ? { ...prev, autoSyncRecipients: next } : prev
    )
  }, [])

  const updateProfile = useCallback((profile: ReportProfile) => {
    setMeState((prev) => (prev.status === 'ready' ? { ...prev, profile } : prev))
  }, [])

  const syncCount = meState.status === 'ready' ? meState.autoSyncRecipients.length : 0

  return (
    <Modal
      title={t('reportTitle')}
      closable
      onClose={onClose}
      className={styles.dialog}
      mainClassName={styles.body}
    >
      <div className={styles.toolbar}>
        <nav className={styles.tabs} aria-label={t('reportTitle')}>
          {views.map((name) => (
            <button
              type="button"
              key={name}
              aria-pressed={view === name}
              onClick={() => setView(name)}
            >
              {t(name)}
              {name === 'reportAutoSync' && syncCount > 0 ? ` (${syncCount})` : ''}
            </button>
          ))}
        </nav>
        {meState.status === 'ready' && (
          <div className={styles.identityBadge}>
            <span>{t('reportMyShareId')}:</span>
            <code>{meState.profile.shareId}</code>
            <Button
              size="s"
              variant="outlined"
              onClick={async () => {
                if (await copyText(meState.profile.shareId)) {
                  setCopiedId(true)
                  setTimeout(() => setCopiedId(false), 1800)
                }
              }}
            >
              {t(copiedId ? 'reportIdCopied' : 'reportCopyId')}
            </Button>
          </div>
        )}
      </div>

      <section className={styles.panel} aria-label={t('reportMine')} hidden={view !== 'reportMine'}>
        <LocalDailyReport
          meState={meState}
          onRetryMe={reloadMe}
          onRecipientsChange={updateRecipients}
        />
      </section>

      {view !== 'reportMine' && (
        <section className={styles.panel} aria-label={t(view)}>
          {meState.status === 'loading' ? (
            <p role="status">{t('reportAccountLoading')}</p>
          ) : meState.status === 'auth' ? (
            <p className={styles.statusError} role="alert">{t('reportAuthRequired')}</p>
          ) : meState.status === 'unavailable' ? (
            <div role="alert">
              {t('reportServiceUnavailable')}{' '}
              <Button size="s" variant="outlined" onClick={reloadMe}>
                {t('retry')}
              </Button>
            </div>
          ) : view === 'reportInbox' ? (
            <ReportInbox />
          ) : (
            <ReportAutoSyncPanel
              profile={meState.profile}
              recipients={meState.autoSyncRecipients}
              onProfileChange={updateProfile}
              onRecipientsChange={updateRecipients}
            />
          )}
        </section>
      )}
    </Modal>
  )
}

function LocalDailyReport({
  meState,
  onRetryMe,
  onRecipientsChange,
}: {
  meState: MeLoadState
  onRetryMe: () => void
  onRecipientsChange: (recipients: AutoSyncRecipient[]) => void
}) {
  const t = useTranslate()
  const today = formatDate(new Date()) ?? ''
  const [day, setDay] = useState(today)
  const [retry, setRetry] = useState(0)
  const [report, setReport] = useState<DailyReport | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [excluded, setExcluded] = useState<Set<number>>(new Set())

  const [query, setQuery] = useState('')
  const [searchResult, setSearchResult] = useState<
    null | { found: false } | { found: true; user: SearchedReportUser }
  >(null)
  const [enableAutoSync, setEnableAutoSync] = useState(false)
  const [actionKind, setActionKind] = useState<'search' | 'share' | 'syncAll' | null>(null)
  const [shareMessage, setShareMessage] = useState<string | null>(null)

  const { run, busy, error, setError } = useReportRequest()
  const ready = useChatStore((s) => s.ready && !s.importingHistory)

  useEffect(() => {
    const controller = new AbortController()
    setReport(null)
    setReadFailed(false)
    setShareMessage(null)
    setError(null)
    setExcluded(new Set())
    if (day && ready) {
      void loadDailyReport(day, controller.signal)
        .then((snapshot) => {
          if (!controller.signal.aborted) {
            setReport(snapshot)
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setReadFailed(true)
          }
        })
    }
    return () => controller.abort()
  }, [day, ready, retry, setError])

  const entries = ready && report?.day === day ? report.entries : []
  const selected = entries.filter((_, index) => !excluded.has(index))
  const autoSyncRecipients = meState.status === 'ready' ? meState.autoSyncRecipients : []

  const foundUser = searchResult?.found ? searchResult.user : null
  const foundAlreadySynced =
    Boolean(foundUser) &&
    (Boolean(foundUser?.autoSyncEnabled) ||
      autoSyncRecipients.some((item) => item.shareId === foundUser?.shareId))

  async function searchRecipient() {
    const trimmed = query.trim()
    if (!trimmed || busy) {
      return
    }
    setShareMessage(null)
    setActionKind('search')
    const res = await run((signal) => searchReportUser(trimmed, signal))
    setActionKind(null)
    if (res) {
      setSearchResult(res)
      setEnableAutoSync(false)
    }
  }

  async function shareToFoundUser() {
    if (!foundUser || foundUser.isSelf || !selected.length || busy) {
      return
    }
    setShareMessage(null)
    setActionKind('share')
    const wantSync = !foundAlreadySynced && enableAutoSync
    const res = await run((signal) =>
      shareDailyReport(
        {
          report: { day, entries: selected },
          recipientShareId: foundUser.shareId,
          enableAutoSync: wantSync,
        },
        signal
      )
    )
    setActionKind(null)
    if (res) {
      onRecipientsChange(res.autoSyncRecipients)
      if (wantSync) {
        setSearchResult({
          found: true,
          user: { ...foundUser, autoSyncEnabled: true },
        })
        setEnableAutoSync(false)
      }
      setShareMessage(
        t('reportSharedTo', {
          name: formatReportUserLabel(foundUser.displayName, foundUser.shareId, t),
        })
      )
    }
  }

  async function syncAllRecipients() {
    if (!autoSyncRecipients.length || !selected.length || busy) {
      return
    }
    setShareMessage(null)
    setActionKind('syncAll')
    const res = await run((signal) =>
      shareDailyReport(
        {
          report: { day, entries: selected },
          syncToAll: true,
        },
        signal
      )
    )
    setActionKind(null)
    if (res) {
      onRecipientsChange(res.autoSyncRecipients)
      setShareMessage(t('reportSyncedAll', { count: res.deliveredCount }))
    }
  }

  return (
    <>
      <label className={styles.field}>
        {t('reportDate')}
        <input
          type="date"
          value={day}
          max={today}
          disabled={busy}
          onChange={(e) => setDay(e.target.value)}
        />
      </label>
      {readFailed ? (
        <div role="alert">
          {t('reportReadFailed')}{' '}
          <Button size="s" variant="outlined" onClick={() => setRetry((attempt) => attempt + 1)}>
            {t('retry')}
          </Button>
        </div>
      ) : !report || report.day !== day ? (
        <p role="status">{day && t('reportLoading')}</p>
      ) : !entries.length ? (
        <p role="status">{t('reportEmpty')}</p>
      ) : (
        <>
          <fieldset className={styles.records}>
            <legend>{t('reportChoose')}</legend>
            {entries.map((entry, index) => (
              <ReportRecord
                key={index}
                entry={entry}
                selection={{
                  checked: !excluded.has(index),
                  disabled: busy,
                  onChange: () => {
                    setShareMessage(null)
                    setError(null)
                    setExcluded((previous) => {
                      const next = new Set(previous)
                      if (next.has(index)) {
                        next.delete(index)
                      } else {
                        next.add(index)
                      }
                      return next
                    })
                  },
                }}
              />
            ))}
          </fieldset>

          {meState.status === 'loading' ? (
            <p role="status">{t('reportAccountLoading')}</p>
          ) : meState.status === 'auth' ? (
            <p className={styles.statusError} role="alert">{t('reportAuthRequired')}</p>
          ) : meState.status === 'unavailable' ? (
            <div role="alert">
              {t('reportServiceUnavailable')}{' '}
              <Button size="s" variant="outlined" onClick={onRetryMe}>
                {t('retry')}
              </Button>
            </div>
          ) : (
            <>
              <form
                className={styles.sharing}
                onSubmit={(event) => {
                  event.preventDefault()
                  void searchRecipient()
                }}
              >
                <label className={styles.field} htmlFor="report-recipient-search">
                  {t('reportSearchLabel')}
                </label>
                <div className={styles.searchRow}>
                  <input
                    id="report-recipient-search"
                    value={query}
                    disabled={busy}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t('reportSearchPlaceholder')}
                    onChange={(event) => {
                      setQuery(event.target.value)
                      setSearchResult(null)
                      setShareMessage(null)
                      setError(null)
                    }}
                  />
                  <Button size="m" type="submit" disabled={!query.trim() || busy}>
                    {t(busy && actionKind === 'search' ? 'reportSearching' : 'reportSearchBtn')}
                  </Button>
                </div>

                {searchResult && !searchResult.found && (
                  <p className={styles.muted}>{t('reportSearchNotFound')}</p>
                )}
                {foundUser?.isSelf && (
                  <p className={styles.muted}>{t('reportSearchSelf')}</p>
                )}
                {foundUser && !foundUser.isSelf && (
                  <>
                    <div className={styles.userCard}>
                      <div className={styles.userAvatar}>
                        {(foundUser.displayName || foundUser.shareId).slice(0, 1).toUpperCase()}
                      </div>
                      <div className={styles.userMeta}>
                        <span className={styles.userName}>
                          {formatReportUserLabel(foundUser.displayName, foundUser.shareId, t)}
                        </span>
                        <span className={styles.userSub}>ID: {foundUser.shareId}</span>
                      </div>
                      {foundAlreadySynced && (
                        <span className={styles.tag}>{t('reportAutoSyncActiveTag')}</span>
                      )}
                    </div>
                    {!foundAlreadySynced && (
                      <label className={styles.syncOption}>
                        <input
                          type="checkbox"
                          checked={enableAutoSync}
                          disabled={busy}
                          onChange={(event) => setEnableAutoSync(event.target.checked)}
                        />
                        <span>{t('reportEnableAutoSync')}</span>
                      </label>
                    )}
                    <Button
                      size="m"
                      disabled={busy || !selected.length}
                      onClick={() => void shareToFoundUser()}
                    >
                      {t(busy && actionKind === 'share' ? 'reportSharingNow' : 'reportShareNow')}
                    </Button>
                  </>
                )}

                {shareMessage && <p className={styles.statusOk} role="status">{shareMessage}</p>}
                {error && <p className={styles.statusError} role="alert">{error}</p>}
              </form>

              {autoSyncRecipients.length > 0 && (
                <div className={styles.quickSync}>
                  <p className={styles.muted}>
                    {t('reportAutoSyncListTitle')}：
                    {autoSyncRecipients
                      .map((item) =>
                        `${formatReportUserLabel(item.displayName, item.shareId, t)} (${item.shareId})`
                      )
                      .join('、')}
                  </p>
                  <Button
                    size="m"
                    variant="outlined"
                    disabled={busy || !selected.length}
                    onClick={() => void syncAllRecipients()}
                  >
                    {t(busy && actionKind === 'syncAll' ? 'reportSyncingAll' : 'reportSyncAllBtn', {
                      count: autoSyncRecipients.length,
                    })}
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </>
  )
}
