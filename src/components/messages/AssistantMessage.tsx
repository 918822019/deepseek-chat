import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useMemo, useState } from 'react'
import { IconBookOutline16, IconRefreshOutline16, IconWarningOutline16 } from '../base/icons.js'
import { describeReply } from '../../services/chat/describe.js'
import { canContinueReply } from '../../services/chat/reply.js'
import { searchSummary, sourceExtract } from '../../services/chat/research.js'
import { supportsDesktopProxy } from '../../services/desktopProxy.js'
import { useSettings } from '../../services/settings.js'
import { DesktopProxyField } from '../settings/DesktopProxyField.js'
import { ModelPicker } from '../settings/ModelPicker.js'
import { Modal } from '../base/Modal.js'
import {
  continueReply,
  newChat,
  regenerateReply,
  useChatStore,
  type SearchRetry,
} from '../../services/chat/store.js'
import type { StudyTrack } from '../../services/chat/study.js'
import { excerptNote, isNoteReply } from '../../services/notebook/organize.js'
import { openNotebook } from '../notebook/notebookState.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { ensureModelConnection, openSettings } from '../settings/settingsDialogState.js'
import { modelName } from '../settings/modelChoices.js'
import { showToast } from '../base/toastState.js'
import { numberedReferences, sourceUrl } from '../../services/pluginResults.js'
import { IconButton } from '../base/IconButton.js'
import { Button } from '../base/Button.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { ReadAloudButton } from './ReadAloudButton.js'
import { CopyButton } from './CopyButton.js'
import { ReplyArea } from './ReplyArea.js'
import { useReplyView } from './useReplyView.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  studyTrack,
  message,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  studyTrack?: StudyTrack
  message: AssistantMessageType
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const [proxyOpen, setProxyOpen] = useState(false)
  const modelKeyLoading = useSettings((s) => s.modelKeyLoading)
  const notice = streaming ? null : describeReply(message)
  // 安全拒绝：已下发的思考与正文按协议丢弃，只显示模板答复。
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const waiting = streaming && view.steps.length === 0 && !view.answer && !message.thinking
  const summaryEntry = `${message.id}-summary`
  const research = message.pluginResearch
  const researchStatus = research && searchSummary(research, streaming)
  const pluginSources = research?.sources
  const showResearch = Boolean(
    research &&
    (streaming ||
      Boolean(pluginSources?.length) ||
      message.status !== 'error' ||
      Boolean(responseText) ||
      message.error?.localMessage?.key === 'chatSearchEmptyAnswer')
  )
  const referenceLinks = useMemo(
    () =>
      new Map(
        (pluginSources ?? []).flatMap((source, index) => {
          const url = sourceUrl(source.url)
          return url ? [[index + 1, url.href] as const] : []
        })
      ),
    [pluginSources]
  )
  const copyText =
    responseText && !streaming && !refused && pluginSources?.length
      ? responseText +
        '\n' +
        numberedReferences(
          pluginSources.map((source, index) => ({
            id: 'S' + (index + 1),
            name: source.title,
            url: source.url,
            origin: source.plugin,
          })),
          t('chatPluginSources')
        )
      : responseText || notice?.text
  const regenerate = (retry?: SearchRetry) => {
    if (!ensureModelConnection()) {
      return
    }
    const issue = regenerateReply(sessionId, message.id, retry)
    if (issue) {
      showToast(issue)
      return
    }
    if (!Object.hasOwn(useChatStore.getState().streaming, sessionId)) {
      showToast({ key: 'chatActionFailed', type: 'error' })
      return
    }
    showToast({ key: 'chatRegenerating' })
    stopReadAloud()
  }
  return (
    <div className={styles.message} data-chat-message={message.id} tabIndex={-1}>
      {message.provider && message.model ? (
        <div className={styles.modelHeader}>
          <span className={styles.replyModel} title={message.model}>
            {modelName(message.model)}
          </span>
        </div>
      ) : null}
      {showResearch && research && researchStatus && (
        <details className={styles.pluginActivity}>
          <summary aria-label={t('chatPluginActivity')}>
            {message.studyTrack === 'civil-service' && streaming && research.status === 'searching'
              ? t('examFindingMaterials')
              : t(researchStatus.key, researchStatus.params)}
          </summary>
          <ul>
            {research.activity.map((entry, index) => (
              <li key={index}>{t(entry.key, entry.params)}</li>
            ))}
          </ul>
        </details>
      )}
      {refused ? null : (
        <ReplyArea
          message={message}
          view={view}
          streaming={streaming}
          hasResponse={!!responseText}
        />
      )}
      {answer ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={answer.markdown}
          loading={streaming}
          cacheKey={message.id}
          disableLink={false}
          sources={view.sources}
          references={referenceLinks}
        />
      ) : null}
      {waiting ? (
        <div className={styles.waiting} role="status" aria-label={t('sessionGenerating')}>
          {[0, 1, 2].map((index) => (
            <span key={index} className={styles.waitingDot} />
          ))}
        </div>
      ) : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice ? (
        <div className={styles.notice} role="status">
          <IconWarningOutline16 />
          <span>
            {notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings('connection')}
                >
                  {t('changeApiKey')}
                </button>
              </>
            ) : null}
            {notice.action === 'topUp' ? (
              <>
                {' '}
                <a
                  className={styles.noticeAction}
                  href={TOP_UP_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('topUp')}
                </a>
              </>
            ) : null}
            {notice.action === 'newChat' && (
              <button type="button" className={styles.noticeAction} onClick={newChat}>
                {t('newChat')}
              </button>
            )}
            {(notice.action === 'retry' ||
              notice.action === 'network' ||
              notice.action === 'switchModel') && (
              <span className={styles.recoveryActions}>
                {notice.action === 'network' && (
                  <button
                    type="button"
                    className={styles.noticeAction}
                    onClick={() => {
                      if (supportsDesktopProxy()) {
                        setProxyOpen(true)
                      } else {
                        openSettings('connection')
                      }
                    }}
                  >
                    {t(supportsDesktopProxy() ? 'checkDesktopProxy' : 'checkModelConnection')}
                  </button>
                )}
                {notice.action === 'switchModel' && (
                  <ModelPicker
                    actionLabel={t('switchReplyModel')}
                    disabled={busy}
                    showNativeSearch
                  />
                )}
                <button
                  type="button"
                  className={styles.noticeAction}
                  disabled={busy || modelKeyLoading}
                  onClick={() => regenerate()}
                >
                  {t('retry')}
                </button>
              </span>
            )}
          </span>
        </div>
      ) : null}
      {proxyOpen && (
        <Modal title={t('desktopProxy')} closable onClose={() => setProxyOpen(false)}>
          <DesktopProxyField />
        </Modal>
      )}
      {!streaming && !refused && view.searchResults.length > 0 ? (
        <button
          type="button"
          aria-expanded={panelEntry === summaryEntry}
          className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
          onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
        >
          <SiteThumbnails sources={view.searchResults} />
          <span>
            {t(
              view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
              { count: view.searchResults.length }
            )}
          </span>
        </button>
      ) : null}
      {!!pluginSources?.length && (
        <div className={styles.pluginSources}>
          <strong>{t('chatPluginSources')}</strong>
          <ol>
            {pluginSources.map((source, index) => {
              const url = sourceUrl(source.url)
              const label = `[S${index + 1}] ${source.title}`
              const extracts = [source, ...(source.additional ?? [])]
              return (
                <li key={index}>
                  {url ? (
                    <a href={url.href} target="_blank" rel="noreferrer">
                      {label}
                    </a>
                  ) : (
                    label
                  )}
                  <span>{source.plugin}</span>
                  <details className={styles.pluginExtracts}>
                    <summary>{t('chatSourceExtracts', { count: extracts.length })}</summary>
                    {extracts.map((extract, extractIndex) => {
                      const passage = sourceUrl(extract.url)
                      return (
                        <div key={extractIndex}>
                          <pre>{sourceExtract(extract.text)}</pre>
                          {passage && passage.href !== url?.href && (
                            <a href={passage.href} target="_blank" rel="noreferrer">
                              {t('chatSourcePassage')}
                            </a>
                          )}
                        </div>
                      )
                    })}
                  </details>
                </li>
              )
            })}
          </ol>
        </div>
      )}
      {showResearch && research && !streaming && !refused && (
        <div className={styles.pluginActions}>
          {!!pluginSources?.length && (
            <Button
              variant={message.status === 'error' ? 'primary' : 'outlined'}
              size="s"
              disabled={busy}
              title={t('chatSearchReuseHint')}
              onClick={() => regenerate('reuse')}
            >
              {t(
                message.status === 'error' || message.status === 'stopped'
                  ? 'chatSearchRetry'
                  : 'chatSearchReuse'
              )}
            </Button>
          )}
          <Button variant="outlined" size="s" disabled={busy} onClick={() => regenerate('refresh')}>
            {t('chatSearchRefresh')}
          </Button>
        </div>
      )}
      {streaming ? null : (
        <div className={styles.bottom}>
          <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
            {studyTrack && answer?.text && isNoteReply(message) && (
              <IconButton
                icon={<IconBookOutline16 />}
                tooltip={t('notesCapture')}
                aria-haspopup="dialog"
                onClick={() => {
                  const session = useChatStore.getState().sessionCache[sessionId]
                  if (session) {
                    openNotebook({
                      page: 'edit',
                      ...excerptNote(session, message, answer.text, studyTrack),
                    })
                  }
                }}
              />
            )}
            {copyText ? <CopyButton text={copyText} /> : null}
            {responseText && !refused ? (
              <ReadAloudButton messageId={message.id} text={responseText} />
            ) : null}
            <IconButton
              icon={<IconRefreshOutline16 />}
              tooltip={t('regenerate')}
              tooltipPlacement="bottom"
              disabled={busy || refused || modelKeyLoading}
              onClick={() => regenerate()}
            />
          </div>
          {isLast && canContinueReply(message) ? (
            <Button
              variant="outlined"
              size="s"
              className={styles.continueButton}
              disabled={busy}
              onClick={() => {
                if (!ensureModelConnection()) {
                  return
                }
                const notice = continueReply(sessionId, message.id)
                if (notice) {
                  showToast(notice)
                  return
                }
                stopReadAloud()
              }}
            >
              {t('continueGenerating')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
})
