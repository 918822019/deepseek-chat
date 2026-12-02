import { useEffect, useId, useRef, useState } from 'react'
import type { DailyReport, ReportEntry } from '../../../proxy/history/report-page.mjs'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { loadDailyReport } from '../../services/chat/dailyReport.js'
import { useChatStore } from '../../services/chat/store.js'
import { CloudHistoryError, isHistoryKey } from '../../services/cloudHistory.js'
import { isRecipientId, publishReport, reportEndpoint } from '../../services/reportSharing.js'
import { copyText } from '../../utils/clipboard.js'
import { formatDate } from '../../utils/format.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import styles from './DailyReportDialog.module.css'

function RecordPreview({
  entry,
  checked,
  disabled,
  onChange,
}: {
  entry: ReportEntry
  checked: boolean
  disabled: boolean
  onChange: () => void
}) {
  const t = useTranslate()
  const id = useId()
  const title =
    entry.title || entry.question.split(/\r?\n/).find((line) => line.trim()) || t('reportPractice')
  return (
    <div className={styles.record}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-labelledby={id}
        onChange={onChange}
      />
      <details>
        <summary id={id}>
          <time>{entry.time}</time> {title.length > 72 ? title.slice(0, 72) + '…' : title}
          {entry.kind === 'paper' && (
            <strong>{entry.score ? t('reportScore', entry.score) : t('reportUngraded')}</strong>
          )}
        </summary>
        <p>{entry.question}</p>
        {entry.turns.map((turn, index) => (
          <div className={styles.turn} key={index}>
            <time>{turn.time}</time>
            {turn.learner && (
              <p>
                <b>{t('reportLearner')}</b>　{turn.learner}
              </p>
            )}
            {turn.tutor && (
              <p>
                <b>{t(turn.action === 'bank-answer' ? 'examCoachSource' : 'reportTutor')}</b>　{turn.tutor}
              </p>
            )}
          </div>
        ))}
      </details>
    </div>
  )
}

export function DailyReportDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslate()
  const today = formatDate(new Date()) ?? ''
  const [day, setDay] = useState(today)
  const [retry, setRetry] = useState(0)
  const [report, setReport] = useState<DailyReport | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [excluded, setExcluded] = useState<Set<number>>(new Set())
  const [recipient, setRecipient] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [url, setUrl] = useState('')
  const [status, setStatus] = useState<TranslationKey | null>(null)
  const sending = useRef<AbortController | null>(null)
  const ready = useChatStore((s) => s.ready && !s.importingHistory)

  useEffect(() => {
    const controller = new AbortController()
    setReport(null)
    setReadFailed(false)
    setUrl('')
    setStatus(null)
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
    return () => {
      controller.abort()
      sending.current?.abort()
    }
  }, [day, ready, retry])

  const entries = ready && report?.day === day ? report.entries : []
  const selected = entries.filter((_, i) => !excluded.has(i))
  const canPublish = Boolean(
    reportEndpoint && selected.length && isRecipientId(recipient) && isHistoryKey(token)
  )
  function changed() {
    setUrl('')
    setStatus(null)
  }
  async function publish() {
    if (!canPublish || sending.current) {
      return
    }
    const controller = new AbortController()
    sending.current = controller
    setBusy(true)
    changed()
    try {
      const link = await publishReport(
        { day, entries: selected },
        recipient,
        token,
        controller.signal
      )
      if (!controller.signal.aborted) {
        setToken('')
        setUrl(link)
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setStatus(error instanceof CloudHistoryError ? error.key : 'reportPublishFailed')
      }
    } finally {
      sending.current = null
      setBusy(false)
    }
  }

  return (
    <Modal
      title={t('reportTitle')}
      closable
      onClose={onClose}
      className={styles.dialog}
      mainClassName={styles.body}
    >
      <div className={styles.dateRow}>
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
        {reportEndpoint && (
          <a href={reportEndpoint + '/account'} target="_blank" rel="noreferrer">
            {t('reportAccount')}
          </a>
        )}
      </div>
      {readFailed ? (
        <div role="alert">
          {t('reportReadFailed')}{' '}
          <Button size="s" variant="outlined" onClick={() => setRetry(retry + 1)}>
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
            {entries.map((entry, i) => (
              <RecordPreview
                key={i}
                entry={entry}
                checked={!excluded.has(i)}
                disabled={busy}
                onChange={() => {
                  changed()
                  setExcluded((previous) => {
                    const next = new Set(previous)
                    if (next.has(i)) {
                      next.delete(i)
                    } else {
                      next.add(i)
                    }
                    return next
                  })
                }}
              />
            ))}
          </fieldset>
          {reportEndpoint ? (
            <form
              className={styles.sharing}
              onSubmit={(e) => {
                e.preventDefault()
                void publish()
              }}
            >
              <label className={styles.field}>
                {t('reportRecipient')}
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={recipient}
                  disabled={busy}
                  onChange={(e) => {
                    changed()
                    setRecipient(e.target.value.trim().toLowerCase())
                  }}
                />
              </label>
              <p>{t('reportRecipientHint')}</p>
              <label className={styles.field}>
                {t('reportSenderKey')}
                <input
                  type="password"
                  autoComplete="off"
                  value={token}
                  disabled={busy}
                  onChange={(e) => {
                    changed()
                    setToken(e.target.value.trim())
                  }}
                />
              </label>
              <Button size="m" type="submit" disabled={!canPublish || busy}>
                {t(busy ? 'reportPublishing' : 'reportPublish')}
              </Button>
            </form>
          ) : (
            <p>{t('reportUnconfigured')}</p>
          )}
        </>
      )}
      {url && (
        <div className={styles.result}>
          <label className={styles.field}>
            {t('reportLink')}
            <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          </label>
          <Button
            size="m"
            variant="outlined"
            onClick={async () =>
              setStatus((await copyText(url)) ? 'reportCopied' : 'reportCopyManually')
            }
          >
            {t('reportCopy')}
          </Button>
        </div>
      )}
      {status && <p role="status">{t(status)}</p>}
    </Modal>
  )
}
