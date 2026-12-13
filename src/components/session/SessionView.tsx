import { useMemo, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { mockScore, studyReplyText } from '../../services/chat/mockExam.js'
import { sessionDisplayTitle } from '../../services/chat/sessionTitle.js'
import { newChat, summarizeSession, useChatStore } from '../../services/chat/store.js'
import { saveDownload } from '../../services/chat/history/saveArchive.js'
import { copyText } from '../../utils/clipboard.js'
import { studyProfiles } from '../../services/chat/study.js'
import type { Session } from '../../services/chat/types.js'
import { isNoteReply } from '../../services/notebook/organize.js'
import { openPublishDialog } from '../../services/remotePublish.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconEllipsisOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { Modal } from '../base/Modal.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { DailyReportDialog } from '../chatInput/DailyReportDialog.js'
import { MessageList } from '../messages/MessageList.js'
import { openNotebook } from '../notebook/notebookState.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './SessionView.module.css'

/** 会话页：48px 顶部标题栏 + 消息流，输入框吸底 */
export const SessionView = ({ session, streaming }: { session: Session; streaming: boolean }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const title = sessionDisplayTitle(session) || t('untitledChat')
  const [overviewId, setOverviewId] = useState<string | null>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [panel, setPanel] = useState<{
    sessionId: string
    page: 'actions' | 'outline' | 'export'
  } | null>(null)
  const [jumpTo, setJumpTo] = useState<{ sessionId: string; id: string } | null>(null)
  const [includeThinking, setIncludeThinking] = useState(false)
  const page = panel?.sessionId === session.id ? panel.page : null
  const openPanel = (page: 'actions' | 'outline' | 'export') =>
    setPanel({ sessionId: session.id, page })
  const overviewOpen = overviewId === session.id
  const overview = session.overview
  const status = useChatStore((state) => state.overviewStatus[session.id])
  const importing = useChatStore((state) => state.importingHistory)

  const visible = useMemo(() => getVisibleMessages(session), [session])
  const studyTrack = session.studyTrack
  const canOrganize = useMemo(
    () =>
      Boolean(
        studyTrack &&
        visible.some((m) => m.role === 'assistant' && m.studyTrack === studyTrack && isNoteReply(m))
      ),
    [visible, studyTrack]
  )
  const confirmedScore = useMemo(() => {
    if (studyTrack !== 'civil-service') {
      return null
    }
    for (let i = visible.length - 1; i >= 0; i--) {
      const m = visible[i]
      if (m.role === 'assistant') {
        const parsed = mockScore(studyReplyText(m))
        if (parsed) {
          return parsed
        }
      }
    }
    return null
  }, [visible, studyTrack])

  const badge = studyTrack
    ? t(studyProfiles[studyTrack].label) +
      (confirmedScore ? ' · ' + t('reportScore', confirmedScore) : '')
    : undefined
  const questions = useMemo(() => visible.filter((message) => message.role === 'user'), [visible])
  const questionLabel = (message: (typeof questions)[number]) =>
    message.content.trim() || message.files.map((file) => file.name).join(', ') || t('untitledChat')

  const buildMarkdown = (withThinking: boolean) => {
    const singleLine = (text: string) => text.replace(/\s+/g, ' ').trim()
    const turns = visible.flatMap((message) => {
      if (message.role === 'user') {
        return [
          '## ' + t('chatHistorySearchUser'),
          message.content.trim(),
          message.files.map((file) => '- ' + singleLine(file.name)).join('\n'),
        ].filter(Boolean)
      }
      const answer = message.stopReason === 'refusal' ? '' : studyReplyText(message)
      const reasoning = withThinking && message.stopReason !== 'refusal'
        ? message.blocks
            .flatMap((block) => (block.type === 'thinking' ? [block.thinking.trim()] : []))
            .filter(Boolean)
            .join('\n\n')
        : ''
      if (!answer && !reasoning) {
        return []
      }
      return [
        '## ' + t('chatHistorySearchAssistant'),
        reasoning
          ? '> **' +
            t('modelReasoningBadge') +
            '**\n>\n' +
            reasoning
              .split('\n')
              .map((line) => '> ' + line)
              .join('\n')
          : '',
        answer,
      ].filter(Boolean)
    })
    return ['# ' + singleLine(title), ...turns].join('\n\n') + '\n'
  }
  const markdown = () => buildMarkdown(includeThinking)
  const publishSession = () => {
    openPublishDialog({
      kind: 'chat',
      title,
      content: buildMarkdown(false),
      sourceRef: 'chat:' + session.id,
      supportsThinkingToggle: true,
      buildContent: ({ includeThinking: withThinking }) => buildMarkdown(withThinking),
    })
  }
  const exportMarkdown = async (action: 'copy' | 'download') => {
    const contents = markdown()
    if (action === 'copy') {
      const copied = await copyText(contents)
      showToast({ key: copied ? 'copied' : 'copyFailed' })
      return
    }
    const name =
      [...title]
        .filter((char) => char.charCodeAt(0) >= 32)
        .join('')
        .replace(/[<>:"/\\|?*]/g, '_')
        .trim()
        .slice(0, 100) || 'chat'
    try {
      await saveDownload(
        name + '.md',
        new Blob([contents], { type: 'text/markdown' }),
        'text/markdown'
      )
    } catch {
      showToast({ key: 'uxDownloadFailed', type: 'error' })
    }
  }
  const moreButton = (
    <IconButton
      size="m"
      icon={<IconEllipsisOutline16 />}
      aria-label={t('more')}
      aria-haspopup="dialog"
      onClick={() => openPanel('actions')}
    />
  )

  const overviewButton = (
    <Button size="s" variant="outlined" onClick={() => setOverviewId(session.id)}>
      {t('chatOverviewOpen')}
    </Button>
  )

  return (
    <div className={styles.view}>
      {isMobile ? (
        <MobileHeader title={title} subtitle={badge} action={moreButton} />
      ) : (
        <header className={styles.header}>
          <div className={styles.headerLeft}>
            <button type="button" className={styles.backBtn} onClick={newChat}>
              <TaskIcon name="back" size={14} />
              <span>{t('backToNewChat')}</span>
            </button>
            <span className={styles.sep} aria-hidden="true">
              /
            </span>
            <h1 className={styles.title} title={title}>
              {title}
            </h1>
            {badge && <span className={styles.trackBadge}>{badge}</span>}
          </div>
          <div className={styles.headerActions}>
            {studyTrack ? (
              <button
                type="button"
                className={styles.organizeBtn}
                disabled={!canOrganize || streaming}
                title={t(canOrganize ? 'notesOrganize' : 'notesNeedsRound')}
                onClick={() => openNotebook({ page: 'organize', session, track: studyTrack })}
              >
                {t('notesOrganize')}
              </button>
            ) : null}
            {studyTrack === 'civil-service' ? (
              <Button size="s" variant="outlined" onClick={() => setReportOpen(true)}>
                {t('reportTitle')}
              </Button>
            ) : null}
            {overviewButton}
            <Button
              size="s"
              variant="outlined"
              disabled={!visible.length || streaming}
              onClick={publishSession}
            >
              <TaskIcon name="globe" size={14} />
              {t('publishAction')}
            </Button>
            {moreButton}
          </div>
        </header>
      )}
      <MessageList
        session={session}
        streaming={streaming}
        jumpTo={jumpTo?.sessionId === session.id ? jumpTo : null}
        footer={
          <div className={styles.inputContainer}>
            <ChatInput sessionId={session.id} />
            <div className={styles.caveat}>{t('contentCaveat')}</div>
          </div>
        }
      />
      {page === 'actions' && (
        <Modal title={t('more')} closable onClose={() => setPanel(null)}>
          <div className={styles.actionList}>
            {isMobile && (
              <Button
                size="m"
                variant="outlined"
                onClick={() => {
                  setPanel(null)
                  setOverviewId(session.id)
                }}
              >
                {t('chatOverviewOpen')}
              </Button>
            )}
            {isMobile && studyTrack && (
              <Button
                size="m"
                variant="outlined"
                disabled={!canOrganize || streaming}
                onClick={() => {
                  setPanel(null)
                  openNotebook({ page: 'organize', session, track: studyTrack })
                }}
              >
                {t('notesOrganize')}
              </Button>
            )}
            {isMobile && studyTrack === 'civil-service' && (
              <Button
                size="m"
                variant="outlined"
                onClick={() => {
                  setPanel(null)
                  setReportOpen(true)
                }}
              >
                {t('reportTitle')}
              </Button>
            )}
            <Button
              size="m"
              variant="outlined"
              disabled={!questions.length}
              onClick={() => openPanel('outline')}
            >
              {t('chatQuestionOutline')}
            </Button>
            <Button
              size="m"
              variant="outlined"
              disabled={!visible.length}
              onClick={() => {
                setIncludeThinking(false)
                openPanel('export')
              }}
            >
              {t('chatExportMarkdown')}
            </Button>
            <Button
              size="m"
              variant="outlined"
              disabled={!visible.length || streaming}
              onClick={() => {
                setPanel(null)
                publishSession()
              }}
            >
              {t('publishAction')}
            </Button>
          </div>
        </Modal>
      )}
      {page === 'outline' && (
        <Modal title={t('chatQuestionOutline')} closable onClose={() => setPanel(null)}>
          <ol className={styles.questionList}>
            {questions.map((message) => (
              <li key={message.id}>
                <button
                  type="button"
                  onClick={() => {
                    setPanel(null)
                    setJumpTo({ sessionId: session.id, id: message.id })
                  }}
                >
                  {questionLabel(message)}
                </button>
              </li>
            ))}
          </ol>
        </Modal>
      )}
      {page === 'export' && (
        <Modal
          title={t('chatExportMarkdown')}
          closable
          onClose={() => setPanel(null)}
          footer={
            <>
              <Button
                size="m"
                variant="outlined"
                disabled={streaming}
                onClick={() => {
                  const content = markdown()
                  setPanel(null)
                  openPublishDialog({
                    kind: 'chat',
                    title,
                    content,
                    sourceRef: 'chat:' + session.id,
                    supportsThinkingToggle: true,
                    initialIncludeThinking: includeThinking,
                    buildContent: ({ includeThinking: withThinking }) => buildMarkdown(withThinking),
                  })
                }}
              >
                {t('publishAction')}
              </Button>
              <Button size="m" variant="outlined" onClick={() => void exportMarkdown('copy')}>
                {t('copy')}
              </Button>
              <Button size="m" onClick={() => void exportMarkdown('download')}>
                {t('uxDownload')}
              </Button>
            </>
          }
        >
          <label>
            <input
              type="checkbox"
              checked={includeThinking}
              onChange={(event) => setIncludeThinking(event.target.checked)}
            />{' '}
            {t('chatExportThinking')}
          </label>
        </Modal>
      )}
      {reportOpen && studyTrack === 'civil-service' ? (
        <DailyReportDialog onClose={() => setReportOpen(false)} />
      ) : null}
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
