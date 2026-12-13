import { useEffect, useId, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { TaskRun } from '../../services/tasks/history.js'
import { openPublishDialog } from '../../services/remotePublish.js'
import { retrySave, taskMarkdown, useTaskStore } from '../../services/tasks/store.js'
import { openDocument } from '../../services/tasks/workspace.js'
import { copyText } from '../../utils/clipboard.js'
import { IconButton } from '../base/IconButton.js'
import { IconCopyOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import { TaskIcon } from './TaskIcon.js'
import styles from './TaskDetail.module.css'

export function TaskPreview({
  run,
  versions,
  selected,
  onVersion,
}: {
  run: TaskRun
  versions: TaskRun[]
  selected: string
  onVersion: (id: string) => void
}) {
  const t = useTranslate()
  const versionId = useId()
  return (
    <aside className={styles.previewPanel} aria-label={t('taskPreview')}>
      <div className={styles.previewHeader}>
        <h2>
          <TaskIcon name="file" size={17} />
          {t('taskPreviewTab')}
        </h2>
        {versions.length > 0 && (
          <div className={styles.versionPicker}>
            <label className={styles.visuallyHidden} htmlFor={versionId}>
              {t('taskPickVersion')}
            </label>
            <select id={versionId} value={selected} onChange={(e) => onVersion(e.target.value)}>
              <option value="">{t('taskLatestVersion')}</option>
              {versions.map((version, i) => (
                <option key={version.id} value={version.id}>
                  {t('taskVersionNumber', { count: i + 1 })}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <PreviewDocument key={run.id} run={run} />
    </aside>
  )
}

function PreviewDocument({ run }: { run: TaskRun }) {
  const t = useTranslate()
  const live = useTaskStore((s) => s.live[run.id])
  const [markdown, setMarkdown] = useState<string | null>()
  const [reload, setReload] = useState(0)
  const [retrying, setRetrying] = useState(false)

  useEffect(() => {
    if (!run.hasMarkdown) {
      return
    }
    let active = true
    void taskMarkdown(run.id).then(
      (text) => {
        if (active) {
          setMarkdown(text || null)
        }
      },
      () => {
        if (active) {
          setMarkdown(null)
        }
      }
    )
    return () => {
      active = false
    }
  }, [run.hasMarkdown, run.id, reload])

  const running = run.status === 'running'
  const saving = live?.phase === 'saving'
  const text = markdown || (running ? live?.text : undefined)
  const open = (reveal = false) => {
    void openDocument(run, reveal).catch(() => showToast({ key: 'taskOpenFailed', type: 'error' }))
  }

  return (
    <>
      {(run.hasMarkdown || run.document) && (
        <div className={styles.documentToolbar}>
          <span className={styles.documentName} title={run.document?.name || run.title}>
            {run.document?.name || run.title}
          </span>
          {markdown && (
            <>
              <IconButton
                icon={<IconCopyOutline16 />}
                tooltip={t('taskCopyMarkdown')}
                onClick={async () => {
                  showToast({ key: (await copyText(markdown)) ? 'copied' : 'copyFailed' })
                }}
              />
              <button
                type="button"
                className={styles.action}
                onClick={() =>
                  openPublishDialog({
                    kind: 'task',
                    title: (run.document?.name || run.title).replace(/\.md$/i, ''),
                    content: markdown,
                    sourceRef: 'task:' + run.id,
                  })
                }
              >
                <TaskIcon name="globe" size={14} />
                {t('publishAction')}
              </button>
            </>
          )}
          {run.document && (
            <>
              <IconButton
                icon={<TaskIcon name="folder" size={16} />}
                tooltip={t('taskShowInFolder')}
                onClick={() => open(true)}
              />
              <button type="button" className={styles.action} onClick={() => open()}>
                {t('taskOpenDocument')}
                <TaskIcon name="external" size={14} />
              </button>
            </>
          )}
          {run.status === 'unsaved' && !saving && (
            <button
              type="button"
              className={styles.action}
              disabled={retrying}
              onClick={() => {
                setRetrying(true)
                void retrySave(run.id).finally(() => setRetrying(false))
              }}
            >
              {t('taskRetrySave')}
            </button>
          )}
        </div>
      )}
      <div className={styles.previewScroll}>
        {text ? (
          <article className={styles.paper}>
            <Markdown content={text} cacheKey={run.id} loading={running} disableLink={running} />
          </article>
        ) : (
          <div className={styles.previewEmpty}>
            <TaskIcon name="file" size={29} />
            {run.hasMarkdown && markdown === null ? (
              <button
                type="button"
                className={styles.action}
                onClick={() => {
                  setMarkdown(undefined)
                  setReload((n) => n + 1)
                }}
              >
                {t('taskReloadPreview')}
              </button>
            ) : (
              <p role={running || run.hasMarkdown ? 'status' : undefined}>
                {t(
                  run.hasMarkdown
                    ? 'taskLoadingPreview'
                    : running
                      ? 'taskPreviewInProgress'
                      : 'taskPreviewEmpty'
                )}
              </p>
            )}
          </div>
        )}
      </div>
    </>
  )
}
