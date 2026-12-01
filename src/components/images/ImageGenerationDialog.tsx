import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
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
import { Modal } from '../base/Modal.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import styles from './ImageGenerationDialog.module.css'

const workersAiGuide = 'https://developers.cloudflare.com/workers-ai/get-started/rest-api/'

const errorKey = (error: unknown) =>
  error instanceof CloudflareImageError ? error.key : 'imageGenerationFailed'

export function ImageGenerationDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslate()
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
      .then(
        (saved) => {
          if (!initial.signal.aborted) {
            setConnection(saved)
          }
        },
        (error: unknown) => {
          if (!initial.signal.aborted) {
            setFeedback(errorKey(error))
          }
        }
      )
      .finally(() => {
        if (!initial.signal.aborted) {
          setPending(undefined)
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
    !pending &&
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
        if (request.current === active) {
          setConnection(saved)
          setToken('')
          setEditing(false)
        }
      } else {
        const jpeg = await generateCloudflareImage(prompt, active.signal)
        if (request.current === active) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-')
          setSize(undefined)
          setResult({ url: URL.createObjectURL(jpeg), name: 'flux-schnell-' + stamp + '.jpg' })
        }
      }
    } catch (error) {
      if (request.current === active) {
        setFeedback(errorKey(error))
      }
    } finally {
      if (request.current === active) {
        request.current = undefined
        setPending(undefined)
      }
    }
  }

  return (
    <Modal
      title={t('generateImage')}
      closable
      className={styles.modal}
      mainClassName={styles.main}
      onClose={onClose}
    >
      <div className={styles.layout}>
        <form className={styles.controls} onSubmit={submit}>
          <div className={styles.model}>
            <strong>FLUX.1 Schnell</strong>
            <span>Cloudflare Workers AI</span>
          </div>
          {pending === 'loading' ? (
            <p className={styles.feedback} role="status">
              {t('imageReadingSettings')}
            </p>
          ) : configuring ? (
            <>
              <label htmlFor={fieldId + '-account'}>Cloudflare Account ID</label>
              <input
                id={fieldId + '-account'}
                name="cloudflareAccountId"
                autoComplete="off"
                spellCheck={false}
                maxLength={64}
                value={accountId}
                onChange={(event) => setAccountId(event.target.value)}
                disabled={preparing}
              />
              <label htmlFor={fieldId + '-token'}>Cloudflare API Token</label>
              <input
                id={fieldId + '-token'}
                name="cloudflareApiToken"
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={256}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                disabled={preparing}
              />
              <a className={styles.guide} href={workersAiGuide} target="_blank" rel="noreferrer">
                {t('imageWorkersAiGuide')}
              </a>
              <div className={styles.actions}>
                <Button size="m" type="submit" disabled={!canSubmit}>
                  {t(preparing ? 'imageCheckingConnection' : 'imageSaveConnection')}
                </Button>
                {editing && (
                  <Button
                    size="m"
                    variant="outlined"
                    disabled={preparing}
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
            </>
          ) : (
            <>
              <div className={styles.connection}>
                <span>{t('imageConnectionSaved')}</span>
                <Button
                  size="s"
                  variant="outlined"
                  onClick={beginEditing}
                  disabled={Boolean(pending)}
                >
                  {t('imageEditConnection')}
                </Button>
              </div>
              <label htmlFor={fieldId + '-prompt'}>{t('imagePrompt')}</label>
              <textarea
                id={fieldId + '-prompt'}
                rows={5}
                maxLength={cloudflarePromptLimit}
                placeholder={t('imagePromptPlaceholder')}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                disabled={pending === 'generating'}
              />
              <div className={styles.actions}>
                {pending === 'generating' ? (
                  <Button size="m" variant="outlined" onClick={() => request.current?.abort()}>
                    {t('imageStopWaiting')}
                  </Button>
                ) : (
                  <Button size="m" type="submit" disabled={!canSubmit}>
                    {t('imageRun')}
                  </Button>
                )}
              </div>
            </>
          )}
          {feedback && (
            <p className={styles.feedback} role="status">
              {t(feedback)}
            </p>
          )}
        </form>
        <div className={styles.output}>
          <div className={styles.preview} aria-busy={pending === 'generating'}>
            {result ? (
              <img
                key={result.url}
                src={result.url}
                alt={t('imageGeneratedAlt')}
                onLoad={(event) => {
                  const { naturalWidth: width, naturalHeight: height } = event.currentTarget
                  setSize({ width, height })
                }}
                onError={() => {
                  setResult(undefined)
                  setSize(undefined)
                  setFeedback('imageResponseInvalid')
                }}
              />
            ) : (
              <div className={styles.placeholder}>
                <TaskIcon name="image" size={29} />
                {pending !== 'generating' && <p>{t('imagePreviewEmpty')}</p>}
              </div>
            )}
            {pending === 'generating' && (
              <p className={styles.pending} role="status">
                {t('imageWorking')}
              </p>
            )}
          </div>
          {result && size && (
            <div className={styles.outputBar}>
              <span>
                {size.width} × {size.height} · JPEG
              </span>
              <a className={styles.save} href={result.url} download={result.name}>
                {t('imageSave')}
              </a>
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
