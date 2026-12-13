import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import type { TaskRun, TaskThread } from '../../services/tasks/history.js'
import { goToTasks, taskLabels, useTaskStore, viewTask } from '../../services/tasks/store.js'
import { Button } from '../base/Button.js'
import { IconSearchOutline16 } from '../base/icons.js'
import { TaskIcon } from './TaskIcon.js'
import { folderName } from './TaskFiles.js'
import styles from './Workbench.module.css'

export function TaskStatus({ run }: { run: TaskRun }) {
  const t = useTranslate()
  const saving = useTaskStore((s) => s.live[run.id]?.phase === 'saving')
  return (
    <span className={styles.status} data-status={saving ? 'running' : run.status}>
      <i />
      {t(saving ? 'taskWritingFile' : taskLabels[run.status])}
    </span>
  )
}

export function TaskHistory({ threads }: { threads: TaskThread[] }) {
  const t = useTranslate()
  const locale = useSettings((s) => s.locale)
  const ready = useTaskStore((s) => s.ready)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const format = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
  const visible = threads.filter(
    ({ first, latest, turns }) =>
      (!filter || latest.status === filter) &&
      [first.title, first.workspacePath, ...turns.map((turn) => turn.objective)]
        .join('\n')
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase())
  )
  return (
    <section>
      <div className={styles.sectionHeading}>
        <div>
          <h1 className={styles.heading}>{t('taskHistory')}</h1>
          <p className={styles.headingSub}>{t('taskHistorySubtitle')}</p>
        </div>
        <Button size="s" onClick={goToTasks}>
          + {t('newTask')}
        </Button>
      </div>
      {threads.length ? (
        <div className={styles.filters}>
          <div className={styles.search}>
            <IconSearchOutline16 />
            <input
              type="search"
              aria-label={t('taskSearchHistory')}
              placeholder={t('taskSearchHistory')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <select
            aria-label={t('taskFilter')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="">{t('taskAllStatus')}</option>
            {Object.entries(taskLabels).map(([status, key]) => (
              <option key={status} value={status}>
                {t(key)}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {visible.length ? (
        <ul className={styles.historyList}>
          {visible.map(({ id, first, latest }) => (
            <li key={id}>
              <button type="button" className={styles.historyRow} onClick={() => viewTask(id)}>
                <span className={styles.docIcon}>
                  <TaskIcon name="file" size={20} />
                </span>
                <span className={styles.rowName}>
                  <strong>{first.title}</strong>
                  <small>
                    {folderName(first.workspacePath)} ·{' '}
                    {t('taskFileCount', { count: first.files.length })}
                  </small>
                </span>
                <TaskStatus run={latest} />
                <time dateTime={new Date(latest.createdAt).toISOString()}>
                  {format.format(latest.createdAt)}
                </time>
                <TaskIcon name="arrow" size={15} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className={styles.empty}>
          <TaskIcon name="history" size={28} />
          <p>
            {t(!ready ? 'taskHistoryLoading' : threads.length ? 'taskNoMatch' : 'taskHistoryEmpty')}
          </p>
          {ready && !threads.length ? (
            <Button size="m" variant="outlined" onClick={goToTasks}>
              {t('newTask')}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  )
}
