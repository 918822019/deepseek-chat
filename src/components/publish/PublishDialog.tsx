import { useEffect, useMemo, useRef, useState } from 'react'
import qrcode from 'qrcode-generator'
import { openPublishStage } from '../../app/stage.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useReportAccount } from '../../services/reportSharing.js'
import {
  closePublishDialog,
  createPublication,
  formatByteSize,
  generatePublishPasscode,
  PUBLISH_MAX_CONTENT_BYTES,
  refreshPublications,
  RemotePublishError,
  resolvePublishTarget,
  updatePublication,
  usePublishStore,
  type PublishedItem,
  type PublishDraft,
  type PublishKind,
  type PublishTtl,
  type PublishVisibility,
} from '../../services/remotePublish.js'
import { goToChat } from '../../services/tasks/store.js'
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { PublishBackendSettings, PublishHistoryAuth } from './PublishBackendPanel.js'
import styles from './Publish.module.css'

const kindLabelMap: Record<PublishKind, TranslationKey> = {
  task: 'publishKindTask',
  chat: 'publishKindChat',
  notes: 'publishKindNotes',
  book: 'publishKindBook',
}

export function makeShareQrDataUrl(url: string): string {
  if (!url || url.length > 2048) {
    return ''
  }
  for (const level of ['M', 'L'] as const) {
    try {
      const qr = qrcode(0, level)
      qr.addData(url)
      qr.make()
      return qr.createDataURL(5, 16)
    } catch {
      // Retry with lower error correction level, then degrade gracefully.
    }
  }
  return ''
}

export function PublishDialog() {
  const open = usePublishStore((s) => s.dialogOpen)
  const seq = usePublishStore((s) => s.dialogSeq)
  const draft = usePublishStore((s) => s.draft)
  if (!open || !draft) {
    return null
  }
  return <PublishDialogContent key={seq} draft={draft} />
}

