import { useEffect, useRef, useState, type MouseEventHandler } from 'react'
import { useTranslate } from '../i18n/index.js'
import { useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  retryLoadActiveSession,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { NotebookDialog } from '../components/notebook/NotebookDialog.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { ChatHistorySearch } from '../components/sider/ChatHistorySearch.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import { TaskWorkbench } from '../components/tasks/TaskWorkbench.js'
import { goToChat, goToTasks, initTasks, useTaskStore } from '../services/tasks/store.js'
import { getDesktopBridge } from '../services/desktopBridge.js'
import { supportsCloudflareImages } from '../services/api/cloudflareImages.js'
import { ImageGenerationDialog } from '../components/images/ImageGenerationDialog.js'
import styles from './App.module.css'

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  // 移动端侧边栏以独立抽屉管理开合状态
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const desktop = Boolean(getDesktopBridge())
  const [imageOpen, setImageOpen] = useState(false)
  const openImage = supportsCloudflareImages()
    ? () => {
        closeMobileSider()
        setImageOpen(true)
      }
    : undefined
  const page = useTaskStore((state) => state.page)
  const taskOpen = desktop && page !== 'chat'
  const openTask = desktop
    ? () => {
        closeMobileSider()
        goToTasks()
      }
    : undefined

  const [searchOpen, setSearchOpen] = useState(false)
  const searchTrigger = useRef<HTMLButtonElement | null>(null)
  const openChatSearch: MouseEventHandler<HTMLButtonElement> | undefined =
    ready && !importingHistory
      ? (event) => {
          searchTrigger.current = event.currentTarget
          setSearchOpen(true)
        }
      : undefined
  const closeChatSearch = (restoreFocus = true) => {
    setSearchOpen(false)
    if (restoreFocus) {
      searchTrigger.current?.focus()
    }
  }

  usePreventPageScroll(isMobile)

  useEffect(() => {
    document.documentElement.lang = locale
    document.title = t(desktop ? 'desktopWorkspace' : 'appName')
  }, [locale, desktop, t])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId, page])
  // 切换会话时停止朗读
  useEffect(stopReadAloud, [activeId, page])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    void initChat()
    if (desktop) {
      void initTasks()
    }
  }, [desktop])

  return (
    <>
      <div ref={frameRef} className={styles.frame}>
        {isMobile ? (
          <MobileSider onNewTask={openTask} onSearch={openChatSearch} onGenerateImage={openImage} />
        ) : siderCollapsed ? (
          <CollapsedSider
            onNewTask={openTask}
            onSearch={openChatSearch}
            onGenerateImage={openImage}
          />
        ) : (
          <Sider onNewTask={openTask} onSearch={openChatSearch} onGenerateImage={openImage} />
        )}
        <main className={styles.main}>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {taskOpen ? (
              <TaskWorkbench />
            ) : !ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                {isMobile ? <MobileHeader /> : null}
                <div className={styles.loadingState} role="status" aria-live="polite">
                  <span>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : t('sessionLoading')}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else {
                          retryLoadActiveSession()
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : session ? (
              <SessionView session={session} streaming={streaming} />
            ) : (
              <Welcome />
            )}
          </div>
        </main>
        {taskOpen ? null : <SearchPanel />}
      </div>
      {searchOpen ? (
        <ChatHistorySearch
          onClose={closeChatSearch}
          onSelect={(result) => {
            closeChatSearch(!isMobile && result.role === 'title')
            if (desktop) {
              goToChat()
            }
            if (selectSession(result.sessionId, result.messageId) === 'waitingForReply') {
              showToast({ key: 'chatHistorySearchWaitingForReply' })
            }
            closeMobileSider()
          }}
        />
      ) : null}
      {imageOpen && <ImageGenerationDialog onClose={() => setImageOpen(false)} />}
      <NotebookDialog />
      <SettingsDialog />
      <Toast />
    </>
  )
}
