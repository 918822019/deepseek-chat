import { useRef } from 'react'
import { openBooksStage, openDrillStage } from '../../app/stage.js'
import { BookIcon } from '../books/BookIcon.js'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { EMPTY_DRAFT, getDraft, setDraftText, useDrafts } from '../../services/chat/drafts.js'
import { selectSession, setStudyTrack, useChatStore } from '../../services/chat/store.js'
import { sessionDisplayTitle } from '../../services/chat/sessionTitle.js'
import { getDesktopBridge } from '../../services/desktopBridge.js'
import { goToTasks } from '../../services/tasks/store.js'
import { useSettings } from '../../services/settings.js'
import { IconChevronRightOutline14, IconLinkOutline16 } from '../base/icons.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './Welcome.module.css'

/** 新对话：问候语 + 输入框。桌面端居中；移动端输入框吸底 */
export const Welcome = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const needsKey = useSettings((s) => !s.modelKeyLoading && !s.apiKey)
  const recent = useChatStore((s) => s.sessions[0])
  const importing = useChatStore((s) => s.importingHistory)
  const studying = useChatStore((s) => Boolean(s.newChatStudyTrack))
  const draft = useDrafts((s) => s.drafts.get(null) ?? EMPTY_DRAFT)
  const hasDraftText = Boolean(draft.text.trim())
  const composer = useRef<HTMLDivElement>(null)
  const fill = (text: string) => {
    if (getDraft(null).text || getDraft(null).attachments.length) {
      return
    }
    setDraftText(null, text)
    composer.current?.querySelector('textarea')?.focus({ preventScroll: true })
  }

  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      <div className={styles.welcome}>
        <div className={styles.headerRow}>
          <div className={styles.mark} aria-hidden="true">
            <TaskIcon name={studying ? 'tasks' : 'layers'} size={30} />
          </div>
          <h1 className={styles.greeting}>{t(studying ? 'studyWelcome' : 'chatWelcome')}</h1>
          {studying && hasDraftText ? (
            <span className={styles.draftHint}>{t('studyDraftGuardHint')}</span>
          ) : null}
        </div>
        <div className={styles.composer} ref={composer}>
          <ChatInput sessionId={null} />
        </div>
        {!studying && !draft.text && !draft.attachments.length && !importing && (
          <div className={styles.scenarios} role="group" aria-label={t('welcomeScenarios')}>
            <button
              type="button"
              onClick={() => {
                setStudyTrack(null, 'civil-service')
                openDrillStage(null)
              }}
            >
              <TaskIcon name="tasks" size={19} />
              {t('welcomePractice')}
            </button>
            <button type="button" onClick={() => fill(t('welcomeAnalyzePrompt'))}>
              <TaskIcon name="compare" size={19} />
              {t('welcomeAnalyze')}
            </button>
            <button
              type="button"
              onClick={() => {
                fill(t('welcomeSummarizePrompt'))
                composer.current?.querySelector<HTMLButtonElement>('[data-attach-file]')?.click()
              }}
            >
              <TaskIcon name="file" size={19} />
              {t('welcomeSummarize')}
            </button>
            <button type="button" onClick={() => openBooksStage()}>
              <BookIcon name="shelf" size={19} />
              {t('bookWelcome')}
            </button>
            {getDesktopBridge() && (
              <button type="button" onClick={goToTasks}>
                <TaskIcon name="add" size={19} />
                {t('desktopWorkspace')}
              </button>
            )}
          </div>
        )}
        <div className={styles.utility}>
          {needsKey ? (
            <button
              type="button"
              className={styles.action}
              onClick={() => openSettings('connection')}
            >
              <IconLinkOutline16 />
              <span>{t('addKeyToChat')}</span>
              <IconChevronRightOutline14 />
            </button>
          ) : recent ? (
            <button
              type="button"
              className={styles.action}
              disabled={importing}
              onClick={() => selectSession(recent.id)}
            >
              <TaskIcon name="history" size={14} />
              <span>
                {t('resumeConversation')} · {sessionDisplayTitle(recent) || t('untitledChat')}
              </span>
              <IconChevronRightOutline14 />
            </button>
          ) : null}
          {!isMobile && (
            <span className={styles.shortcuts}>
              {t('sendShortcut')} · {t('newlineShortcut')}
            </span>
          )}
        </div>
        {isMobile ? <div className={styles.caveat}>{t('contentCaveat')}</div> : null}
      </div>
    </div>
  )
}
