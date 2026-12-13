import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  CloudflareImageError,
  cloudflarePromptLimit,
  configureCloudflareImages,
  generateCloudflareImage,
  readCloudflareImageConnection,
  validCloudflareAccountId,
  validCloudflareToken,
  type CloudflareImageConnection,
} from '../../services/api/cloudflareImages.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconMenuOutline20 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import styles from './ImageGenerationDialog.module.css'

const workersAiGuide = 'https://developers.cloudflare.com/workers-ai/get-started/rest-api/'

const errorKey = (error: unknown): TranslationKey =>
  error instanceof CloudflareImageError ? error.key : 'imageGenerationFailed'

function ImageGenerationBody({ onBack }: { onBack?: () => void }) {
  const t = useTranslate()
  const mobile = useIsMobile()
  const fieldId = useId()
  const request = useRef<AbortController>()
  const [connection, setConnection] = useState<CloudflareImageConnection>()
  const [editing, setEditing] = useState(false)
  const [accountId, setAccountId] = useState('')
  const [token, setToken] = useState('')
  const [prompt, setPrompt] = useState('')
  const [pending, setPending] = useState<'loading' | 'saving' | 'generating' | undefined>('loading')
  const [feedback, setFeedback] = useState<TranslationKey>()
  const [result, setResult] = useState<{ url: string; name: string }>()
  const [size, setSize] = useState<{ width: number; height: number }>()
  const preparing = pending === 'loading' || pending === 'saving'
  const configuring = editing || !connection?.accountId

  useEffect(() => {
    const initial = new AbortController()
    void readCloudflareImageConnection(initial.signal)
      .then((saved) => {
        if (!initial.signal.aborted) {
          if (saved) {
            setConnection(saved)
          }
          setPending((current) => (current === 'loading' ? undefined : current))
        }
      })
      .catch((error) => {
        if (!initial.signal.aborted) {
          setPending((current) => (current === 'loading' ? undefined : current))
          setFeedback(errorKey(error))
        }
      })
    return () => {
      initial.abort()
      const active = request.current
      request.current = undefined
      active?.abort()
    }
  }, [])

  useEffect(
    () => () => {
      if (result) {
        URL.revokeObjectURL(result.url)
      }
    },
    [result]
  )

  function beginEditing() {
    setAccountId(connection?.accountId ?? '')
    setToken('')
    setFeedback(undefined)
    setEditing(true)
  }

  const canSubmit =
    !preparing &&
    (configuring
      ? validCloudflareAccountId(accountId) && validCloudflareToken(token)
      : Boolean(prompt.trim()))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.current || !canSubmit) {
      return
    }
    const active = new AbortController()
    request.current = active
    setFeedback(undefined)
    setPending(configuring ? 'saving' : 'generating')
    try {
      if (configuring) {
        const saved = await configureCloudflareImages(accountId, token, active.signal)
        if (!active.signal.aborted) {
          setConnection(saved)
          setToken('')
          setEditing(false)
        }
      } else {
        const jpeg = await generateCloudflareImage(prompt, active.signal)
        if (!active.signal.aborted) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-')
          setSize(undefined)
          setResult({ url: URL.createObjectURL(jpeg), name: 'flux-schnell-' + stamp + '.jpg' })
        }
      }
    } catch (error) {
      if (!active.signal.aborted) {
        setFeedback(errorKey(error))
      }
    } finally {
      if (request.current === active) {
        request.current = undefined
      }
      setPending(undefined)
    }
  }

  return (
    <>
      {onBack && (
        <header className={styles.stageHeader}>
          <div className={styles.headerLeft}>
            {mobile && (
              <IconButton
                size="m"
                icon={<IconMenuOutline20 />}
                aria-label={t('expandSiderbarButton')}
                onClick={openMobileSider}
              />
            )}
            <Button size="m" variant="outlined" onClick={onBack}>
              <TaskIcon name="back" size={14} />
              {t('backToNewChat')}
            </Button>
          </div>
          <div className={styles.headerMeta}>
            <span
              className={`${styles.statusPill} ${connection?.accountId ? styles.statusPillOk : ''}`}
            >
              <span className={styles.dot} aria-hidden="true" />
              {connection?.accountId ? t('imageConnectionSaved') : 'Cloudflare Workers AI'}
            </span>
            {connection?.accountId && !configuring && (
              <button type="button" className={styles.editConnBtn} onClick={beginEditing}>
                {t('imageEditConnection')}
              </button>
            )}
          </div>
        </header>
      )}

      <div className={onBack ? styles.stageScroll : undefined}>
        <div className={onBack ? styles.stageInner : styles.layout}>
          {onBack && (
            <div className={styles.stageIntro}>
              <div>
                <h1>{t('generateImage')}</h1>
                <p className={styles.subtitle}>{t('imageGenSubtitle')}</p>
              </div>
            </div>
          )}

          <form className={styles.layout} onSubmit={submit}>
            {pending === 'loading' && (
              <p className={styles.feedback} role="status">
                {t('imageReadingSettings')}
              </p>
            )}

            {configuring ? (
              <section className={styles.configCard}>
                <div className={styles.configHeader}>
                  <span className={styles.model}>
                    <TaskIcon name="image" size={15} />
                    <span>Cloudflare Workers AI</span>
                  </span>
                  <a
                    className={styles.guide}
                    href={workersAiGuide}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t('imageWorkersAiGuide')}
                  </a>
                </div>
                <div className={styles.field}>
                  <label htmlFor={fieldId + '-account'}>Cloudflare Account ID</label>
                  <input
                    id={fieldId + '-account'}
                    name="cloudflareAccountId"
                    autoComplete="off"
                    value={accountId}
                    onChange={(event) => setAccountId(event.target.value)}
                  />
                </div>
                <div className={styles.field}>
                  <label htmlFor={fieldId + '-token'}>Cloudflare API Token</label>
                  <input
                    id={fieldId + '-token'}
                    name="cloudflareApiToken"
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                  />
                </div>
                <div className={styles.actions}>
                  <Button size="m" type="submit" disabled={!canSubmit}>
                    {t(preparing ? 'imageCheckingConnection' : 'imageSaveConnection')}
                  </Button>
                  {editing && (
                    <Button
                      size="m"
                      variant="outlined"
                      onClick={() => {
                        setEditing(false)
                        setToken('')
                        setFeedback(undefined)
                      }}
                    >
                      {t('cancel')}
                    </Button>
                  )}
                </div>
              </section>
            ) : (
              <section className={styles.composerBox}>
                {!onBack && (
                  <div className={styles.configHeader}>
                    <span className={styles.statusPill}>
                      <span className={styles.dot} aria-hidden="true" />
                      {t('imageConnectionSaved')}
                    </span>
                    <button type="button" className={styles.editConnBtn} onClick={beginEditing}>
                      {t('imageEditConnection')}
                    </button>
                  </div>
                )}
                <div className={styles.composerLabel}>
                  <label htmlFor={fieldId + '-prompt'}>{t('imagePrompt')}</label>
                </div>
                <textarea
                  id={fieldId + '-prompt'}
                  className={styles.composerTextarea}
                  maxLength={cloudflarePromptLimit}
                  placeholder={t('imagePromptPlaceholder')}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                />
                <div className={styles.composerBar}>
                  <span className={styles.modelMeta}>
                    @cf/black-forest-labs/flux-1-schnell ·{' '}
                    {t('imageCharCount', { count: prompt.length })}
                  </span>
                  <div className={styles.actions}>
                    {pending === 'generating' ? (
                      <Button
                        size="m"
                        variant="outlined"
                        onClick={() => request.current?.abort()}
                      >
                        {t('imageStopWaiting')}
                      </Button>
                    ) : (
                      <Button size="m" type="submit" disabled={!canSubmit}>
                        {t('imageRun')}
                      </Button>
                    )}
                  </div>
                </div>
              </section>
            )}

            {feedback && (
              <p className={styles.feedback} role="status">
                {t(feedback)}
              </p>
            )}
          </form>

          <section className={styles.previewCard}>
            <div className={styles.preview} aria-busy={pending === 'generating'}>
              {result ? (
                <img
                  src={result.url}
                  alt={t('imageGeneratedAlt')}
                  onLoad={(event) => {
                    const { naturalWidth: width, naturalHeight: height } = event.currentTarget
                    setSize({ width, height })
                  }}
                  onError={() => {
                    setResult(undefined)
                    setSize(undefined)
                    setFeedback('imageGenerationFailed')
                  }}
                />
              ) : (
                <div className={styles.placeholder}>
                  <TaskIcon name="image" size={26} />
                  {pending !== 'generating' && <p>{t('imagePreviewEmpty')}</p>}
                </div>
              )}
              {pending === 'generating' && (
                <p className={styles.pending} role="status">
                  {t('imageWorking')}
                </p>
              )}
            </div>
            {result && (
              <div className={styles.outputBar}>
                <span className={styles.sizeBadge}>
                  {size ? `${size.width} × ${size.height} · JPEG` : 'JPEG'}
                </span>
                <a className={styles.save} href={result.url} download={result.name}>
                  {t('imageSave')}
                </a>
              </div>
            )}
          </section>
        </div>
      </div>
    </>
  )
}

export function ImageGenerationStageView({ onBack }: { onBack: () => void }) {
  return (
    <section className={styles.stage}>
      <ImageGenerationBody onBack={onBack} />
    </section>
  )
}

export function ImageGenerationDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslate()
  return (
    <Modal
      title={t('generateImage')}
      closable
      className={styles.modal}
      mainClassName={styles.main}
      onClose={onClose}
    >
      <ImageGenerationBody />
    </Modal>
  )
}