function PublishDialogContent({ draft }: { draft: PublishDraft }) {
  const t = useTranslate()
  const items = usePublishStore((s) => s.items)
  const loaded = usePublishStore((s) => s.loaded)
  const config = usePublishStore((s) => s.config)
  const ownHistoryToken = usePublishStore((s) => s.historyToken)
  const reportToken = useReportAccount((s) => s.account?.token ?? '')
  const target = resolvePublishTarget(config)
  const needsHistoryAuth = target.requiresHistoryKey && !ownHistoryToken && !reportToken

  const isEditing = Boolean(draft.editing)
  const matchingExisting = useMemo(() => {
    if (draft.editing) {
      return draft.editing
    }
    if (!draft.sourceRef) {
      return undefined
    }
    return items.find((item) => item.sourceRef === draft.sourceRef)
  }, [draft.editing, draft.sourceRef, items])

  const [kind, setKind] = useState<PublishKind>(draft.editing?.kind ?? draft.kind)
  const [title, setTitle] = useState(draft.editing?.title ?? draft.title)
  const [summary, setSummary] = useState(draft.editing?.summary ?? draft.summary ?? '')
  const [includeThinking, setIncludeThinking] = useState(Boolean(draft.initialIncludeThinking))
  const [content, setContent] = useState(draft.editing?.content ?? draft.content)
  const [showContent, setShowContent] = useState(!draft.content.trim())
  const [updateExisting, setUpdateExisting] = useState(Boolean(draft.editing || matchingExisting))
  const [visibility, setVisibility] = useState<PublishVisibility>(
    draft.editing?.visibility ?? matchingExisting?.visibility ?? 'public'
  )
  const [passcode, setPasscode] = useState('')
  const [ttl, setTtl] = useState<PublishTtl | 'keep'>(() =>
    draft.editing?.expiresAt || matchingExisting?.expiresAt ? 'keep' : 'never'
  )
  const [showSettings, setShowSettings] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [published, setPublished] = useState<{
    item: PublishedItem
    updated: boolean
    passcodeUsed: string
  } | null>(null)
  const active = useRef<AbortController | null>(null)
  const userTouchedTarget = useRef(false)
  const userTouchedVisibility = useRef(false)
  const userTouchedTtl = useRef(false)

  useEffect(() => {
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [])

  // Preload list once when opening dialog with a sourceRef so we can offer in-place update.
  useEffect(() => {
    if (!loaded && draft.sourceRef && !needsHistoryAuth && !target.invalidCustomUrl) {
      const controller = new AbortController()
      void refreshPublications(controller.signal).catch(() => undefined)
      return () => controller.abort()
    }
    return undefined
  }, [loaded, draft.sourceRef, needsHistoryAuth, target.invalidCustomUrl])

  useEffect(() => {
    if (!draft.editing && matchingExisting) {
      if (!userTouchedTarget.current) {
        setUpdateExisting(true)
      }
      if (!userTouchedVisibility.current) {
        setVisibility(matchingExisting.visibility)
      }
      if (!userTouchedTtl.current && matchingExisting.expiresAt) {
        setTtl('keep')
      }
    }
  }, [draft.editing, matchingExisting])

  const contentBytes = useMemo(() => new TextEncoder().encode(content).byteLength, [content])
  const contentTooLarge = contentBytes > PUBLISH_MAX_CONTENT_BYTES
  const qrDataUrl = useMemo(
    () => (published ? makeShareQrDataUrl(published.item.url) : ''),
    [published]
  )

  const handleThinkingToggle = (checked: boolean) => {
    setIncludeThinking(checked)
    if (draft.buildContent) {
      setContent(draft.buildContent({ includeThinking: checked }))
    }
  }

  const handleCancelRequest = () => {
    if (active.current) {
      active.current.abort()
      active.current = null
      setBusy(false)
    } else {
      closePublishDialog()
    }
  }

  const handleSubmit = async () => {
    if (active.current) {
      return
    }
    if (target.invalidCustomUrl) {
      setError(t('publishBackendInvalidUrl'))
      return
    }
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      setError(t('publishTitleRequired'))
      return
    }
    if (!content.trim()) {
      setError(t('publishContentRequired'))
      return
    }
    if (contentTooLarge) {
      setError(t('publishContentTooLarge'))
      return
    }
    const targetSlug = isEditing
      ? draft.editing?.slug
      : updateExisting && matchingExisting
        ? matchingExisting.slug
        : undefined
    const keepingExistingPasscode =
      Boolean(targetSlug) &&
      visibility === 'passcode' &&
      (draft.editing?.visibility === 'passcode' || matchingExisting?.visibility === 'passcode') &&
      passcode.trim().length === 0
    if (visibility === 'passcode' && !keepingExistingPasscode) {
      const cleanedPass = passcode.trim()
      if (cleanedPass.length < 4 || cleanedPass.length > 32) {
        setError(t('publishPasscodeRequired'))
        return
      }
    }

    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError(null)

    try {
      const cleanedPass = passcode.trim()
      const item = targetSlug
        ? await updatePublication(
            targetSlug,
            {
              kind,
              title: cleanTitle,
              summary: summary.trim(),
              content,
              visibility,
              passcode: visibility === 'passcode' && cleanedPass ? cleanedPass : undefined,
              expiresIn: ttl === 'keep' ? undefined : ttl,
              sourceRef: draft.sourceRef ?? draft.editing?.sourceRef ?? '',
            },
            controller.signal
          )
        : await createPublication(
            {
              kind,
              title: cleanTitle,
              summary: summary.trim(),
              content,
              visibility,
              passcode: visibility === 'passcode' ? cleanedPass : undefined,
              expiresIn: ttl === 'keep' ? 'never' : ttl,
              sourceRef: draft.sourceRef ?? '',
            },
            controller.signal
          )
      if (!controller.signal.aborted) {
        setPublished({
          item,
          updated: Boolean(targetSlug),
          passcodeUsed: visibility === 'passcode' ? cleanedPass : '',
        })
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(
          failure instanceof RemotePublishError
            ? failure.message
            : t('reportOperationFailed')
        )
      }
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }

  const copyLink = async (url: string) => {
    showToast({
      key: (await copyText(url)) ? 'publishLinkCopied' : 'copyFailed',
    })
  }

  const copyWithPasscode = async () => {
    if (!published) {
      return
    }
    const text = t('publishShareCopyTemplate', {
      title: published.item.title,
      url: published.item.url,
      passcode: published.passcodeUsed,
    })
    showToast({
      key: (await copyText(text)) ? 'publishShareTextCopied' : 'copyFailed',
    })
  }

  const openCenter = () => {
    closePublishDialog()
    goToChat()
    openPublishStage()
  }

  if (published) {
    return (
      <Modal
        title={t(published.updated ? 'publishUpdatedTitle' : 'publishSuccessTitle')}
        closable
        className={styles.dialog}
        onClose={closePublishDialog}
        footer={
          <div className={styles.footerRow}>
            <button type="button" className={styles.linkBtn} onClick={openCenter}>
              {t('publishOpenCenter')}
            </button>
            <Button size="m" onClick={closePublishDialog}>
              {t('close')}
            </Button>
          </div>
        }
      >
        <div className={styles.successCard}>
          <div className={styles.successHead}>
            <TaskIcon name="check" size={18} />
            <span>{published.item.title}</span>
          </div>
          <div className={styles.urlBox}>
            <input
              readOnly
              className={styles.urlInput}
              value={published.item.url}
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button size="s" onClick={() => void copyLink(published.item.url)}>
              {t('publishCopyLink')}
            </Button>
          </div>
          <div className={styles.buttonRow}>
            <Button
              size="s"
              variant="outlined"
              onClick={() => window.open(published.item.url, '_blank', 'noopener,noreferrer')}
            >
              <TaskIcon name="external" size={14} />
              {t('publishOpenPage')}
            </Button>
            {published.passcodeUsed ? (
              <Button size="s" variant="outlined" onClick={() => void copyWithPasscode()}>
                {t('publishCopyWithPasscode')}
              </Button>
            ) : null}
          </div>
          <div className={styles.qrWrap}>
            {qrDataUrl ? (
              <>
                <img className={styles.qrImage} src={qrDataUrl} alt={t('publishQrAlt')} />
                <span className={styles.hint}>{t('publishQrTitle')}</span>
              </>
            ) : (
              <span className={styles.hint}>{t('publishQrUnavailable')}</span>
            )}
          </div>
          <p className={styles.hint}>{t('publishSuccessHint')}</p>
        </div>
      </Modal>
    )
  }

  const canUpdateInPlace = !isEditing && Boolean(matchingExisting)
  const targetIsUpdate = isEditing || (canUpdateInPlace && updateExisting)
  const existingExpiresAt = targetIsUpdate
    ? (draft.editing?.expiresAt ?? matchingExisting?.expiresAt ?? null)
    : null
  const keepPasscode =
    targetIsUpdate &&
    visibility === 'passcode' &&
    (draft.editing?.visibility === 'passcode' || matchingExisting?.visibility === 'passcode')

  return (
    <Modal
      title={t(isEditing ? 'publishEditTitle' : 'publishDialogTitle')}
      closable
      className={styles.dialog}
      onClose={handleCancelRequest}
      footer={
        <div className={styles.footerRow}>
          <button
            type="button"
            className={styles.linkBtn}
            disabled={busy}
            onClick={() => setShowSettings((value) => !value)}
          >
            {t('publishBackendConfig')}
          </button>
          <div className={styles.buttonRow}>
            <Button size="m" variant="outlined" onClick={handleCancelRequest}>
              {t(busy ? 'publishCancelRequest' : 'cancel')}
            </Button>
            <Button
              size="m"
              disabled={busy || needsHistoryAuth || target.invalidCustomUrl || contentTooLarge}
              onClick={() => void handleSubmit()}
            >
              {busy
                ? t(targetIsUpdate ? 'publishUpdating' : 'publishSubmitting')
                : t(targetIsUpdate ? 'publishUpdateSubmit' : 'publishSubmit')}
            </Button>
          </div>
        </div>
      }
    >
      <div className={styles.form}>
        <div className={styles.badgeRow}>
          <span className={styles.badge}>{t(kindLabelMap[kind])}</span>
          <span
            className={`${styles.badge} ${contentTooLarge ? styles.badgeErr : styles.badgeMuted}`}
          >
            {formatByteSize(contentBytes)}
          </span>
          <span className={`${styles.badge} ${styles.badgeMuted}`}>{target.label}</span>
        </div>

        {showSettings ? <PublishBackendSettings /> : null}
        <PublishHistoryAuth />

        {contentTooLarge ? (
          <p className={styles.errorText} role="alert">
            {t('publishContentTooLarge')}
          </p>
        ) : null}

        {canUpdateInPlace ? (
          <div className={styles.authCard}>
            <label className={styles.field}>
              {t('publishTargetModeLabel')}
              <select
                className={styles.select}
                value={updateExisting ? 'update' : 'new'}
                disabled={busy}
                onChange={(event) => {
                  userTouchedTarget.current = true
                  setUpdateExisting(event.target.value === 'update')
                }}
              >
                <option value="update">{t('publishTargetUpdate')}</option>
                <option value="new">{t('publishTargetNew')}</option>
              </select>
            </label>
            <p className={styles.hint}>{t('publishExistingMatchHint')}</p>
          </div>
        ) : null}

        {!draft.sourceRef && !isEditing ? (
          <label className={styles.field}>
            {t('notesCategory')}
            <select
              className={styles.select}
              value={kind}
              disabled={busy}
              onChange={(event) => setKind(event.target.value as PublishKind)}
            >
              <option value="task">{t('publishKindTask')}</option>
              <option value="chat">{t('publishKindChat')}</option>
              <option value="notes">{t('publishKindNotes')}</option>
              <option value="book">{t('publishKindBook')}</option>
            </select>
          </label>
        ) : null}

        <label className={styles.field}>
          {t('publishTitleLabel')}
          <input
            type="text"
            className={styles.input}
            maxLength={160}
            placeholder={t('publishTitlePlaceholder')}
            value={title}
            disabled={busy}
            onChange={(event) => {
              setTitle(event.target.value)
              setError(null)
            }}
          />
        </label>

        <label className={styles.field}>
          {t('publishSummaryLabel')}
          <input
            type="text"
            className={styles.input}
            maxLength={300}
            placeholder={t('publishSummaryPlaceholder')}
            value={summary}
            disabled={busy}
            onChange={(event) => setSummary(event.target.value)}
          />
        </label>

        <div className={styles.gridTwo}>
          <label className={styles.field}>
            {t('publishVisibilityLabel')}
            <select
              className={styles.select}
              value={visibility}
              disabled={busy}
              onChange={(event) => {
                userTouchedVisibility.current = true
                setVisibility(event.target.value as PublishVisibility)
                setError(null)
              }}
            >
              <option value="public">{t('publishVisibilityPublic')}</option>
              <option value="passcode">{t('publishVisibilityPasscode')}</option>
            </select>
          </label>
          <label className={styles.field}>
            {t('publishExpiryLabel')}
            <select
              className={styles.select}
              value={existingExpiresAt ? ttl : ttl === 'keep' ? 'never' : ttl}
              disabled={busy}
              onChange={(event) => {
                userTouchedTtl.current = true
                setTtl(event.target.value as PublishTtl | 'keep')
              }}
            >
              {existingExpiresAt ? (
                <option value="keep">
                  {t('publishTtlKeep', { time: new Date(existingExpiresAt).toLocaleString() })}
                </option>
              ) : null}
              <option value="never">{t('publishTtlNever')}</option>
              <option value="1d">{t('publishTtl1d')}</option>
              <option value="7d">{t('publishTtl7d')}</option>
              <option value="30d">{t('publishTtl30d')}</option>
              <option value="90d">{t('publishTtl90d')}</option>
            </select>
          </label>
        </div>

        {visibility === 'passcode' ? (
          <label className={styles.field}>
            {t('publishPasscodeLabel')}
            <div className={styles.inlineRow}>
              <input
                type="text"
                className={styles.input}
                maxLength={32}
                autoComplete="off"
                spellCheck={false}
                placeholder={t(
                  keepPasscode ? 'publishPasscodeKeepPlaceholder' : 'publishPasscodePlaceholder'
                )}
                value={passcode}
                disabled={busy}
                onChange={(event) => {
                  setPasscode(event.target.value)
                  setError(null)
                }}
              />
              <Button
                size="s"
                variant="outlined"
                disabled={busy}
                onClick={() => {
                  setPasscode(generatePublishPasscode(8))
                  setError(null)
                }}
              >
                {t('publishPasscodeGenerate')}
              </Button>
            </div>
          </label>
        ) : null}

        {draft.supportsThinkingToggle && draft.buildContent ? (
          <label className={styles.checkRow}>
            <input
              type="checkbox"
              checked={includeThinking}
              disabled={busy}
              onChange={(event) => handleThinkingToggle(event.target.checked)}
            />
            <span>{t('publishIncludeThinking')}</span>
          </label>
        ) : null}

        <div>
          <button
            type="button"
            className={styles.linkBtn}
            onClick={() => setShowContent((value) => !value)}
          >
            {t(showContent ? 'publishContentHide' : 'publishContentToggle')}
          </button>
        </div>

        {showContent ? (
          <label className={styles.field}>
            {t('publishContentLabel')}
            <textarea
              className={styles.textarea}
              value={content}
              disabled={busy}
              onChange={(event) => {
                setContent(event.target.value)
                setError(null)
              }}
            />
          </label>
        ) : null}

        {error ? (
          <p className={styles.errorText} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  )
}
