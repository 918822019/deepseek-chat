import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  CloudHistoryError,
  cloudRevision,
  downloadCloudHistory,
  isHistoryKey,
  saveCloudHistory,
  type HistoryKind,
} from '../../services/cloudHistory.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'

export function CloudHistory({ disabled }: { disabled: boolean }) {
  const t = useTranslate()
  const [token, setToken] = useState('')
  const [kind, setKind] = useState<HistoryKind>('chats')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState<string | null>(null)
  const [status, setStatus] = useState<TranslationKey | null>(null)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  function reset() {
    setRevision(null)
    setStatus(null)
  }

  async function act(action: 'save' | 'download') {
    if (active.current || disabled || !isHistoryKey(token)) {
      return
    }
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setStatus(null)
    try {
      if (action === 'download') {
        setRevision(null)
        await downloadCloudHistory(kind, token, controller.signal)
        if (!controller.signal.aborted) {
          setStatus('cloudHistoryDownloaded')
        }
      } else {
        if (revision === null) {
          const current = await cloudRevision(kind, token, controller.signal)
          if (current !== null) {
            if (!controller.signal.aborted) {
              setRevision(current)
            }
            return
          }
        }
        await saveCloudHistory(kind, token, revision, controller.signal)
        if (!controller.signal.aborted) {
          setRevision(null)
          setStatus('cloudHistorySaved')
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setRevision(null)
        setStatus(error instanceof CloudHistoryError ? error.key : 'cloudHistoryFailed')
      }
    } finally {
      active.current = null
      if (!controller.signal.aborted) {
        setBusy(false)
      }
    }
  }

  const locked = disabled || busy
  return (
    <section className={styles.cell} aria-label={t('cloudHistoryTitle')}>
      <div className={styles.label}>{t('cloudHistoryTitle')}</div>
      <label className={styles.connectionField}>
        {t('cloudHistoryKey')}
        <input
          type="password"
          value={token}
          autoComplete="off"
          spellCheck={false}
          disabled={locked}
          onChange={(event) => {
            reset()
            setToken(event.target.value.trim())
          }}
        />
      </label>
      <label className={styles.connectionField}>
        {t('cloudHistoryKind')}
        <select
          className={styles.modelSelect}
          value={kind}
          disabled={locked}
          onChange={(event) => {
            reset()
            setKind(event.target.value === 'tasks' ? 'tasks' : 'chats')
          }}
        >
          <option value="chats">{t('cloudHistoryChats')}</option>
          <option value="tasks">{t('cloudHistoryTasks')}</option>
        </select>
      </label>
      <div className={styles.description}>
        {t(kind === 'chats' ? 'cloudHistoryChatDetails' : 'cloudHistoryTaskDetails')}
      </div>
      <div className={styles.providerRoute}>
        <Button
          size="m"
          variant="outlined"
          disabled={locked || !isHistoryKey(token)}
          onClick={() => void act('save')}
        >
          {t(revision ? 'cloudHistoryReplace' : 'cloudHistorySave')}
        </Button>
        {revision ? (
          <Button size="m" variant="outlined" disabled={locked} onClick={reset}>
            {t('cancel')}
          </Button>
        ) : (
          <Button
            size="m"
            variant="outlined"
            disabled={locked || !isHistoryKey(token)}
            onClick={() => void act('download')}
          >
            {t('cloudHistoryDownload')}
          </Button>
        )}
      </div>
      <div className={styles.description} role="status">
        {busy
          ? t('cloudHistoryWorking')
          : revision
            ? t('cloudHistoryReplaceNotice')
            : status
              ? t(status)
              : null}
      </div>
    </section>
  )
}
