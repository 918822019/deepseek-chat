import { useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import type { Session } from '../../services/chat/types.js'
import { sessionDisplayTitle } from '../../services/chat/sessionTitle.js'
import { summarizeSession, useChatStore } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './SessionView.module.css'

/** 会话页：标题栏（移动端为顶栏）+ 消息列表，输入框吸底 */
export const SessionView = ({ session, streaming }: { session: Session; streaming: boolean }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const title = sessionDisplayTitle(session) || t('untitledChat')
  const [overviewId, setOverviewId] = useState<string | null>(null)
  const overviewOpen = overviewId === session.id
  const overview = session.overview
  const status = useChatStore((state) => state.overviewStatus[session.id])
  const importing = useChatStore((state) => state.importingHistory)
  const overviewButton = (
    <Button size="s" variant="outlined" onClick={() => setOverviewId(session.id)}>
      {t('chatOverviewOpen')}
    </Button>
  )
  return (
    <div className={styles.view}>
      {isMobile ? (
        <MobileHeader title={title} action={overviewButton} />
      ) : (
        <header className={styles.header}>
          <h1 className={styles.title} title={title}>
            {title}
          </h1>
          {overviewButton}
        </header>
      )}
      <MessageList
        session={session}
        streaming={streaming}
        footer={
          <div className={styles.inputContainer}>
            <ChatInput sessionId={session.id} />
            <div className={styles.caveat}>{t('contentCaveat')}</div>
          </div>
        }
      />
      {overviewOpen && (
        <Modal
          title={t('chatOverview')}
          closable
          onClose={() => setOverviewId(null)}
          footer={
            <Button
              size="m"
              disabled={streaming || importing || status === 'chatOverviewWorking'}
              onClick={() => void summarizeSession(session.id)}
            >
              {t(overview ? 'chatOverviewRefresh' : 'chatOverviewGenerate')}
            </Button>
          }
        >
          <div className={styles.overviewBody}>
            {overview ? (
              overview.sentences.map((sentence) => <p key={sentence}>{sentence}</p>)
            ) : status ? null : (
              <p>{t(streaming ? 'chatOverviewWaitForReply' : 'chatOverviewHint')}</p>
            )}
            {status && (
              <p className={styles.overviewStatus} role="status">
                {t(status)}
              </p>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}
