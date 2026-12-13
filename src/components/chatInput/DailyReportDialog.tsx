import { useEffect, useState } from 'react'
import type { DailyReport } from '../../../proxy/history/report-page.mjs'
import { useTranslate } from '../../i18n/index.js'
import { loadDailyReport } from '../../services/chat/dailyReport.js'
import { useChatStore } from '../../services/chat/store.js'
import {
  publishReport,
  reportEndpoint,
  setReportAccount,
  useReportAccount,
  type ReportAccount,
} from '../../services/reportSharing.js'
import { formatDate } from '../../utils/format.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { ReportInbox, ReportPermissions, ReportSignIn, useReportRequest } from './ReportAccount.js'
import { ReportRecord } from './ReportRecord.js'
import styles from './DailyReportDialog.module.css'

const views = ['reportMine', 'reportInbox', 'reportPermissions'] as const

export function DailyReportDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslate()
  const [view, setView] = useState<(typeof views)[number]>('reportMine')
  const account = useReportAccount((state) => state.account)

  return (
    <Modal
      title={t('reportTitle')}
      closable
      onClose={onClose}
      className={styles.dialog}
      mainClassName={styles.body}
    >
      {reportEndpoint && (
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
              </button>
            ))}
          </nav>
          {account && (
            <Button size="s" variant="outlined" onClick={() => setReportAccount(null)}>
              {t('reportSignOut')}
            </Button>
          )}
        </div>
      )}
      <section className={styles.panel} aria-label={t('reportMine')} hidden={view !== 'reportMine'}>
        <LocalDailyReport active={view === 'reportMine'} account={account} />
      </section>
      {view !== 'reportMine' && (
        <section className={styles.panel} aria-label={t(view)}>
          {account ? (
            view === 'reportInbox' ? (
              <ReportInbox token={account.token} />
            ) : (
              <ReportPermissions account={account} />
            )
          ) : (
            <>
              <p>{t(view === 'reportInbox' ? 'reportInboxHint' : 'reportSignInPermissions')}</p>
              <ReportSignIn onSignIn={setReportAccount} />
            </>
          )}
        </section>
      )}
    </Modal>
  )
}

function LocalDailyReport({ active, account }: { active: boolean; account: ReportAccount | null }) {
  const t = useTranslate()
  const today = formatDate(new Date()) ?? ''
  const [day, setDay] = useState(today)
  const [retry, setRetry] = useState(0)
  const [report, setReport] = useState<DailyReport | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [excluded, setExcluded] = useState<Set<number>>(new Set())
  const [publishedBy, setPublishedBy] = useState<string | null>(null)
  const { run, busy, error, setError } = useReportRequest()
  const ready = useChatStore((s) => s.ready && !s.importingHistory)

  useEffect(() => {
    const controller = new AbortController()
    setReport(null)
    setReadFailed(false)
    setPublishedBy(null)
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
  const published = account !== null && account.id === publishedBy

  async function publish() {
    if (!account || !selected.length || busy) {
      return
    }
    const result = await run(async (signal) => {
      await publishReport({ day, entries: selected }, account.token, signal)
      return true
    })
    if (result) {
      setPublishedBy(account.id)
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
                    setPublishedBy(null)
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
          {reportEndpoint ? (
            <>
              <p>{t('reportPublishHint')}</p>
              {account ? (
                <Button
                  size="m"
                  disabled={busy || !selected.length || published}
                  onClick={() => void publish()}
                >
                  {t(busy ? 'reportPublishing' : 'reportPublish')}
                </Button>
              ) : (
                active && <ReportSignIn onSignIn={setReportAccount} />
              )}
              {published && <p role="status">{t('reportPublished')}</p>}
              {error && <p role="alert">{t(error)}</p>}
            </>
          ) : (
            <p>{t('reportUnconfigured')}</p>
          )}
        </>
      )}
    </>
  )
}
