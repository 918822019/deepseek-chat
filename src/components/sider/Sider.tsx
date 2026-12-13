import clsx from 'clsx'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEventHandler } from 'react'
import { clearOverlayStage, openAdminStage, openBooksStage, openPublishStage, openZlibraryStage, useStageStore } from '../../app/stage.js'
import { useAccountAuthStore } from '../../services/appAuth.js'
import { useBookLibraryStore } from '../../services/books/index.js'
import { openUpdateDialog, useAppUpdateStore } from '../../services/appUpdate.js'
import { usePublishStore } from '../../services/remotePublish.js'
import { BookIcon } from '../books/BookIcon.js'
import { useTranslate } from '../../i18n/index.js'
import {
  IconBookOutline16,
  IconDownloadOutline16,
  IconPanelLeftOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { usePinnedSessions } from '../../services/chat/pinnedSessions.js'
import { sessionDisplayTitle } from '../../services/chat/sessionTitle.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { newChat, removeSession, useChatStore } from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { usePlugins } from '../../services/plugins.js'
import { groupTaskRuns } from '../../services/tasks/history.js'
import {
  goToChat,
  goToHistory,
  goToPlugins,
  taskLabels,
  useTaskStore,
  viewTask,
} from '../../services/tasks/store.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { useDialogFocus } from '../base/useDialogFocus.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openNotebook, useNoteCount } from '../notebook/notebookState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { folderName } from '../tasks/TaskFiles.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { hideSiderHover, showSiderHover, SiderHoverCard } from './HoverSummary.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

