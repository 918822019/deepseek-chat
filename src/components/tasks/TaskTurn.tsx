import { memo } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import type { TaskRun } from '../../services/tasks/history.js'
import { useTaskStore } from '../../services/tasks/store.js'
import { PluginSourceList } from './PluginSourceList.js'
import { TaskIcon } from './TaskIcon.js'
import styles from './TaskDetail.module.css'

function stepKind(key: TranslationKey) {
  if (key === 'taskFileRead' || key === 'taskBaseRead' || key === 'pluginSourceRead') {
    return 'read'
  }
  if (key === 'researchCalling' || key === 'researchCollected' || key === 'researchPlanReady') {
    return 'plugin'
  }
  if (key === 'taskDraftReady' || key === 'taskCompleted') {
    return 'output'
  }
  return 'other'
}

export const TaskTurn = memo(function TaskTurn({
  run,
  version,
  current,
  onPreview,
  time,
}: {
  run: TaskRun
  version?: number
  current: boolean
  onPreview: (id: string) => void
  time: Intl.DateTimeFormat
}) {
  const t = useTranslate()
  const liveMessage = useTaskStore((s) => s.live[run.id]?.message)
  const progress = liveMessage && liveMessage !== run.events.at(-1)?.message ? liveMessage : null

  return (
    <li className={styles.turn}>
      <div className={styles.userReply}>
        <div className={styles.userMeta}>
          <span>{t('taskYou')}</span>
          <time dateTime={new Date(run.createdAt).toISOString()}>{time.format(run.createdAt)}</time>
        </div>
        <p>{run.objective}</p>
      </div>
      <article className={styles.assistantReply}>
        <header className={styles.assistantHeading}>
          <span className={styles.assistantMark}>
            <TaskIcon name="layers" size={16} />
          </span>
          <strong>{t('taskAssistant')}</strong>
          <span className={styles.model}>{run.model}</span>
        </header>
        <div className={styles.replyBody}>
          <ol className={styles.activity} aria-label={t('taskActivity')}>
            {run.events.map((event) => {
              const kind = stepKind(event.message.key)
              const last = event === run.events.at(-1)
              const active = last && run.status === 'running' && !progress
              return (
                <li
                  key={event.at}
                  data-kind={kind}
                  data-active={active || undefined}
                  data-error={(last && event.message.key === run.error?.key) || undefined}
                >
                  <span className={styles.stepMark}>
                    <TaskIcon
                      name={
                        kind === 'read'
                          ? 'file'
                          : kind === 'plugin'
                            ? 'plugin'
                            : kind === 'output'
                              ? 'check'
                              : 'dot'
                      }
                      size={14}
                    />
                  </span>
                  <span role={active ? 'status' : undefined}>
                    {t(event.message.key, event.message.params)}
                  </span>
                  <time dateTime={new Date(event.at).toISOString()}>{time.format(event.at)}</time>
                </li>
              )
            })}
          </ol>
          {progress && (
            <p className={styles.liveLine} role="status">
              <i />
              {t(progress.key, progress.params)}
            </p>
          )}
          {!!run.pluginSources?.length && (
            <details className={styles.pluginSources}>
              <summary>{t('taskPluginCount', { count: run.pluginSources.length })}</summary>
              <PluginSourceList sources={run.pluginSources} />
            </details>
          )}
          {version !== undefined && (
            <button
              type="button"
              className={styles.artifact}
              aria-pressed={current}
              onClick={() => onPreview(run.id)}
              title={run.document?.name || run.title}
            >
              <span className={styles.artifactMark}>
                <TaskIcon name="file" size={21} />
              </span>
              <span className={styles.artifactText}>
                <strong>{run.document?.name || run.title}</strong>
                <small>Markdown · {t('taskVersionNumber', { count: version })}</small>
              </span>
              <TaskIcon name="arrow" size={17} />
            </button>
          )}
        </div>
      </article>
    </li>
  )
})
