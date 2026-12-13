import clsx from 'clsx'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef } from 'react'
import {
  IconBookOutline16,
  IconGlobeLanguageOutline14,
  IconPaperclipOutline16,
  IconSendOutline16,
  IconStopFill16,
} from '../base/icons.js'
import { setPluginSearch, setSearch, useSettings } from '../../services/settings.js'
import { useIsMobile } from '../../app/viewport.js'
import { modelCapabilities } from '../../services/api/modelCapabilities.js'
import { canParseNvidiaPdf, NVIDIA_PDF_OCR_PAGES } from '../../services/api/nvidiaEndpoint.js'
import { getDesktopBridge } from '../../services/desktopBridge.js'
import { usePlugins } from '../../services/plugins.js'
import { researchCatalog } from '../../services/researchTools.js'
import { sendMessage, setStudyTrack, stopReply, useChatStore } from '../../services/chat/store.js'
import type { StudyCommand, StudyTrack } from '../../services/chat/study.js'
import { inlineFileAccept, validateInlineFiles } from '../../services/chat/inlineFiles.js'
import {
  addDraftFiles,
  addDraftScreenshot,
  EMPTY_DRAFT,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  retryDraftAttachment,
  setDraftText,
  useDrafts,
} from '../../services/chat/drafts.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { isLocalAsrActive } from '../../services/speech/engineMode.js'
import { IconButton } from '../base/IconButton.js'
import { Tooltip } from '../base/Tooltip.js'
import { ModelPicker } from '../settings/ModelPicker.js'
import { effectiveModel } from '../settings/useModelCatalog.js'
import { ensureApiKey, ensureModelConnection } from '../settings/settingsDialogState.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { ACCEPT, useUploads } from '../../services/attachments.js'
import { DraftAttachments } from './DraftAttachments.js'
import { ScreenshotButton } from './ScreenshotButton.js'
import { useVoiceInput } from './useVoiceInput.js'
import { VoiceButton } from './VoiceButton.js'
import { Spectrum } from './Spectrum.js'
import { StudyPanel } from './StudyPanel.js'
import { ThinkingControl } from './ThinkingControl.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

/** 聊天输入框，整合学习模式、模型工具、附件与语音输入。 */
export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  // 切换目标时释放录音、转写和 DOM 状态；文字与附件由草稿服务保留。
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

