import type { MouseEventHandler } from 'react'
import {
  IconBookOutline16,
  IconPanelLeftOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { goToChat, goToHistory, goToPlugins, useTaskStore } from '../../services/tasks/store.js'
import { useTranslate } from '../../i18n/index.js'
import { setSiderCollapsed } from '../../services/settings.js'
import { newChat, useChatStore } from '../../services/chat/store.js'
import { IconButton } from '../base/IconButton.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { openNotebook } from '../notebook/notebookState.js'
import styles from './Sider.module.css'

/** 收起的侧栏保留常用入口，标题区随内容列伸展。 */
export const CollapsedSider = ({
  onNewTask,
  onSearch,
  onGenerateImage,
}: {
  onNewTask?: () => void
  onSearch?: MouseEventHandler<HTMLButtonElement>
  onGenerateImage?: () => void
}) => {
  const t = useTranslate()
  const page = useTaskStore((s) => s.page)
  const newConversation = useChatStore((s) => s.activeId === null)
  return (
    <nav className={styles.collapsed} aria-label={t('mainNavigation')}>
      <div className={styles.collapsedGroup}>
        <IconButton
          size="m"
          tone="primary"
          icon={<IconPanelLeftOutline16 />}
          tooltip={t('expandSiderbarButton')}
          tooltipPlacement="bottom"
          onClick={() => setSiderCollapsed(false)}
        />
        {onNewTask && (
          <IconButton
            size="m"
            tone="primary"
            icon={<TaskIcon name="add" size={18} />}
            aria-current={page === 'compose' ? 'page' : undefined}
            tooltip={t('newTask')}
            onClick={onNewTask}
          />
        )}
        <IconButton
          size="m"
          tone="primary"
          icon={<NewChatIcon />}
          aria-current={newConversation && (!onNewTask || page === 'chat') ? 'page' : undefined}
          tooltip={t('newChat')}
          onClick={() => {
            if (onNewTask) {
              goToChat()
            }
            newChat()
          }}
        />
        <IconButton
          size="m"
          tone="primary"
          icon={<IconSearchOutline16 />}
          tooltip={t('chatHistorySearch')}
          disabled={!onSearch}
          aria-haspopup="dialog"
          onClick={onSearch}
        />
        <IconButton size="m" tone="primary" icon={<IconBookOutline16 />} tooltip={t('notesLibrary')}
          aria-haspopup="dialog" onClick={() => openNotebook()} />
        {onNewTask && (
          <>
            <IconButton
              size="m"
              tone="primary"
              icon={<TaskIcon name="history" size={17} />}
              aria-current={page === 'history' ? 'page' : undefined}
              tooltip={t('taskHistory')}
              onClick={goToHistory}
            />
            <IconButton
              size="m"
              tone="primary"
              icon={<TaskIcon name="plugin" size={17} />}
              aria-current={page === 'plugins' ? 'page' : undefined}
              tooltip={t('plugins')}
              onClick={goToPlugins}
            />
          </>
        )}
        {onGenerateImage ? (
          <IconButton
            size="m"
            tone="primary"
            icon={<TaskIcon name="image" size={16} />}
            tooltip={t('generateImage')}
            onClick={onGenerateImage}
          />
        ) : null}
      </div>
      <IconButton
        size="m"
        tone="primary"
        icon={<IconSettingsOutline16 />}
        tooltip={t('settings')}
        onClick={() => openSettings('general')}
      />
    </nav>
  )
}