/** 展开的侧边栏：主入口、功能导航、干净单行历史列表、底部设置；移动端放在抽屉里 */
export const Sider = ({
  mobile = false,
  collapsed = false,
  onNewTask,
  onSearch,
  onGenerateImage,
}: {
  mobile?: boolean
  collapsed?: boolean
  onNewTask?: () => void
  onSearch?: MouseEventHandler<HTMLButtonElement>
  onGenerateImage?: () => void
}) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const overlayStage = useStageStore((state) => state.overlayStage)
  const page = useTaskStore((state) => state.page)
  const runs = useTaskStore((state) => state.runs)
  const threads = useMemo(() => groupTaskRuns(runs), [runs])
  const selectedTask = useTaskStore((state) => state.selectedId)
  const running = useTaskStore(
    (state) => state.runs.filter((run) => run.status === 'running').length
  )
  const noteCount = useNoteCount()
  const bookCount = useBookLibraryStore((s) => s.ready ? s.books.length : null)
  const publishCount = usePublishStore((s) => (s.loaded ? s.items.length : null))
  const isAdmin = useAccountAuthStore((s) => s.isAdmin)
  const pluginCount = usePlugins((state) => state.configs.length)
  const [now, setNow] = useState(Date.now)
  const pinnedIds = usePinnedSessions((state) => state.ids)
  const nav = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (nav.current) {
      nav.current.inert = !mobile && collapsed
    }
    hideSiderHover()
    return hideSiderHover
  }, [mobile, collapsed])
  const pinnedLabel = t('sessionPinned')
  const groups = useMemo(() => {
    const byId = new Map(sessions.map((session) => [session.id, session]))
    const pinned = pinnedIds.flatMap((id) => {
      const session = byId.get(id)
      byId.delete(id)
      return session ? [session] : []
    })
    const rest = groupSessions([...byId.values()], now, t)
    return pinned.length ? [{ key: 'pinned', label: pinnedLabel, sessions: pinned }, ...rest] : rest
  }, [sessions, pinnedIds, now, t, pinnedLabel])
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  const isTaskHomeActive = overlayStage === 'none' && Boolean(onNewTask) && page === 'compose'
  const isChatHomeActive =
    overlayStage === 'none' && (!onNewTask || page === 'chat') && activeId === null
  const isNotesActive = overlayStage === 'notes'
  const isTaskHistoryActive = overlayStage === 'none' && Boolean(onNewTask) && page === 'history'
  const isPluginsActive = overlayStage === 'none' && Boolean(onNewTask) && page === 'plugins'
  const isImageActive = overlayStage === 'image'
  const isZlibraryActive = overlayStage === 'zlibrary'
  const isPublishActive = overlayStage === 'publish'
  const isAdminActive = overlayStage === 'admin'

  return (
    <nav
      ref={nav}
      className={clsx(
        styles.sider,
        mobile && styles.mobile,
        !mobile && collapsed && styles.siderCollapsed
      )}
      aria-label={t('mainNavigation')}
      aria-hidden={!mobile && collapsed ? true : undefined}
    >
      <div className={styles.inner}>
        {mobile ? (
          <div className={styles.mobileTop}>
            <div className={styles.appName}>
              <span className={styles.brandMark} aria-hidden="true">
                {onNewTask ? <TaskIcon name="layers" size={18} /> : <NewChatIcon />}
              </span>
              <span>{t(onNewTask ? 'desktopWorkspace' : 'appName')}</span>
            </div>
            <IconButton
              size="m"
              icon={<IconPanelLeftOutline16 />}
              tooltip={t('collapseSiderbarButton')}
              onClick={closeMobileSider}
            />
          </div>
        ) : null}

        <div className={styles.primaryGroup}>
          {onNewTask ? (
            <button
              type="button"
              className={styles.navItem}
              aria-current={isTaskHomeActive ? 'page' : undefined}
              onClick={() => {
                clearOverlayStage()
                onNewTask()
              }}
            >
              <span className={styles.navLeft}>
                <TaskIcon name="add" size={15} />
                <span>{t('newTask')}</span>
              </span>
              <span className={styles.navBadge}>{t('siderDesktopTag')}</span>
            </button>
          ) : null}
          <button
            type="button"
            className={styles.navItem}
            aria-current={isChatHomeActive ? 'page' : undefined}
            onClick={() => {
              clearOverlayStage()
              if (onNewTask) {
                goToChat()
              }
              newChat()
              closeMobileSider()
            }}
          >
            <span className={styles.navLeft}>
              <NewChatIcon />
              <span>{t('newChat')}</span>
            </span>
            {!mobile && <span className={styles.navBadge}>Ctrl N</span>}
          </button>
        </div>

        <div className={styles.navGroup}>
          <button
            type="button"
            className={styles.navItem}
            disabled={!onSearch}
            aria-haspopup="dialog"
            onClick={onSearch}
          >
            <span className={styles.navLeft}>
              <IconSearchOutline16 />
              <span>{t('chatHistorySearch')}</span>
            </span>
            {!mobile && <span className={styles.navBadge}>Ctrl K</span>}
          </button>
          <button
            type="button"
            className={styles.navItem}
            aria-current={isNotesActive ? 'page' : undefined}
            onClick={() => {
              closeMobileSider()
              openNotebook()
            }}
          >
            <span className={styles.navLeft}>
              <IconBookOutline16 />
              <span>{t('notesLibrary')}</span>
            </span>
            {noteCount !== null ? <span className={styles.navBadge}>{noteCount}</span> : null}
          </button>
          <button
            type="button"
            className={styles.navItem}
            aria-current={overlayStage === 'books' ? 'page' : undefined}
            onClick={() => {
              closeMobileSider()
              if (onNewTask) {goToChat()}
              openBooksStage()
            }}
          >
            <span className={styles.navLeft}>
              <BookIcon name="shelf" />
              <span>{t('bookStudy')}</span>
            </span>
            {bookCount !== null && <span className={styles.navBadge}>{bookCount}</span>}
          </button>
          {onNewTask ? (
            <button
              type="button"
              className={styles.navItem}
              aria-current={isTaskHistoryActive ? 'page' : undefined}
              onClick={() => {
                clearOverlayStage()
                goToHistory()
                closeMobileSider()
              }}
            >
              <span className={styles.navLeft}>
                <TaskIcon name="history" size={15} />
                <span>{t('taskHistory')}</span>
              </span>
              {running ? (
                <span className={styles.navBadge}>{t('taskActiveCount', { count: running })}</span>
              ) : threads.length > 0 ? (
                <span className={styles.navBadge}>{threads.length}</span>
              ) : null}
            </button>
          ) : null}
          {onNewTask ? (
            <button
              type="button"
              className={styles.navItem}
              aria-current={isPluginsActive ? 'page' : undefined}
              onClick={() => {
                clearOverlayStage()
                goToPlugins()
                closeMobileSider()
              }}
            >
              <span className={styles.navLeft}>
                <TaskIcon name="plugin" size={15} />
                <span>{t('plugins')}</span>
              </span>
              <span className={styles.navBadge}>{t('siderMcpCount', { count: pluginCount })}</span>
            </button>
          ) : null}
          {onGenerateImage ? (
            <button
              type="button"
              className={styles.navItem}
              aria-current={isImageActive ? 'page' : undefined}
              onClick={() => {
                closeMobileSider()
                onGenerateImage()
              }}
            >
              <span className={styles.navLeft}>
                <TaskIcon name="image" size={15} />
                <span>{t('generateImage')}</span>
              </span>
              <span className={styles.navBadge}>FLUX.1</span>
            </button>
          ) : null}
          <button
            type="button"
            className={styles.navItem}
            aria-current={isZlibraryActive ? 'page' : undefined}
            onClick={() => {
              closeMobileSider()
              openZlibraryStage()
            }}
          >
            <span className={styles.navLeft}>
              <IconBookOutline16 />
              <span>{t('zlibNavLabel')}</span>
            </span>
            <span className={styles.navBadge}>Z-Lib</span>
          </button>
          <button
            type="button"
            className={styles.navItem}
            aria-current={isPublishActive ? 'page' : undefined}
            onClick={() => {
              closeMobileSider()
              if (onNewTask) {
                goToChat()
              }
              openPublishStage()
            }}
          >
            <span className={styles.navLeft}>
              <TaskIcon name="globe" size={15} />
              <span>{t('publishNavLabel')}</span>
            </span>
            {publishCount !== null ? <span className={styles.navBadge}>{publishCount}</span> : null}
          </button>
          {isAdmin ? (
            <button
              type="button"
              className={styles.navItem}
              aria-current={isAdminActive ? 'page' : undefined}
              onClick={() => {
                closeMobileSider()
                if (onNewTask) {
                  goToChat()
                }
                openAdminStage()
              }}
            >
              <span className={styles.navLeft}>
                <TaskIcon name="dashboard" size={15} />
                <span>{t('adminNavLabel')}</span>
              </span>
              <span className={styles.navBadge}>Admin</span>
            </button>
          ) : null}
        </div>

        <div className={styles.listWrap}>
          <div className={styles.list} onScroll={hideSiderHover}>
            {onNewTask && threads.length > 0 ? (
              <div className={styles.section}>
                <div className={styles.sectionHeader}>{t('taskLatest')}</div>
                {threads.slice(0, 5).map(({ id, first, latest, turns }) => {
                  const versionCount =
                    turns.filter((turn) => turn.hasMarkdown).length || turns.length
                  const active = overlayStage === 'none' && page === 'detail' && selectedTask === id
                  const folderLabel = folderName(first.workspacePath)
                  const tag = `${t('siderHoverTaskTag')} · ${folderLabel}`
                  const hoverDesc = `${t(taskLabels[latest.status])} · ${latest.objective}`
                  return (
                    <button
                      key={id}
                      type="button"
                      className={clsx(styles.navItem, styles.recentLink)}
                      aria-current={active ? 'page' : undefined}
                      onMouseEnter={(event) => {
                        if (!mobile) {
                          showSiderHover(event.currentTarget, tag, first.title, hoverDesc)
                        }
                      }}
                      onMouseLeave={hideSiderHover}
                      onClick={() => {
                        hideSiderHover()
                        clearOverlayStage()
                        viewTask(id)
                        closeMobileSider()
                      }}
                    >
                      <span className={styles.navLeft}>
                        <span>{first.title}</span>
                      </span>
                      <span className={styles.navBadge}>
                        {t('siderTaskVersionCount', { count: versionCount })}
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : null}
            {groups.map((group) => (
              <div key={group.key} className={styles.section}>
                <div className={styles.sectionHeader}>{group.label}</div>
                {group.sessions.map((session) => (
                  <SessionItem
                    key={session.id}
                    session={session}
                    active={
                      overlayStage === 'none' &&
                      session.id === activeId &&
                      (!onNewTask || page === 'chat')
                    }
                    onOpen={() => {
                      clearOverlayStage()
                      if (onNewTask) {
                        goToChat()
                      }
                    }}
                    onDelete={() => setDeleting(session)}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>

        <div className={styles.bottom}>
          <SiderUpdateBanner />
          {!onNewTask ? (
            <button
              type="button"
              className={styles.navItem}
              onClick={() => {
                closeMobileSider()
                openUpdateDialog()
              }}
            >
              <span className={styles.navLeft}>
                <IconDownloadOutline16 />
                <span>{t('downloadClientNav')}</span>
              </span>
              <span className={styles.navBadge}>macOS / Win</span>
            </button>
          ) : null}
          <button
            type="button"
            className={clsx(styles.navItem, styles.settings)}
            onClick={() => openSettings('general')}
          >
            <span className={styles.navLeft}>
              <IconSettingsOutline16 />
              <span>{t('settings')}</span>
            </span>
            <span className={styles.navBadge}>{t('siderSettingsMeta')}</span>
          </button>
        </div>
      </div>

      {!mobile ? <SiderHoverCard /> : null}

      {deleting ? (
        <Modal
          title={t('deleteSessionModalContentTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (await removeSession(deleting.id)) {
                      setDeleting(null)
                      showToast({ key: 'chatDeleted' })
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } catch {
                    showToast({ key: 'sessionDeleteFailed', type: 'error' })
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t(deletePending ? 'chatDeleting' : 'delete')}
              </Button>
            </>
          }
        >
          <strong>{sessionDisplayTitle(deleting) || t('untitledChat')}</strong>
          <div>{t('deleteSessionWithFilesDescription')}</div>
        </Modal>
      ) : null}
    </nav>
  )
}

function SiderUpdateBanner() {
  const t = useTranslate()
  const hasUpdate = useAppUpdateStore((s) => s.decision.hasUpdate)
  const latestVersion = useAppUpdateStore((s) => s.manifest?.version ?? '')
  if (!hasUpdate || !latestVersion) {
    return null
  }
  return (
    <button
      type="button"
      className={clsx(styles.navItem, styles.updateItem)}
      onClick={() => {
        closeMobileSider()
        openUpdateDialog()
      }}
    >
      <span className={styles.navLeft}>
        <span className={styles.updateDot} aria-hidden="true" />
        <span>{t('updateViewAvailable', { version: latestVersion })}</span>
      </span>
      <span className={styles.updatePill}>{t('updateBadgeAvailable')}</span>
    </button>
  )
}

/** 移动端抽屉：浮在页面上方，点空白区域关闭。 */
export const MobileSider = ({
  onNewTask,
  onSearch,
  onGenerateImage,
}: {
  onNewTask?: () => void
  onSearch?: MouseEventHandler<HTMLButtonElement>
  onGenerateImage?: () => void
}) => {
  const t = useTranslate()
  const open = useMobileSider((state) => state.open)
  const start = useRef<{ x: number; y: number } | null>(null)
  const drawer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (drawer.current) {
      drawer.current.inert = !open
    }
  }, [open])
  useDialogFocus(drawer, open, closeMobileSider)
  return (
    <>
      <div
        className={clsx(styles.drawerMask, open && styles.maskOpen)}
        onClick={closeMobileSider}
      />
      <div
        ref={drawer}
        role={open ? 'dialog' : undefined}
        aria-modal={open || undefined}
        aria-label={t('mainNavigation')}
        tabIndex={-1}
        className={clsx(styles.drawer, open && styles.drawerOpen)}
        aria-hidden={!open || undefined}
        onTouchStart={(event) => {
          const touch = event.touches[0]
          start.current = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null
        }}
        onTouchEnd={(event) => {
          const from = start.current
          start.current = null
          const touch = event.changedTouches[0]
          if (from && from.x - touch.clientX > 60 && Math.abs(touch.clientY - from.y) < 45) {
            closeMobileSider()
          }
        }}
        onTouchCancel={() => {
          start.current = null
        }}
      >
        <Sider mobile onNewTask={onNewTask} onSearch={onSearch} onGenerateImage={onGenerateImage} />
      </div>
    </>
  )
}
