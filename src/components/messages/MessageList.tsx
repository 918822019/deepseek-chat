import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { IconChevronDownOutline14 } from '../base/icons.js'
import {
  buildMessageVersions,
  getVisibleMessages,
  type MessageVersions,
} from '../../services/chat/branches.js'
import {
  clearMessageReveal,
  selectMessageVersion,
  useChatStore,
} from '../../services/chat/store.js'
import type { Message, Session } from '../../services/chat/types.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { AssistantMessage } from './AssistantMessage.js'
import { ScrollToBottomContext } from './scrollContext.js'
import { UserMessage } from './UserMessage.js'
import styles from './MessageList.module.css'

/**
 * 会话共用可重试的附件上传失败入口，覆盖当前提问与历史消息中的附件。
 * 点击后按失败的回答重新补传附件并请求。
 */
const getUploadRetryId = (messages: Message[], streaming: boolean) => {
  const last = messages.at(-1)
  return !streaming &&
    last?.role === 'assistant' &&
    last.status === 'error' &&
    last.error?.kind === 'upload' &&
    last.error.retryable
    ? last.id
    : null
}

/** 允许浏览器滚动位置的亚像素误差 */
const STICKY_THRESHOLD = 4
const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }

export const MessageList = ({
  session,
  streaming,
  footer,
  jumpTo,
}: {
  session: Session
  streaming: boolean
  footer: React.ReactNode
  jumpTo?: { id: string } | null
}) => {
  const t = useTranslate()
  const importing = useChatStore((state) => state.importingHistory)
  const [away, setAway] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const consumedJump = useRef<typeof jumpTo>(null)
  const returnFrame = useRef<number | null>(null)
  const stickyRef = useRef(true)
  const scrollTopRef = useRef(0)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  const messages = getVisibleMessages(session)
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }
  const revealMessageId = useChatStore((state) =>
    state.activeId === session.id && state.messageToReveal?.ready ? state.messageToReveal.id : null
  )
  const lastMessageId = messages.at(-1)?.id
  const cancelReturn = useCallback(() => {
    if (returnFrame.current !== null) {
      cancelAnimationFrame(returnFrame.current)
      returnFrame.current = null
    }
  }, [])

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (!el || returnFrame.current !== null) {
      return
    }
    // A resize may run before the scroll event from a drag or trackpad.
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    if (el.scrollTop < scrollTopRef.current && distance > STICKY_THRESHOLD) {
      stickyRef.current = false
    }
    if (stickyRef.current) {
      el.scrollTop = el.scrollHeight
      scrollTopRef.current = el.scrollTop
    }
    if (!stickyRef.current && distance <= STICKY_THRESHOLD) {
      stickyRef.current = true
      scrollTopRef.current = el.scrollTop
    }
    setAway(!stickyRef.current && distance > STICKY_THRESHOLD)
  }, [])

  const returnToBottom = () => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    cancelReturn()
    const start = performance.now()
    const from = el.scrollTop
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / 300))
      const end = el.scrollHeight - el.clientHeight
      el.scrollTop = end - (end - from) * (1 - progress) ** 3
      scrollTopRef.current = el.scrollTop
      if (progress < 1) {
        returnFrame.current = requestAnimationFrame(step)
      } else {
        returnFrame.current = null
        stickyRef.current = true
        scrollToBottom()
      }
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      step(start + 300)
    } else {
      returnFrame.current = requestAnimationFrame(step)
    }
  }

  useLayoutEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content) {
      return
    }
    const observer = new ResizeObserver(scrollToBottom)
    observer.observe(content)
    observer.observe(el)
    const onScroll = () => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight
      if (returnFrame.current === null) {
        if (el.scrollTop < scrollTopRef.current && distance > STICKY_THRESHOLD) {
          stickyRef.current = false
        } else if (distance <= STICKY_THRESHOLD && el.scrollTop >= scrollTopRef.current) {
          stickyRef.current = true
        }
      }
      setAway(distance > STICKY_THRESHOLD && !stickyRef.current)
      scrollTopRef.current = el.scrollTop
    }
    const interrupt = () => {
      cancelReturn()
      onScroll()
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', interrupt, { passive: true })
    el.addEventListener('pointerdown', interrupt)
    el.addEventListener('keydown', interrupt)
    return () => {
      cancelReturn()
      observer.disconnect()
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', interrupt)
      el.removeEventListener('pointerdown', interrupt)
      el.removeEventListener('keydown', interrupt)
    }
  }, [cancelReturn, scrollToBottom])

  // 切换版本后将选择器留在原位置，避免回答长短变化导致操作区跳出视口。
  useLayoutEffect(() => {
    cancelReturn()
    const anchor = restoreScrollRef.current
    const scroll = scrollRef.current
    if (anchor && scroll) {
      const switcher = scroll.querySelector<HTMLElement>(
        `[data-message-version="${CSS.escape(anchor.messageId)}"]`
      )
      if (switcher) {
        scroll.scrollTop += switcher.getBoundingClientRect().top - anchor.top
        switcher.focus({ preventScroll: true })
        scrollTopRef.current = scroll.scrollTop
        stickyRef.current = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= STICKY_THRESHOLD
        scrollToBottom()
      }
      restoreScrollRef.current = null
      return
    }
    stickyRef.current = true
    scrollTopRef.current = 0
    scrollToBottom()
  }, [session.id, lastMessageId, scrollToBottom, cancelReturn])

  useEffect(closeSearchPanel, [session.id, lastMessageId])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming || importing) {
        return
      }
      const previous = useChatStore.getState().sessionCache[session.id]
      selectMessageVersion(session.id, messageId)
      if (previous === useChatStore.getState().sessionCache[session.id]) {
        return
      }
      cancelReturn()
      stopReadAloud()
      restoreScrollRef.current = { messageId, top: anchorTop }
      stickyRef.current = false
      closeSearchPanel()
    },
    [session.id, streaming, importing, cancelReturn]
  )

  useLayoutEffect(() => {
    const scroll = scrollRef.current
    const id = revealMessageId ?? (jumpTo !== consumedJump.current ? jumpTo?.id : undefined)
    if (!id || !scroll) {
      return
    }
    const target = scroll.querySelector<HTMLElement>(`[data-chat-message="${CSS.escape(id)}"]`)
    if (target) {
      cancelReturn()
      stickyRef.current = false
      const top =
        scroll.scrollTop +
        target.getBoundingClientRect().top -
        scroll.getBoundingClientRect().top -
        12
      scroll.scrollTo({
        top,
        behavior:
          !revealMessageId && !matchMedia('(prefers-reduced-motion: reduce)').matches
            ? 'smooth'
            : 'instant',
      })
      target.focus({ preventScroll: true })
      if (scroll.scrollTop === Math.min(top, scroll.scrollHeight - scroll.clientHeight)) {
        scrollToBottom()
      }
    }
    consumedJump.current = jumpTo
    if (revealMessageId) {
      clearMessageReveal(session.id, revealMessageId)
    }
  }, [session.id, revealMessageId, jumpTo, cancelReturn, scrollToBottom])

  const lastIndex = messages.length - 1
  const uploadRetryId = getUploadRetryId(messages, streaming)
  return (
    <ScrollToBottomContext.Provider value={scrollToBottom}>
      <div className={styles.container}>
        <div ref={scrollRef} className={styles.scroll}>
          <div ref={contentRef} className={styles.column}>
            {!messages.length && <p role="status">{t('chatEmptyThread')}</p>}
            {messages.map((message, index) =>
              message.role === 'user' ? (
                <UserMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  retryUploadId={uploadRetryId}
                  isFirst={index === 0}
                  isLast={index === lastIndex || index === lastIndex - 1}
                  busy={streaming || importing}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={selectVersion}
                />
              ) : (
                <AssistantMessage
                  key={message.id}
                  sessionId={session.id}
                  studyTrack={message.studyTrack ?? session.studyTrack}
                  message={message}
                  isLast={index === lastIndex}
                  streaming={streaming && index === lastIndex}
                  busy={streaming || importing}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={selectVersion}
                />
              )
            )}
          </div>
        </div>
        <div className={styles.footer}>
          {away && (
            <button
              type="button"
              className={styles.returnButton}
              title={t(streaming ? 'returnToStreaming' : 'returnToBottom')}
              aria-label={t(streaming ? 'returnToStreaming' : 'returnToBottom')}
              onClick={returnToBottom}
            >
              <IconChevronDownOutline14 />
              {streaming && <span className="chat-stream-dot" aria-hidden="true" />}
            </button>
          )}
          {footer}
        </div>
      </div>
    </ScrollToBottomContext.Provider>
  )
}
