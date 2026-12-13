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
import { clearOverlayStage, openAdminStage, openBooksStage, openPublishStage, openZlibraryStage, useStageStore } from '../../app/stage.js'
import { useAccountAuthStore } from '../../services/appAuth.js'
import { useBookLibraryStore } from '../../services/books/index.js'
import { BookIcon } from '../books/BookIcon.js'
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
  const overlay = useStageStore((s) => s.overlayStage)
  const count = useBookLibraryStore((s) => s.ready ? s.books.length : null)
  const newConversation = useChatStore((s) => s.activeId === null)
  const isAdmin = useAccountAuthStore((s) => s.isAdmin)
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
            aria-current={overlay === 'none' && page === 'compose' ? 'page' : undefined}
            tooltip={t('newTask')}
            onClick={onNewTask}
          />
        )}
        <IconButton
          size="m"
          tone="primary"
          icon={<NewChatIcon />}
          aria-current={overlay === 'none' && newConversation && (!onNewTask || page === 'chat') ? 'page' : undefined}
          tooltip={t('newChat')}
          onClick={() => {
            clearOverlayStage()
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
          aria-current={overlay === 'notes' ? 'page' : undefined} onClick={() => openNotebook()} />
        <IconButton
          size="m"
          icon={<><BookIcon name="shelf" />{count !== null && <span className={styles.bookBadge}>{count > 99 ? '99+' : count}</span>}</>}
          tooltip={count === null ? t('bookStudy') : `${t('bookStudy')} · ${count}`}
          aria-current={overlay === 'books' ? 'page' : undefined}
          onClick={() => {
            if (onNewTask) {
              goToChat()
            }
            openBooksStage()
          }}
        />
        {onNewTask && (
          <>
            <IconButton
              size="m"
              tone="primary"
              icon={<TaskIcon name="history" size={17} />}
              aria-current={overlay === 'none' && page === 'history' ? 'page' : undefined}
              tooltip={t('taskHistory')}
              onClick={() => { clearOverlayStage(); goToHistory() }}
            />
            <IconButton
              size="m"
              tone="primary"
              icon={<TaskIcon name="plugin" size={17} />}
              aria-current={overlay === 'none' && page === 'plugins' ? 'page' : undefined}
              tooltip={t('plugins')}
              onClick={() => { clearOverlayStage(); goToPlugins() }}
            />
          </>
        )}
        {onGenerateImage ? (
          <IconButton
            size="m"
            tone="primary"
            icon={<TaskIcon name="image" size={16} />}
            tooltip={t('generateImage')}
            aria-current={overlay === 'image' ? 'page' : undefined}
            onClick={onGenerateImage}
          />
        ) : null}
        <IconButton
          size="m"
          tone="primary"
          icon={<IconBookOutline16 />}
          tooltip={t('zlibNavLabel')}
          aria-current={overlay === 'zlibrary' ? 'page' : undefined}
          onClick={openZlibraryStage}
        />
        <IconButton
          size="m"
          tone="primary"
          icon={<TaskIcon name="globe" size={16} />}
          tooltip={t('publishNavLabel')}
          aria-current={overlay === 'publish' ? 'page' : undefined}
          onClick={() => {
            if (onNewTask) {
              goToChat()
            }
            openPublishStage()
          }}
        />
        {isAdmin ? (
          <IconButton
            size="m"
            tone="primary"
            icon={<TaskIcon name="dashboard" size={16} />}
            tooltip={t('adminNavLabel')}
            aria-current={overlay === 'admin' ? 'page' : undefined}
            onClick={() => {
              if (onNewTask) {
                goToChat()
              }
              openAdminStage()
            }}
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
