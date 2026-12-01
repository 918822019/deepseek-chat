import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { selectSession, useChatStore } from '../../services/chat/store.js'
import { sessionDisplayTitle } from '../../services/chat/sessionTitle.js'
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
  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      <div className={styles.welcome}>
        <h1 className={styles.greeting}>{t(studying ? 'studyWelcome' : 'chatWelcome')}</h1>
        <ChatInput sessionId={null} />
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
              <TaskIcon name="history" size={16} />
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
