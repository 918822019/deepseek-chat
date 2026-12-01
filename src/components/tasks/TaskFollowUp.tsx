import { useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { usePlugins } from '../../services/plugins.js'
import { researchCatalog } from '../../services/researchTools.js'
import { useSettings } from '../../services/settings.js'
import type { TaskThread } from '../../services/tasks/history.js'
import { canRetryTask, followUpTask, stopTask } from '../../services/tasks/store.js'
import { ensureApiKey, openSettings } from '../settings/settingsDialogState.js'
import { TaskIcon } from './TaskIcon.js'
import { ModelPicker } from '../settings/ModelPicker.js'
import styles from './TaskDetail.module.css'

export function TaskFollowUp({
  thread,
  version,
  busy,
  runningId,
  onStarted,
}: {
  thread: TaskThread
  version: number
  busy: boolean
  runningId?: string
  onStarted: () => void
}) {
  const t = useTranslate()
  const key = 'desktop-workspace:task-reply:' + thread.id
  const [text, setText] = useState(() => {
    try {
      return (localStorage.getItem(key) ?? '').slice(0, 4000)
    } catch {
      return ''
    }
  })
  const [research, setResearch] = useState(false)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<TranslationKey | null>(null)
  const configs = usePlugins((state) => state.configs)
  const available = researchCatalog(configs).length > 0
  const keyLoading = useSettings((s) => s.modelKeyLoading)
  const input = useRef<HTMLTextAreaElement>(null)
  const update = (value: string) => {
    setText(value)
    try {
      if (value) {
        localStorage.setItem(key, value)
      } else {
        localStorage.removeItem(key)
      }
    } catch {
      // The current draft can still be sent when browser storage is unavailable.
    }
  }
  const send = async (retry = false) => {
    if (busy || pending || keyLoading || (!retry && !text.trim())) {
      return
    }
    const { provider, providerBaseUrl, providerModel } = useSettings.getState()
    if (provider === 'custom' && (!providerBaseUrl.trim() || !providerModel.trim())) {
      openSettings('connection')
      return
    }
    if (!ensureApiKey()) {
      return
    }
    setPending(true)
    setMessage(null)
    try {
      const outcome = await followUpTask(
        thread.id,
        retry ? undefined : { objective: text, research: research && available }
      )
      if (outcome === 'started') {
        if (!retry) {
          update('')
        }
        onStarted()
        input.current?.focus({ preventScroll: true })
      } else {
        setMessage(outcome === 'busy' ? 'taskFollowUpBusy' : 'taskFollowUpUnavailable')
      }
    } catch {
      setMessage('taskFollowUpUnavailable')
    } finally {
      setPending(false)
    }
  }
  return (
    <div className={styles.replyDock}>
      <form
        className={styles.replyForm}
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        {(version > 0 || canRetryTask(thread.latest)) && (
          <div className={styles.replyContext}>
            {version > 0 && (
              <span>
                <TaskIcon name="file" size={14} />
                {t('taskFollowingVersion', { count: version })}
              </span>
            )}
            {canRetryTask(thread.latest) && (
              <button
                type="button"
                className={styles.action}
                disabled={busy || pending || keyLoading}
                onClick={() => void send(true)}
              >
                <TaskIcon name="history" size={15} />
                {t('taskRetryRun')}
              </button>
            )}
          </div>
        )}
        <textarea
          ref={input}
          aria-label={t('taskFollowUpMessage')}
          rows={2}
          value={text}
          maxLength={4000}
          readOnly={pending}
          placeholder={t('taskFollowUpPlaceholder')}
          onChange={(event) => update(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              (event.ctrlKey || event.metaKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault()
              void send()
            }
          }}
        />
        <div className={styles.replyTools}>
          <label className={styles.searchSwitch}>
            <input
              type="checkbox"
              role="switch"
              checked={research && available}
              disabled={!available}
              onChange={(event) => setResearch(event.target.checked)}
            />
            {t('researchEnable')}
          </label>
          <ModelPicker className={styles.replyModel} />
          {runningId ? (
            <button
              type="button"
              className={styles.stop}
              aria-label={t('taskStop')}
              title={t('taskStop')}
              onClick={() => stopTask(runningId)}
            >
              <TaskIcon name="stop" size={18} />
            </button>
          ) : (
            <button
              type="submit"
              className={styles.send}
              disabled={busy || pending || keyLoading || !text.trim()}
              aria-label={t('taskSendFollowUp')}
              title={t('taskSendFollowUp')}
            >
              <TaskIcon name="send" size={19} />
            </button>
          )}
        </div>
        {message && (
          <p className={styles.replyError} role="status">
            {t(message)}
          </p>
        )}
      </form>
    </div>
  )
}