const Input = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const draft = useDrafts((state) => state.drafts.get(sessionId) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const setText = (value: string) => setDraftText(sessionId, value)
  const studyTrack = useChatStore((state) =>
    sessionId === null ? state.newChatStudyTrack : state.sessionCache[sessionId]?.studyTrack
  )
  const studyPanelId = useId()
  const streaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  const nativeTools = useSettings((state) => state.provider === 'deepseek')
  const localAsr = useSettings((state) => state.asrEngine === 'local')
  const draftReady = useUploads(
    (state) => prepareDraftMessage(draft, state.tasks, nativeTools) !== null
  )
  const modelKeyLoading = useSettings((state) => state.modelKeyLoading)
  const model = useSettings(effectiveModel)
  const allowedImages = useSettings(
    (state) => modelCapabilities(state.provider, effectiveModel(state)).images
  )
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  const search = useSettings((state) => (nativeTools ? state.search : state.pluginSearch))
  const hasSearchPlugins = usePlugins(
    (state) => Boolean(getDesktopBridge()) && researchCatalog(state.configs).length > 0
  )
  const attachmentNoticeId = useId()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const togglesRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const toggles = togglesRef.current
    if (!toggles) {
      return
    }

    const updateLabels = () => {
      toggles.classList.remove(styles.collapsedToggles)
      toggles.classList.toggle(styles.collapsedToggles, toggles.scrollWidth > toggles.clientWidth)
    }

    updateLabels()
    const observer = new ResizeObserver(updateLabels)
    observer.observe(toggles)
    // A model's reasoning label can grow without changing the row width.
    const labels = new MutationObserver(updateLabels)
    labels.observe(toggles, { childList: true, characterData: true, subtree: true })
    return () => {
      observer.disconnect()
      labels.disconnect()
    }
  }, [model, t, nativeTools, studyTrack, search])

  const acceptFiles = (files: File[]) => {
    if (files.length === 0 || useChatStore.getState().importingHistory) {
      return
    }
    if (!ensureModelConnection()) {
      return
    }
    const current = useSettings.getState()
    const error = addDraftFiles(
      sessionId,
      files,
      current.provider === 'deepseek' ? current.apiKey : null,
      modelCapabilities(current.provider, effectiveModel(current)).images
    )
    if (error) {
      showToast(error)
    }
  }
  const retryFile = useCallback(
    (id: string) => {
      if (useSettings.getState().provider !== 'deepseek') {
        showToast({ key: 'chatFilesNeedDeepSeek' })
        return
      }
      if (!useChatStore.getState().importingHistory && ensureApiKey()) {
        retryDraftAttachment(sessionId, id, useSettings.getState().apiKey ?? '')
      }
    },
    [sessionId]
  )
  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(sessionId, id)
      }
    },
    [sessionId]
  )
  const dragging = useFileDrop(acceptFiles)

  /** 转写结果插入到光标处，并把光标移到插入内容之后 */
  const voice = useVoiceInput((transcript) => {
    const textarea = textareaRef.current
    const current = getDraft(sessionId).text
    const start = textarea?.selectionStart ?? current.length
    const end = textarea?.selectionEnd ?? current.length
    setText(current.slice(0, start) + transcript + current.slice(end))
    requestAnimationFrame(() => {
      textarea?.focus({ preventScroll: true })
      textarea?.setSelectionRange(start + transcript.length, start + transcript.length)
    })
  })

  // 欢迎页导入后会话 ID 不变，不能依赖卸载取消语音；订阅开始事件也覆盖快速完成的导入。
  const cancelVoice = voice.cancel
  useEffect(
    () =>
      useChatStore.subscribe((state, previous) => {
        if (state.importingHistory && !previous.importingHistory) {
          cancelVoice()
        }
      }),
    [cancelVoice]
  )

  // 移动端录音时用频谱替代输入框内容；桌面端在文本域上方显示脉冲录音状态条
  const recording = voice.status === 'recording'
  const transcribing = voice.status === 'transcribing'
  const studyDisabled = importingHistory || streaming || voice.status !== 'idle'
  const hasHomeDraft = sessionId === null && Boolean(text.trim() || attachments.length)
  const changeTrack = (next: StudyTrack | undefined) => {
    if (next === studyTrack || studyDisabled) {
      return
    }
    setStudyTrack(sessionId, next)
  }
  const placeholder = t(studyTrack ? 'studyAnswerPlaceholder' : 'chatInputPlaceholderChat')
  const attachmentIssue = nativeTools
    ? undefined
    : validateInlineFiles(
        attachments.map((item) => item.file),
        allowedImages
      )
  const nvidiaPdfOcr = useSettings(
    (state) => state.provider === 'nvidia' && canParseNvidiaPdf(state.apiKey, state.providerBaseUrl)
  )
  const showPdfOcrNotice = nvidiaPdfOcr && attachments.some(({ file }) => /\.pdf$/i.test(file.name))
  const searchHint = t(
    nativeTools
      ? 'deactivatedSearchTooltip'
      : hasSearchPlugins
        ? 'chatPluginSearchHint'
        : 'chatSearchNeedsPlugin'
  )

  // 排队、上传中或上传失败的附件都留在输入框，全部上传成功后才能发送
  const canSend =
    !importingHistory &&
    !streaming &&
    !modelKeyLoading &&
    !attachmentIssue &&
    voice.status === 'idle' &&
    draftReady

  const finishSend = () => {
    stopReadAloud()
    if (isMobile) {
      textareaRef.current?.blur()
    } else {
      textareaRef.current?.focus()
    }
  }

  const send = (command?: StudyCommand): boolean => {
    const currentDraft = getDraft(sessionId)
    if (sessionId !== null && Object.hasOwn(useChatStore.getState().streaming, sessionId)) {
      if (currentDraft.text.trim() || currentDraft.attachments.length) {
        showToast({ key: 'chatDraftWhileGenerating' })
      }
      return false
    }
    const current = useSettings.getState()
    const native = current.provider === 'deepseek'
    const fileIssue = native
      ? undefined
      : validateInlineFiles(
          currentDraft.attachments.map((item) => item.file),
          modelCapabilities(current.provider, effectiveModel(current)).images
        )
    if (fileIssue) {
      showToast(fileIssue)
      return false
    }
    if (
      current.modelKeyLoading ||
      useChatStore.getState().importingHistory ||
      voice.status !== 'idle' ||
      !prepareDraftMessage(currentDraft, useUploads.getState().tasks, native)
    ) {
      return false
    }
    // 文本与上传完成态由提交动作读取最新快照，不使用上一次渲染的草稿。
    if (!ensureModelConnection() || !sendMessage(sessionId, command)) {
      return false
    }
    finishSend()
    return true
  }

  return (
    <div
      className={clsx(styles.wrapper, sessionId === null ? styles.home : styles.session)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      {studyTrack && (
        <StudyPanel
          id={studyPanelId}
          sessionId={sessionId}
          track={studyTrack}
          disabled={studyDisabled}
          streaming={streaming}
          shortcutDisabled={hasHomeDraft || modelKeyLoading}
          hasHomeDraft={hasHomeDraft}
          canUseDraft={canSend}
          onTrackChange={changeTrack}
          onSend={(command) => {
            if (command.text === undefined) {
              return !studyDisabled && send(command)
            }
            if (studyDisabled || !ensureModelConnection() || !sendMessage(sessionId, command)) {
              return false
            }
            finishSend()
            return true
          }}
        />
      )}
      {!isMobile && (recording || transcribing) ? (
        <div className={styles.voiceBar} role="status">
          <span className={styles.voiceBarStatus}>
            <span className={styles.voiceBarDot} aria-hidden="true" />
            <span>
              {recording
                ? `${t('voiceInputTimer', { seconds: voice.seconds })} · ${t('voiceMaxSecondsHint')}`
                : t('voiceInputCancel')}
            </span>
          </span>
          <button
            type="button"
            className={styles.voiceBarAction}
            onClick={() => void voice.toggle()}
          >
            {t(recording ? 'voiceInputStop' : 'cancel')}
          </button>
        </div>
      ) : null}
      <DraftAttachments items={attachments} onRetry={retryFile} onRemove={removeFile} />
      {attachmentIssue ? (
        <p id={attachmentNoticeId} role="status" className={styles.attachmentNotice}>
          {t(attachmentIssue.key, attachmentIssue.params)}
        </p>
      ) : showPdfOcrNotice ? (
        <p className={styles.attachmentNotice}>
          {t('chatPdfOcrNotice', { pages: NVIDIA_PDF_OCR_PAGES })}
        </p>
      ) : null}
      <div className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          data-chat-composer
          className={clsx(styles.textarea, recording && isMobile && styles.textareaHidden)}
          placeholder={placeholder}
          aria-label={placeholder}
          rows={sessionId ? 1 : 2}
          // 移动端不自动聚焦，避免一打开就弹出键盘
          autoFocus={!isMobile}
          disabled={importingHistory}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onMouseDown={(event) => {
            // 首次点击时手动聚焦，避免 Safari 把整个页面滚到输入框位置。
            if (isMobile && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey &&
                !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
              event.preventDefault()
              if (!event.repeat) {
                send()
              }
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files)
            if (files.length > 0) {
              if (nativeTools || !event.clipboardData.getData('text/plain')) {
                event.preventDefault()
              }
              acceptFiles(files)
            }
          }}
        />
        {recording && isMobile ? <Spectrum getAnalyser={voice.getAnalyser} /> : null}
        <div className={styles.mirror} aria-hidden>
          {`${text}\n`}
        </div>
      </div>
      <div className={styles.functionRow}>
        <div ref={togglesRef} className={styles.toggles}>
          <Tooltip content={t('studyMode')}>
            <button
              type="button"
              className={clsx(styles.toggle, studyTrack && styles.selected)}
              aria-label={t('studyMode')}
              aria-pressed={Boolean(studyTrack)}
              aria-controls={studyTrack ? studyPanelId : undefined}
              disabled={studyDisabled}
              onClick={(event) => {
                changeTrack(studyTrack ? undefined : 'general')
                if (!studyTrack && event.detail === 0) {
                  requestAnimationFrame(() =>
                    document
                      .getElementById(studyPanelId)
                      ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
                      ?.focus({ preventScroll: true })
                  )
                }
              }}
            >
              <IconBookOutline16 />
              <span className={styles.toggleLabel}>{t('studyMode')}</span>
            </button>
          </Tooltip>
          <ThinkingControl model={model} disabled={importingHistory} />
          <Tooltip content={searchHint}>
            <button
              type="button"
              className={clsx(
                styles.toggle,
                search && (nativeTools || hasSearchPlugins) && styles.selected
              )}
              aria-label={t('search')}
              aria-pressed={search && (nativeTools || hasSearchPlugins)}
              title={searchHint}
              disabled={importingHistory}
              onClick={() => {
                if (nativeTools) {
                  setSearch(!search)
                } else if (hasSearchPlugins) {
                  setPluginSearch(!search)
                } else {
                  showToast({ key: 'chatSearchNeedsPlugin' })
                }
              }}
            >
              <IconGlobeLanguageOutline14 />
              <span className={styles.toggleLabel}>{t('search')}</span>
            </button>
          </Tooltip>
        </div>
        <ModelPicker className={styles.modelPicker} disabled={importingHistory} showNativeSearch />
        <div className={styles.right}>
          <VoiceButton
            status={voice.status}
            disabled={!voice.available || importingHistory}
            serviceHint={nativeTools || localAsr ? undefined : t('chatSpeechUsesDeepSeek')}
            seconds={voice.seconds}
            onClick={() => {
              if (
                voice.status !== 'idle' ||
                (!useChatStore.getState().importingHistory &&
                  (isLocalAsrActive() ||
                    useSettings.getState().provider !== 'deepseek' ||
                    ensureApiKey()))
              ) {
                void voice.toggle()
              }
            }}
          />
          {!importingHistory && typeof navigator.mediaDevices?.getDisplayMedia === 'function' && (
            <ScreenshotButton
              onAttach={(file) => {
                const error = addDraftScreenshot(sessionId, file)
                if (error) {
                  showToast(error)
                }
              }}
            />
          )}
          <IconButton
            size="m"
            tone="primary"
            icon={<IconPaperclipOutline16 />}
            data-attach-file=""
            aria-label={t('uploadFile')}
            tooltip={t(
              nativeTools ? 'uploadFile' : allowedImages ? 'chatAttachTextImages' : 'chatAttachText'
            )}
            disabled={importingHistory}
            onClick={() => ensureModelConnection() && fileInputRef.current?.click()}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            accept={nativeTools ? ACCEPT : inlineFileAccept(allowedImages)}
            onChange={(event) => {
              acceptFiles(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          {streaming && sessionId ? (
            <button
              type="button"
              className={styles.sendButton}
              aria-label={t('chatInputStopButtonTooltip')}
              onClick={() => {
                stopReadAloud()
                stopReply(sessionId)
              }}
            >
              <IconStopFill16 />
            </button>
          ) : (
            <button
              type="button"
              className={clsx(styles.sendButton, !canSend && styles.disabled)}
              aria-label={t('send')}
              disabled={!canSend}
              aria-describedby={attachmentIssue ? attachmentNoticeId : undefined}
              onClick={() => send()}
            >
              <IconSendOutline16 />
            </button>
          )}
        </div>
      </div>
      {dragging ? <DragMask /> : null}
    </div>
  )
}
