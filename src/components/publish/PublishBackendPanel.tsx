import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { isHistoryKey } from '../../services/cloudHistory.js'
import { useReportAccount } from '../../services/reportSharing.js'
import {
  clearPublishHistorySession,
  RemotePublishError,
  resolvePublishTarget,
  setPublishConfig,
  signInHistoryPublish,
  usePublishStore,
  type PublishBackendMode,
} from '../../services/remotePublish.js'
import { Button } from '../base/Button.js'
import styles from './Publish.module.css'

export function PublishHistoryAuth({
  onSignedIn,
}: {
  onSignedIn?: () => void
}) {
  const t = useTranslate()
  const config = usePublishStore((s) => s.config)
  const ownToken = usePublishStore((s) => s.historyToken)
  const reportToken = useReportAccount((s) => s.account?.token ?? '')
  const signedIn = Boolean(ownToken || reportToken)
  const target = resolvePublishTarget(config)

  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [])

  if (!target.requiresHistoryKey) {
    return null
  }

  const handleSignIn = async () => {
    if (active.current) {
      return
    }
    const trimmed = key.trim()
    if (!isHistoryKey(trimmed)) {
      setError(t('publishHistoryInvalidKey'))
      return
    }
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError(null)
    try {
      await signInHistoryPublish(trimmed, controller.signal)
      if (!controller.signal.aborted) {
        setKey('')
        onSignedIn?.()
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(
          failure instanceof RemotePublishError ? failure.message : t('reportOperationFailed')
        )
      }
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }

  if (signedIn) {
    return (
      <div className={styles.statusBar}>
        <span>{t('publishHistorySignedIn')}</span>
        {ownToken ? (
          <button
            type="button"
            className={styles.linkBtn}
            onClick={() => clearPublishHistorySession()}
          >
            {t('publishHistorySignOut')}
          </button>
        ) : null}
      </div>
    )
  }

  return (
    <div className={styles.authCard}>
      <p className={styles.hint}>{t('publishHistorySignInHint')}</p>
      <label className={styles.field}>
        {t('publishHistoryKeyLabel')}
        <div className={styles.inlineRow}>
          <input
            type="password"
            className={styles.input}
            autoComplete="off"
            spellCheck={false}
            value={key}
            disabled={busy}
            onChange={(event) => {
              setKey(event.target.value.trim())
              setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void handleSignIn()
              }
            }}
          />
          <Button
            size="s"
            disabled={!key || busy || target.invalidCustomUrl}
            onClick={() => void handleSignIn()}
          >
            {t(busy ? 'publishHistorySigningIn' : 'publishHistorySignIn')}
          </Button>
        </div>
      </label>
      {error ? (
        <p className={styles.errorText} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function PublishBackendSettings({
  onChange,
}: {
  onChange?: () => void
}) {
  const t = useTranslate()
  const config = usePublishStore((s) => s.config)
  const target = resolvePublishTarget(config)

  return (
    <div className={styles.configBox}>
      <div className={styles.configRow}>
        <label className={styles.field}>
          {t('publishBackendModeLabel')}
          <select
            className={styles.select}
            value={config.mode}
            onChange={(event) => {
              const value = event.target.value as PublishBackendMode
              setPublishConfig({ mode: value })
              onChange?.()
            }}
          >
            <option value="auto">{t('publishBackendAuto')}</option>
            <option value="web">{t('publishBackendWeb')}</option>
            <option value="history">{t('publishBackendHistory')}</option>
          </select>
        </label>
        <label className={styles.field}>
          {t('publishBackendCustomUrl')}
          <input
            type="url"
            className={styles.input}
            placeholder={t('publishBackendCustomPlaceholder')}
            value={config.customBaseUrl}
            onChange={(event) => {
              setPublishConfig({ customBaseUrl: event.target.value })
              onChange?.()
            }}
          />
        </label>
      </div>
      {target.invalidCustomUrl ? (
        <p className={styles.errorText} role="alert">
          {t('publishBackendInvalidUrl')}
        </p>
      ) : null}
      <div className={styles.statusBar}>
        <span>{t('publishBackendCurrent')}</span>
        <span className={styles.statusUrl}>{target.apiBase}</span>
      </div>
      <p className={styles.hint}>{t('publishBackendHint')}</p>
    </div>
  )
}
