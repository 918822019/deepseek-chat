import { useEffect, useId, useState } from 'react'
import { prepareChatRestart } from '../../services/chat/store.js'
import { useTaskStore } from '../../services/tasks/store.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  desktopProxySettings,
  restartDesktopProxy,
  supportsDesktopProxy,
  supportsDesktopProxyRestart,
  type DesktopProxySettings,
} from '../../services/desktopProxy.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'

export function DesktopProxyDisclosure() {
  const t = useTranslate()
  return supportsDesktopProxy() ? (
    <details>
      <summary className={styles.label}>{t('desktopProxy')}</summary>
      <DesktopProxyField />
    </details>
  ) : null
}

export function DesktopProxyField() {
  const t = useTranslate()
  const descriptionId = useId()
  const [settings, setSettings] = useState<DesktopProxySettings | null>(null)
  const [address, setAddress] = useState('')
  const [saving, setSaving] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [error, setError] = useState<TranslationKey | null>(null)
  const restartSupported = supportsDesktopProxyRestart()
  const pending = settings !== null && settings.address !== settings.active
  const locked = saving || restarting

  useEffect(() => {
    let mounted = true
    void desktopProxySettings().then(
      (value) => {
        if (!mounted) {
          return
        }
        setSettings(value)
        setAddress(value.address)
      },
      () => {
        if (mounted) {
          setError('desktopProxyStorage')
        }
      }
    )
    return () => {
      mounted = false
    }
  }, [])

  const canSave = settings !== null && !locked && address.trim() !== settings.address
  const save = async () => {
    if (!canSave) {
      return
    }
    setSaving(true)
    setError(null)
    try {
      const value = await desktopProxySettings(address)
      setSettings(value)
      setAddress(value.address)
    } catch (failure) {
      setError(
        failure instanceof Error && failure.message === 'invalid'
          ? 'desktopProxyInvalid'
          : 'desktopProxyStorage'
      )
    } finally {
      setSaving(false)
    }
  }

  const restart = async () => {
    if (!settings || !pending || locked || canSave) {
      return
    }
    setRestarting(true)
    setError(null)
    const taskRunning = () => {
      const { runs, live } = useTaskStore.getState()
      return runs.some((run) => run.status === 'running' || live[run.id]?.phase === 'saving')
    }
    try {
      if (taskRunning() || !(await prepareChatRestart()) || taskRunning()) {
        setError('desktopProxyRestartBusy')
        setRestarting(false)
        return
      }
      await restartDesktopProxy(settings.address)
    } catch {
      setError('desktopProxyRestartFailed')
      setRestarting(false)
      try {
        setSettings(await desktopProxySettings())
      } catch {
        // Keep the saved address visible if reading the native settings also fails.
      }
    }
  }

  return (
    <div className={styles.cell}>
      <label className={styles.connectionField}>
        <span className={styles.label}>{t('desktopProxyAddress')}</span>
        <input
          type="text"
          inputMode="url"
          placeholder="http://127.0.0.1:7890"
          autoComplete="off"
          spellCheck={false}
          maxLength={320}
          value={address}
          aria-describedby={descriptionId}
          aria-invalid={error === 'desktopProxyInvalid'}
          disabled={!settings || locked}
          onChange={(event) => {
            setAddress(event.target.value)
            setError(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void save()
            }
          }}
        />
      </label>
      <p id={descriptionId} className={styles.description}>
        {t('desktopProxyDescription')}
      </p>
      {error && (
        <p role="alert" className={styles.error}>
          {t(error)}
        </p>
      )}
      {pending && (
        <p role="status" className={styles.description}>
          {t(
            restarting
              ? 'desktopProxyRestarting'
              : restartSupported
                ? 'desktopProxyRestartReady'
                : 'desktopProxyRestart'
          )}
        </p>
      )}
      <div className={styles.providerSelectors}>
        <Button size="m" variant="outlined" disabled={!canSave} onClick={() => void save()}>
          {t('desktopProxySave')}
        </Button>
        {pending && restartSupported && (
          <Button size="m" disabled={locked || canSave} onClick={() => void restart()}>
            {t('desktopProxyRestartNow')}
          </Button>
        )}
      </div>
    </div>
  )
}
