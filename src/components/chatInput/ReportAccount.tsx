import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  fetchReceivedReport,
  fetchReportInbox,
  ReportServiceError,
  searchReportUser,
  updateAutoSyncRecipient,
  updateDailyReportProfile,
  type AutoSyncRecipient,
  type ReceivedInboxPage,
  type ReceivedReportDetail,
  type ReportProfile,
  type SearchedReportUser,
} from '../../services/reportSharing.js'
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import { ReportRecord } from './ReportRecord.js'
import styles from './DailyReportDialog.module.css'

export function formatReportUserLabel(
  displayName: string,
  shareId: string,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string
) {
  return displayName.trim() || t('reportDefaultUser', { id: shareId })
}

export function useReportRequest() {
  const t = useTranslate()
  const request = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(
    () => () => {
      request.current?.abort()
      request.current = null
    },
    []
  )

  const run = useCallback(
    async <T,>(operation: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> => {
      if (request.current) {
        return undefined
      }
      const controller = new AbortController()
      request.current = controller
      setBusy(true)
      setError(null)
      try {
        const value = await operation(controller.signal)
        if (!controller.signal.aborted) {
          return value
        }
      } catch (failure) {
        if (!controller.signal.aborted) {
          if (failure instanceof ReportServiceError) {
            if (failure.code === 'auth') {
              setError(t('reportAuthRequired'))
            } else if (failure.code === 'too-large') {
              setError(t('reportTooLarge'))
            } else if (failure.code === 'rate-limit') {
              setError(t('reportRateLimited'))
            } else if (failure.code === 'unavailable') {
              setError(t('reportServiceUnavailable'))
            } else {
              setError(failure.message || t('reportOperationFailed'))
            }
          } else {
            setError(t('reportOperationFailed'))
          }
        }
      } finally {
        if (request.current === controller) {
          request.current = null
          setBusy(false)
        }
      }
      return undefined
    },
    [t]
  )

  return { run, busy, error, setError }
}

export function ReportAutoSyncPanel({
  profile,
  recipients,
  onProfileChange,
  onRecipientsChange,
}: {
  profile: ReportProfile
  recipients: AutoSyncRecipient[]
  onProfileChange: (profile: ReportProfile) => void
  onRecipientsChange: (recipients: AutoSyncRecipient[]) => void
}) {
  const t = useTranslate()
  const [displayName, setDisplayName] = useState(profile.displayName)
  const [profileSaved, setProfileSaved] = useState(false)
  const [copyStatus, setCopyStatus] = useState<TranslationKey | null>(null)
  const [query, setQuery] = useState('')
  const [searchResult, setSearchResult] = useState<
    null | { found: false } | { found: true; user: SearchedReportUser }
  >(null)
  const { run, busy, error, setError } = useReportRequest()

  useEffect(() => {
    setDisplayName(profile.displayName)
  }, [profile.displayName])

  async function saveProfile() {
    setProfileSaved(false)
    const next = await run((signal) => updateDailyReportProfile(displayName, signal))
    if (next) {
      onProfileChange(next)
      setProfileSaved(true)
    }
  }

  async function searchUser() {
    const trimmed = query.trim()
    if (!trimmed) {
      return
    }
    setProfileSaved(false)
    const result = await run((signal) => searchReportUser(trimmed, signal))
    if (result) {
      setSearchResult(result)
    }
  }

  async function updateRecipient(action: 'add' | 'remove', shareId: string) {
    const next = await run((signal) => updateAutoSyncRecipient(action, shareId, signal))
    if (next) {
      onRecipientsChange(next)
      if (action === 'add' && searchResult?.found && searchResult.user.shareId === shareId) {
        setSearchResult({
          found: true,
          user: { ...searchResult.user, autoSyncEnabled: true },
        })
      }
    }
  }

  const alreadyAdded =
    searchResult?.found &&
    recipients.some((item) => item.shareId === searchResult.user.shareId)

  return (
    <>
      <div className={styles.result}>
        <strong>{t('reportMyCardTitle')}</strong>
        <p className={styles.muted}>{t('reportMyCardHint')}</p>
        <div className={styles.listRow}>
          <div className={styles.identityBadge}>
            <span>{t('reportMyShareId')}</span>
            <code>{profile.shareId}</code>
          </div>
          <Button
            size="s"
            variant="outlined"
            onClick={async () =>
              setCopyStatus((await copyText(profile.shareId)) ? 'reportIdCopied' : 'reportIdCopyManually')
            }
          >
            {t('reportCopyId')}
          </Button>
        </div>
        {copyStatus && <p className={styles.statusOk} role="status">{t(copyStatus)}</p>}
        <form
          className={styles.searchRow}
          onSubmit={(event) => {
            event.preventDefault()
            void saveProfile()
          }}
        >
          <label className={styles.field} style={{ flex: 1 }}>
            {t('reportNickname')}
            <input
              value={displayName}
              maxLength={24}
              disabled={busy}
              placeholder={t('reportNicknamePlaceholder')}
              onChange={(event) => {
                setDisplayName(event.target.value)
                setProfileSaved(false)
                setError(null)
              }}
            />
          </label>
          <Button size="m" type="submit" disabled={busy} style={{ alignSelf: 'end' }}>
            {t(busy ? 'reportSavingNickname' : 'reportSaveNickname')}
          </Button>
        </form>
        {profileSaved && <p className={styles.statusOk} role="status">{t('reportNicknameSaved')}</p>}
      </div>

      <div className={styles.sharing}>
        <strong>{t('reportAutoSyncListTitle')}</strong>
        <p className={styles.muted}>{t('reportAutoSyncManageHint')}</p>
        <form
          className={styles.searchRow}
          onSubmit={(event) => {
            event.preventDefault()
            void searchUser()
          }}
        >
          <input
            value={query}
            disabled={busy}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('reportSearchPlaceholder')}
            aria-label={t('reportSearchLabel')}
            onChange={(event) => {
              setQuery(event.target.value)
              setSearchResult(null)
              setError(null)
            }}
          />
          <Button size="m" type="submit" disabled={!query.trim() || busy}>
            {t(busy ? 'reportSearching' : 'reportSearchBtn')}
          </Button>
        </form>

        {searchResult && !searchResult.found && (
          <p className={styles.muted}>{t('reportSearchNotFound')}</p>
        )}
        {searchResult?.found && searchResult.user.isSelf && (
          <p className={styles.muted}>{t('reportSearchSelf')}</p>
        )}
        {searchResult?.found && !searchResult.user.isSelf && (
          <div className={styles.userCard}>
            <div className={styles.userAvatar}>
              {(searchResult.user.displayName || searchResult.user.shareId).slice(0, 1).toUpperCase()}
            </div>
            <div className={styles.userMeta}>
              <span className={styles.userName}>
                {formatReportUserLabel(searchResult.user.displayName, searchResult.user.shareId, t)}
              </span>
              <span className={styles.userSub}>ID: {searchResult.user.shareId}</span>
            </div>
            {alreadyAdded || searchResult.user.autoSyncEnabled ? (
              <span className={styles.tag}>{t('reportAutoSyncActiveTag')}</span>
            ) : (
              <Button
                size="s"
                disabled={busy}
                onClick={() => void updateRecipient('add', searchResult.user.shareId)}
              >
                {t(busy ? 'reportAddingAutoSync' : 'reportAddAutoSync')}
              </Button>
            )}
          </div>
        )}

        {recipients.length ? (
          <ul className={styles.reportList}>
            {recipients.map((item) => (
              <li className={styles.userCard} key={item.shareId}>
                <div className={styles.userAvatar}>
                  {(item.displayName || item.shareId).slice(0, 1).toUpperCase()}
                </div>
                <div className={styles.userMeta}>
                  <span className={styles.userName}>
                    {formatReportUserLabel(item.displayName, item.shareId, t)}
                  </span>
                  <span className={styles.userSub}>ID: {item.shareId}</span>
                </div>
                <Button
                  size="s"
                  variant="outlined"
                  disabled={busy}
                  onClick={() => void updateRecipient('remove', item.shareId)}
                >
                  {t('reportRemoveAutoSync')}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.muted}>{t('reportNoAutoSync')}</p>
        )}

        {error && <p className={styles.statusError} role="alert">{error}</p>}
      </div>
    </>
  )
}

export function ReportInbox() {
  const t = useTranslate()
  const [page, setPage] = useState<ReceivedInboxPage | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const { run, busy, error } = useReportRequest()

  const refresh = useCallback(
    async (before?: number) => {
      const nextPage = await run((signal) => fetchReportInbox(signal, before))
      if (nextPage) {
        setPage(nextPage)
      }
    },
    [run]
  )

  useEffect(() => {
    void refresh()
  }, [refresh])

  if (selected) {
    return (
      <SharedReport
        id={selected}
        onBack={() => {
          setSelected(null)
          void refresh()
        }}
      />
    )
  }

  return (
    <>
      <div className={styles.listRow}>
        <p className={styles.muted}>{t('reportInboxHint')}</p>
        <Button size="s" variant="outlined" disabled={busy} onClick={() => void refresh()}>
          {t('reportRefresh')}
        </Button>
      </div>
      {busy && <p role="status">{t('reportAccountLoading')}</p>}
      {error && <p className={styles.statusError} role="alert">{error}</p>}
      {page?.reports.length ? (
        <ul className={styles.reportList}>
          {page.reports.map(({ id, day, authorShareId, authorName, kind, sharedAt }) => (
            <li key={id}>
              <button
                type="button"
                className={styles.inboxItem}
                disabled={busy}
                onClick={() => setSelected(id)}
              >
                <div className={styles.listRow}>
                  <time dateTime={day}>{day}</time>
                  <span className={styles.tag}>
                    {t(kind === 'sync' ? 'reportKindSync' : 'reportKindDirect')}
                  </span>
                </div>
                <span>
                  {t('reportFromUser', {
                    name: formatReportUserLabel(authorName, authorShareId, t),
                  })}{' '}
                  <code>{authorShareId}</code>
                </span>
                <span>{t('reportPublishedAt', { time: new Date(sharedAt).toLocaleString() })}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        page && <p role="status">{t('reportInboxEmpty')}</p>
      )}
      {page?.next && (
        <Button
          size="s"
          variant="outlined"
          disabled={busy}
          onClick={() => void refresh(page.next ?? undefined)}
        >
          {t('reportEarlier')}
        </Button>
      )}
    </>
  )
}

function SharedReport({ id, onBack }: { id: string; onBack: () => void }) {
  const t = useTranslate()
  const [detail, setDetail] = useState<ReceivedReportDetail | null>(null)
  const { run, busy, error } = useReportRequest()

  const refresh = useCallback(async () => {
    const res = await run((signal) => fetchReceivedReport(id, signal))
    if (res) {
      setDetail(res)
    }
  }, [id, run])

  useEffect(() => {
    void refresh()
  }, [refresh])

  return (
    <>
      <div className={styles.listRow}>
        <Button size="s" variant="outlined" onClick={onBack}>
          {t('reportBackInbox')}
        </Button>
        {detail && (
          <span>
            <time dateTime={detail.report.day}>{detail.report.day}</time>{' '}
            <span className={styles.muted}>
              · {formatReportUserLabel(detail.authorName, detail.authorShareId, t)} (
              {detail.authorShareId})
            </span>
          </span>
        )}
      </div>
      {busy && <p role="status">{t('reportAccountLoading')}</p>}
      {error && (
        <div role="alert">
          {error}{' '}
          <Button size="s" variant="outlined" onClick={() => void refresh()}>
            {t('retry')}
          </Button>
        </div>
      )}
      {detail?.report.entries.map((entry, index) => (
        <ReportRecord key={index} entry={entry} />
      ))}
    </>
  )
}
