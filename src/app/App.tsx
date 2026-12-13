import { useEffect, useRef, useState, type MouseEventHandler } from 'react'
import { useTranslate } from '../i18n/index.js'
import { setSiderCollapsed, useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import { clearOverlayStage, openImageStage, useStageStore } from './stage.js'
import {
  bindChatPersistence,
  initChat,
  newChat,
  retryLoadActiveSession,
  retrySaveSessions,
  selectSession,
  sendMessage,
  stopReply,
  useChatStore,
} from '../services/chat/store.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel, useSearchPanel } from '../components/search/searchPanelState.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { UpdateDialog } from '../components/settings/UpdateDialog.js'
import { DesktopProxyDisclosure } from '../components/settings/DesktopProxyField.js'
import { ensureModelConnection, openSettings } from '../components/settings/settingsDialogState.js'
import { initAppUpdater } from '../services/appUpdate.js'
import { NotebookDialog, NotebookStageView } from '../components/notebook/NotebookDialog.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { initSpeechModels } from '../services/speech/modelManager.js'
import { ChatHistorySearch } from '../components/sider/ChatHistorySearch.js'
import { TopBar } from '../components/sider/TopBar.js'
import { closeMobileSider, useMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { BookStudyStageView } from '../components/books/BookStudyStageView.js'
import { useBookLibraryStore } from '../services/books/index.js'
import { TaskWorkbench } from '../components/tasks/TaskWorkbench.js'
import { ZlibraryPanel } from '../components/zlibrary/ZlibraryPanel.js'
import { PublishCenter } from '../components/publish/PublishCenter.js'
import { PublishDialog } from '../components/publish/PublishDialog.js'
import { AdminDashboard } from '../components/admin/AdminDashboard.js'
import { clearPublishHistorySession } from '../services/remotePublish.js'
import { goToChat, goToTasks, initTasks, useTaskStore } from '../services/tasks/store.js'
import { getDesktopBridge } from '../services/desktopBridge.js'
import { supportsCloudflareImages } from '../services/api/cloudflareImages.js'
import { ImageGenerationStageView } from '../components/images/ImageGenerationDialog.js'
import { ExamStageView } from '../components/chatInput/ExamResources.js'
import { AppLoginGate } from '../components/auth/AppLoginGate.js'
import { AccountLoginGate } from '../components/auth/AccountLoginGate.js'
import authStyles from '../components/auth/AppLoginGate.module.css'
import { getAccountAuthStatus, requestAccountAuth, useAccountAuthStore } from '../services/appAuth.js'
import { checkAppAuthStatus } from '../services/zlibrary.js'
import styles from './App.module.css'

type AccessState = 'checking' | 'error' | 'local' | 'legacy-locked' | 'signed-in' | 'signed-out'

async function checkAccess(): Promise<AccessState> {
  const mode = await getAccountAuthStatus()
  if (mode !== 'legacy') {
    return mode
  }
  const legacy = await checkAppAuthStatus()
  return legacy.authRequired && !legacy.authenticated ? 'legacy-locked' : 'local'
}

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  const modelKeyLoading = useSettings((state) => state.modelKeyLoading)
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
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const overlayStage = useStageStore((state) => state.overlayStage)
  const drillSessionId = useStageStore((state) => state.drillSessionId)
  const drillStreaming = useChatStore(
    (state) => drillSessionId !== null && Object.hasOwn(state.streaming, drillSessionId)
  )
  const desktop = Boolean(getDesktopBridge())
  const openImage = supportsCloudflareImages()
    ? () => {
        closeMobileSider()
        openImageStage()
      }
    : undefined
  const page = useTaskStore((state) => state.page)
  const taskOpen = desktop && page !== 'chat'
  const openTask = desktop
    ? () => {
        closeMobileSider()
        clearOverlayStage()
        goToTasks()
      }
    : undefined

  const [authGate, setAuthGate] = useState<AccessState>('checking')
  const [authCheck, retryAuth] = useState(0)
  const canUseApp = authGate === 'local' || authGate === 'signed-in'
  const isAdmin = useAccountAuthStore((state) => state.isAdmin)
  const initBookLibrary = useBookLibraryStore((s) => s.initBookLibrary)
  const frameRef = useMobileViewport(isMobile && canUseApp)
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

  usePreventPageScroll(isMobile && canUseApp)

  useEffect(() => {
    document.documentElement.lang = locale
    document.title = t(desktop ? 'desktopWorkspace' : 'appName')
  }, [locale, desktop, t])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])
  useEffect(() => {
    void initSpeechModels()
  }, [])
  useEffect(() => (canUseApp ? initAppUpdater() : undefined), [canUseApp])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId, page, overlayStage])
  // 切换会话时停止朗读
  useEffect(stopReadAloud, [activeId, page, overlayStage])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    if (!canUseApp) {
      return
    }
    let lastEscape = 0
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.altKey) {
        lastEscape = 0
        return
      }
      const key = event.key.toLowerCase()
      if (key !== 'escape') {
        lastEscape = 0
      }
      if (
        document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], dialog[open]') ||
        useMobileSider.getState().open
      ) {
        lastEscape = 0
        return
      }
      if (!event.ctrlKey && !event.metaKey) {
        if (key === 'escape') {
          if (useSearchPanel.getState().entry) {
            event.preventDefault()
            closeSearchPanel()
            lastEscape = 0
            return
          }
          const { activeId, streaming } = useChatStore.getState()
          const targetId =
            overlayStage === 'drill'
              ? drillSessionId
              : !taskOpen && overlayStage === 'none'
                ? activeId
                : null
          if (targetId !== null && Object.hasOwn(streaming, targetId)) {
            const now = performance.now()
            if (lastEscape > 0 && now - lastEscape < 500) {
              stopReply(targetId)
              lastEscape = 0
            } else {
              lastEscape = now
            }
          }
        } else if (
          key === '/' &&
          !(
            event.target instanceof Element &&
            event.target.closest('input, textarea, select, [contenteditable], [role="textbox"]')
          )
        ) {
          const composer = document.querySelector<HTMLTextAreaElement>(
            'textarea[data-chat-composer]:not(:disabled)'
          )
          if (composer?.getClientRects().length) {
            event.preventDefault()
            composer.focus({ preventScroll: true })
          }
        }
        return
      }
      if (key === 'b' && !isMobile && !event.shiftKey) {
        event.preventDefault()
        setSiderCollapsed(!useSettings.getState().siderCollapsed)
        return
      }
      if (key === ',' && !event.shiftKey) {
        event.preventDefault()
        openSettings('general')
        return
      }
      if (key === 'k' && !event.shiftKey) {
        if (ready && !importingHistory) {
          event.preventDefault()
          closeMobileSider()
          searchTrigger.current =
            document.activeElement instanceof HTMLButtonElement ? document.activeElement : null
          setSearchOpen(true)
        }
      } else if (key === 'n' && !event.shiftKey) {
        if (ready && !importingHistory) {
          event.preventDefault()
          clearOverlayStage()
          if (desktop) {
            goToChat()
          }
          newChat()
          closeMobileSider()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    ready,
    importingHistory,
    desktop,
    canUseApp,
    isMobile,
    overlayStage,
    taskOpen,
    drillSessionId,
    activeId,
  ])

  useEffect(() => {
    let active = true
    void checkAccess().then(
      (state) => {
        if (active) {
          setAuthGate(state)
        }
      },
      () => {
        if (active) {
          setAuthGate('error')
        }
      }
    )
    return () => {
      active = false
    }
  }, [authCheck, desktop])

  useEffect(() => {
    if (!canUseApp) {
      return
    }
    void initChat()
    // The shelf presents a retry action if local storage is unavailable.
    void initBookLibrary().catch(() => {})
    if (desktop) {
      void initTasks()
    }
  }, [canUseApp, desktop, initBookLibrary])

  useEffect(() => {
    if (overlayStage === 'admin' && !isAdmin) {
      clearOverlayStage()
    }
  }, [overlayStage, isAdmin])

  const signOut = async () => {
    await requestAccountAuth('logout')
    clearPublishHistorySession()
    if (useStageStore.getState().overlayStage === 'admin') {
      clearOverlayStage()
    }
    setSearchOpen(false)
    setAuthGate('signed-out')
  }

  if (authGate === 'signed-out') {
    return <AccountLoginGate onSuccess={() => setAuthGate('signed-in')} />
  }
  if (authGate === 'legacy-locked') {
    return <AppLoginGate onSuccess={() => setAuthGate('local')} />
  }
  if (!canUseApp) {
    return (
      <main className={authStyles.backdrop}>
        <div className={authStyles.card}>
          {authGate === 'error' ? (
            <>
              <p className={authStyles.error} role="alert">
                {t('accountAuthUnavailable')}
              </p>
              <Button
                size="m"
                onClick={() => {
                  setAuthGate('checking')
                  retryAuth((count) => count + 1)
                }}
              >
                {t('retry')}
              </Button>
            </>
          ) : (
            <p className={authStyles.subtitle} role="status">
              {t('accountChecking')}
            </p>
          )}
          <DesktopProxyDisclosure />
        </div>
      </main>
    )
  }

  return (
    <>
      <div ref={frameRef} className={styles.frame}>
        {!isMobile ? <TopBar onSearch={openChatSearch} /> : null}
        <div className={styles.workspace}>
          {isMobile ? (
            <MobileSider
              onNewTask={openTask}
              onSearch={openChatSearch}
              onGenerateImage={openImage}
            />
          ) : siderCollapsed ? (
            <CollapsedSider
              onNewTask={openTask}
              onSearch={openChatSearch}
              onGenerateImage={openImage}
            />
          ) : (
            <Sider
              onNewTask={openTask}
              onSearch={openChatSearch}
              onGenerateImage={openImage}
            />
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
              {overlayStage === 'books' ? (
                <BookStudyStageView onBack={clearOverlayStage} />
              ) : overlayStage === 'notes' ? (
                <NotebookStageView />
              ) : overlayStage === 'drill' ? (
                <ExamStageView
                  canSend={!importingHistory && !modelKeyLoading && !drillStreaming}
                  onSend={(command) => {
                    if (!ensureModelConnection()) {
                      return false
                    }
                    const ok = sendMessage(drillSessionId, command)
                    if (ok) {
                      clearOverlayStage()
                      if (desktop) {
                        goToChat()
                      }
                    }
                    return ok
                  }}
                  onBack={clearOverlayStage}
                />
              ) : overlayStage === 'image' ? (
                <ImageGenerationStageView onBack={clearOverlayStage} />
              ) : overlayStage === 'zlibrary' ? (
                <ZlibraryPanel onBack={clearOverlayStage} />
              ) : overlayStage === 'publish' ? (
                <PublishCenter onBack={clearOverlayStage} />
              ) : overlayStage === 'admin' && isAdmin ? (
                <AdminDashboard onBack={clearOverlayStage} />
              ) : taskOpen ? (
                <TaskWorkbench />
              ) : !ready || (activeId !== null && !session) ? (
                <div className={styles.loadingView}>
                  {isMobile ? <MobileHeader /> : null}
                  <div className={styles.loadingState} aria-busy={!(!ready ? initError : sessionLoadError)} role="status" aria-live="polite">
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
                <SessionView key={session.id} session={session} streaming={streaming} />
              ) : (
                <Welcome />
              )}
            </div>
          </main>
          {taskOpen || overlayStage !== 'none' ? null : <SearchPanel />}
        </div>
      </div>
      {searchOpen ? (
        <ChatHistorySearch
          onClose={closeChatSearch}
          onSelect={(result) => {
            closeChatSearch(!isMobile && result.role === 'title')
            clearOverlayStage()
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
      <NotebookDialog />
      <PublishDialog />
      <SettingsDialog onSignOut={authGate === 'signed-in' ? signOut : undefined} />
      <UpdateDialog />
      <Toast />
    </>
  )
}
