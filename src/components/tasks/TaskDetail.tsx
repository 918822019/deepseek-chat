import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import type { TaskThread } from '../../services/tasks/history.js'
import { goToHistory, reuseTask, useTaskStore } from '../../services/tasks/store.js'
import { IconButton } from '../base/IconButton.js'
import { IconMenuOutline20 } from '../base/icons.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { folderName } from './TaskFiles.js'
import { TaskFollowUp } from './TaskFollowUp.js'
import { TaskStatus } from './TaskHistory.js'
import { TaskIcon } from './TaskIcon.js'
import { TaskPreview } from './TaskPreview.js'
import { TaskTurn } from './TaskTurn.js'
import styles from './TaskDetail.module.css'

export function TaskDetail({
  thread,
  collapsed,
  mobile,
}: {
  thread: TaskThread
  collapsed: boolean
  mobile: boolean
}) {
  const t = useTranslate()
  const locale = useSettings((s) => s.locale)
  const { first, latest, turns } = thread
  const running = turns.findLast((run) => run.status === 'running')
  const saving = useTaskStore((s) => turns.some((run) => s.live[run.id]?.phase === 'saving'))
  const liveMessage = useTaskStore((s) => s.live[latest.id]?.message)
  const streaming = useTaskStore((s) => !!running && Boolean(s.live[running.id]?.text))
  const versions = turns.filter((run) => run.hasMarkdown)
  const [pinned, setPinned] = useState('')
  const [pane, setPane] = useState<'chat' | 'preview'>('chat')
  const [previewOpen, setPreviewOpen] = useState(true)
  const selected = versions.find((version) => version.id === pinned)
  const preview =
    selected ?? (streaming ? running : undefined) ?? versions.at(-1) ?? running ?? latest
  const log = useRef<HTMLDivElement>(null)
  const keepAtBottom = useRef(true)
  const time = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    [locale]
  )

  useLayoutEffect(() => {
    if (log.current && keepAtBottom.current) {
      log.current.scrollTop = log.current.scrollHeight
    }
  }, [latest.id, latest.events.length, liveMessage, pane, previewOpen])

  const showVersion = useCallback((id: string) => {
    setPinned(id)
    setPreviewOpen(true)
    setPane('preview')
  }, [])
  const onStarted = useCallback(() => {
    keepAtBottom.current = true
    if (log.current) {
      log.current.scrollTop = log.current.scrollHeight
    }
    setPinned('')
    setPane('chat')
  }, [])

  return (
    <div className={styles.detail} data-pane={pane} data-preview-open={previewOpen || undefined}>
      <header className={styles.header} data-collapsed={(!mobile && collapsed) || undefined}>
        {mobile && (
          <IconButton
            icon={<IconMenuOutline20 />}
            size="m"
            aria-label={t('expandSiderbarButton')}
            onClick={openMobileSider}
          />
        )}
        <IconButton
          icon={<TaskIcon name="back" size={18} />}
          size="m"
          tooltip={t('taskBackToHistory')}
          onClick={goToHistory}
        />
        <div className={styles.titleBlock}>
          <h1 title={first.title}>{first.title}</h1>
          <span className={styles.workspaceName} title={first.workspacePath}>
            <TaskIcon name="folder" size={13} />
            {folderName(first.workspacePath)}
          </span>
        </div>
        <TaskStatus run={running ?? latest} />
        <button
          type="button"
          className={styles.reuse}
          title={t('taskReuse')}
          aria-label={t('taskReuse')}
          disabled={!!running || saving}
          onClick={() => void reuseTask(first)}
        >
          <TaskIcon name="layers" size={15} />
          <span>{t('taskReuse')}</span>
        </button>
        <div className={styles.previewToggle}>
          <IconButton
            icon={<TaskIcon name="preview" size={18} />}
            size="m"
            aria-pressed={previewOpen}
            tooltip={t(previewOpen ? 'taskHidePreview' : 'taskShowPreview')}
            onClick={() => setPreviewOpen(!previewOpen)}
          />
        </div>
      </header>
      <div className={styles.paneTabs}>
        <button type="button" aria-pressed={pane === 'chat'} onClick={() => setPane('chat')}>
          {t('taskConversation')}
        </button>
        <button type="button" aria-pressed={pane === 'preview'} onClick={() => setPane('preview')}>
          {t('taskPreviewTab')}
        </button>
      </div>
      <div className={styles.columns}>
        <section className={styles.conversation} aria-label={t('taskConversation')}>
          <div
            className={styles.log}
            ref={log}
            tabIndex={0}
            onScroll={(event) => {
              const element = event.currentTarget
              keepAtBottom.current =
                element.scrollHeight - element.scrollTop - element.clientHeight < 72
            }}
          >
            <ol className={styles.turns}>
              {turns.map((run) => (
                <TaskTurn
                  key={run.id}
                  run={run}
                  version={run.hasMarkdown ? versions.indexOf(run) + 1 : undefined}
                  current={preview.id === run.id}
                  onPreview={showVersion}
                  time={time}
                />
              ))}
            </ol>
          </div>
          <TaskFollowUp
            thread={thread}
            version={versions.length}
            runningId={running?.id}
            busy={!!running || saving}
            onStarted={onStarted}
          />
        </section>
        <TaskPreview
          run={preview}
          versions={versions}
          selected={selected?.id ?? ''}
          onVersion={setPinned}
        />
      </div>
    </div>
  )
}
