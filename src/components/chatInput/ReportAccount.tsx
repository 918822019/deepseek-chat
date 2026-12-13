import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { CloudHistoryError, isHistoryKey } from '../../services/cloudHistory.js'
import {
  isRecipientId,
  readSharedReport,
  reportGrants,
  reportInbox,
  signInToReports,
  type InboxPage,
  type ReportAccount,
} from '../../services/reportSharing.js'
import { copyText } from '../../utils/clipboard.js'
import type { DailyReport } from '../../../proxy/history/report-page.mjs'
import { Button } from '../base/Button.js'
import { ReportRecord } from './ReportRecord.js'
import styles from './DailyReportDialog.module.css'

export function useReportRequest() {
  const request = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<TranslationKey | null>(null)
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
          setError(failure instanceof CloudHistoryError ? failure.key : 'reportOperationFailed')
        }
      } finally {
        if (request.current === controller) {
          request.current = null
          setBusy(false)
        }
      }
      return undefined
    },
    []
  )
  return { run, busy, error, setError }
}

export function ReportSignIn({ onSignIn }: { onSignIn: (account: ReportAccount) => void }) {
  const t = useTranslate()
  const [key, setKey] = useState('')
  const { run, busy, error, setError } = useReportRequest()

  async function signIn() {
    if (!isHistoryKey(key)) {
      setError('cloudHistoryInvalidKey')
      return
    }
    const account = await run((signal) => signInToReports(key, signal))
    if (account) {
      onSignIn(account)
    }
  }

  return (
    <form
      className={styles.sharing}
      onSubmit={(event) => {
        event.preventDefault()
        void signIn()
      }}
    >
      <label className={styles.field}>
        {t('reportLookupKey')}
        <input
          type="password"
          autoComplete="off"
          value={key}
          disabled={busy}
          onChange={(event) => {
            setKey(event.target.value.trim())
            setError(null)
          }}
        />
      </label>
      <Button size="m" type="submit" disabled={!key || busy}>
        {t(busy ? 'reportSigningIn' : 'reportSignIn')}
      </Button>
      {error && <p role="alert">{t(error)}</p>}
    </form>
  )
}

export function ReportPermissions({ account }: { account: ReportAccount }) {
  const t = useTranslate()
  const [readers, setReaders] = useState<string[] | null>(null)
  const [reader, setReader] = useState('')
  const [copyStatus, setCopyStatus] = useState<TranslationKey | null>(null)
  const { run, busy, error, setError } = useReportRequest()
  const { id, token } = account

  const refresh = useCallback(async () => {
    const readers = await run((signal) => reportGrants(token, signal))
    if (readers) {
      setReaders(readers)
    }
  }, [run, token])
  useEffect(() => {
    void refresh()
  }, [refresh])

  async function update(action: 'add' | 'remove', value: string) {
    if (!isRecipientId(value) || value === id) {
      setError('reportInvalidReader')
      return
    }
    const readers = await run((signal) => reportGrants(token, signal, action, value))
    if (readers) {
      setReaders(readers)
      if (action === 'add') {
        setReader('')
      }
    }
  }

  return (
    <>
      <div className={styles.result}>
        <label className={styles.field}>
          {t('reportMyRecipientId')}
          <input readOnly value={id} onFocus={(event) => event.currentTarget.select()} />
        </label>
        <Button
          size="s"
          variant="outlined"
          onClick={async () =>
            setCopyStatus((await copyText(id)) ? 'reportIdCopied' : 'reportIdCopyManually')
          }
        >
          {t('reportCopyId')}
        </Button>
        {copyStatus && <p role="status">{t(copyStatus)}</p>}
      </div>
      <form
        className={styles.sharing}
        onSubmit={(event) => {
          event.preventDefault()
          void update('add', reader)
        }}
      >
        <p>{t('reportGrantHint')}</p>
        <label className={styles.field}>
          {t('reportRecipient')}
          <input
            value={reader}
            disabled={busy || !readers}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setReader(event.target.value.trim().toLowerCase())
              setError(null)
            }}
          />
        </label>
        <Button size="m" type="submit" disabled={!reader || busy || !readers}>
          {t('reportGrant')}
        </Button>
      </form>
      {readers?.length ? (
        <ul className={styles.reportList}>
          {readers.map((value) => (
            <li className={styles.listRow} key={value}>
              <code>{value}</code>
              <Button
                size="s"
                variant="outlined"
                disabled={busy}
                onClick={() => void update('remove', value)}
              >
                {t('reportRevoke')}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        readers && <p>{t('reportNoReaders')}</p>
      )}
      {busy && <p role="status">{t('reportAccountLoading')}</p>}
      {error && <p role="alert">{t(error)}</p>}
      {error && !readers && (
        <Button size="s" variant="outlined" onClick={() => void refresh()}>
          {t('retry')}
        </Button>
      )}
    </>
  )
}

export function ReportInbox({ token }: { token: string }) {
  const t = useTranslate()
  const [page, setPage] = useState<InboxPage | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const { run, busy, error } = useReportRequest()
  const refresh = useCallback(
    async (before?: number) => {
      const page = await run((signal) => reportInbox(token, signal, before))
      if (page) {
        setPage(page)
      }
    },
    [run, token]
  )
  useEffect(() => {
    void refresh()
  }, [refresh])

  if (selected) {
    return (
      <SharedReport
        id={selected}
        token={token}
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
        <p>{t('reportInboxHint')}</p>
        <Button size="s" variant="outlined" disabled={busy} onClick={() => void refresh()}>
          {t('reportRefresh')}
        </Button>
      </div>
      {busy && <p role="status">{t('reportAccountLoading')}</p>}
      {error && <p role="alert">{t(error)}</p>}
      {page?.reports.length ? (
        <ul className={styles.reportList}>
          {page.reports.map(({ id, day, author, published }) => (
            <li key={id}>
              <button
                type="button"
                className={styles.inboxItem}
                disabled={busy}
                onClick={() => setSelected(id)}
              >
                <time dateTime={day}>{day}</time>
                <span>
                  {t('reportFromAuthor')} <code>{author}</code>
                </span>
                <span>
                  {t('reportPublishedAt', { time: new Date(published).toLocaleString() })}
                </span>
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

function SharedReport({ id, token, onBack }: { id: string; token: string; onBack: () => void }) {
  const t = useTranslate()
  const [report, setReport] = useState<DailyReport | null>(null)
  const { run, busy, error } = useReportRequest()
  const refresh = useCallback(async () => {
    const report = await run((signal) => readSharedReport(id, token, signal))
    if (report) {
      setReport(report)
    }
  }, [id, run, token])
  useEffect(() => {
    void refresh()
  }, [refresh])

  return (
    <>
      <div className={styles.listRow}>
        <Button size="s" variant="outlined" onClick={onBack}>
          {t('reportBackInbox')}
        </Button>
        {report && <time dateTime={report.day}>{report.day}</time>}
      </div>
      {busy && <p role="status">{t('reportAccountLoading')}</p>}
      {error && (
        <div role="alert">
          {t(error)}{' '}
          <Button size="s" variant="outlined" onClick={() => void refresh()}>
            {t('retry')}
          </Button>
        </div>
      )}
      {report?.entries.map((entry, index) => (
        <ReportRecord key={index} entry={entry} />
      ))}
    </>
  )
}
