import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  bankId,
  bankTemplate,
  parseBankFile,
  validBankName,
  type BankFile,
} from '../../services/civilService/bankFiles.js'
import { importBank } from '../../services/civilService/bankLibrary.js'
import {
  BankFileError,
  fetchBankFile,
  type BankProgress,
} from '../../services/civilService/bankTransfer.js'
import type { ImportedBank } from '../../services/civilService/questions.js'
import { saveBankFile } from '../../services/civilService/saveBankFile.js'
import { Button } from '../base/Button.js'
import styles from './ExamResources.module.css'

export function TransferProgress({ progress }: { progress?: BankProgress }) {
  const t = useTranslate()
  const text = progress
    ? t(progress.unit === 'bytes' ? 'examDownloadKb' : 'examDownloadRows', {
        count: progress.unit === 'bytes' ? Math.ceil(progress.read / 1024) : progress.read,
      })
    : t('examDownloading')
  return (
    <div className={styles.progress} role="status">
      <progress
        aria-label={t('examDownloading')}
        max={progress?.total}
        value={progress?.total ? progress.read : undefined}
      />
      <span>{text}</span>
    </div>
  )
}

export function ExamBankImport({
  imports,
  onDone,
  onClose,
}: {
  imports: ImportedBank[]
  onDone: (bank: ImportedBank) => void
  onClose: () => void
}) {
  const t = useTranslate()
  const picker = useRef<HTMLInputElement>(null)
  const current = useRef<AbortController>()
  const [stage, setStage] = useState<'idle' | 'file' | 'remote' | 'saving'>('idle')
  const [preview, setPreview] = useState<{ file: BankFile; imports: ImportedBank[] }>()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [progress, setProgress] = useState<BankProgress>()
  const [error, setError] = useState<BankFileError>()
  useEffect(
    () => () => {
      current.current?.abort()
      current.current = undefined
    },
    []
  )
  async function read(local?: File) {
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    setError(undefined)
    setPreview(undefined)
    setProgress(undefined)
    setStage(local ? 'file' : 'remote')
    const timer = local ? undefined : setTimeout(() => controller.abort(), 90000)
    try {
      const input =
        local ??
        (await fetchBankFile(url, controller.signal, (value) => {
          if (current.current === controller) {
            setProgress(value)
          }
        }))
      const file = await parseBankFile(input)
      if (current.current !== controller) {
        return
      }
      setName(file.name)
      setPreview({ file, imports })
    } catch (cause) {
      if (current.current === controller) {
        setError(
          cause instanceof BankFileError
            ? cause
            : new BankFileError(local ? 'examFileRead' : 'examUrlFailed')
        )
      }
    } finally {
      clearTimeout(timer)
      if (current.current === controller) {
        current.current = undefined
        setStage('idle')
      }
    }
  }
  const existing = preview?.imports.find((bank) => bank.id === bankId(name))
  async function save() {
    if (!preview || stage !== 'idle') {
      return
    }
    setStage('saving')
    setError(undefined)
    try {
      onDone(await importBank(preview.file, name, existing?.revision))
    } catch (cause) {
      setError(cause instanceof BankFileError ? cause : new BankFileError('examFileStorage'))
      setStage('idle')
    }
  }
  return (
    <section className={styles.bankBox} aria-label={t('examImport')}>
      <h3>{t('examImport')}</h3>
      <div className={styles.actions}>
        <input
          ref={picker}
          type="file"
          hidden
          accept=".json,.jsonl,.csv,.tsv,.xlsx"
          aria-label={t('examPickFile')}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) {
              void read(file)
            }
          }}
        />
        <Button size="m" disabled={stage === 'saving'} onClick={() => picker.current?.click()}>
          {t('examPickFile')}
        </Button>
        <Button size="s" variant="outlined" disabled={stage === 'saving'} onClick={onClose}>
          {t('cancel')}
        </Button>
      </div>
      <details className={styles.guide}>
        <summary>{t('examImportUrl')}</summary>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void read()
          }}
          className={styles.urlForm}
        >
          <label className={styles.field}>
            {t('examUrl')}
            <input
              type="url"
              required
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://…"
            />
          </label>
          <Button type="submit" size="s" variant="outlined" disabled={stage !== 'idle'}>
            {t('examUrlRead')}
          </Button>
        </form>
      </details>
      <details className={styles.guide}>
        <summary>{t('examFormatHelp')}</summary>
        <p>{t('examFileHint')}</p>
        <Button
          size="s"
          variant="outlined"
          onClick={() => {
            void saveBankFile(t('examTemplateName'), bankTemplate, 'csv').catch(() =>
              setError(new BankFileError('examExportError'))
            )
          }}
        >
          {t('examTemplate')}
        </Button>
      </details>
      {stage === 'remote' && <TransferProgress progress={progress} />}
      {stage === 'file' && <p role="status">{t('examReadingFile')}</p>}
      {error && (
        <p role="alert" className={styles.issue}>
          {t(error.key, { row: error.row })}
        </p>
      )}
      {preview && (
        <>
          <label className={styles.field}>
            {t('examBankName')}
            <input
              value={name}
              maxLength={120}
              disabled={stage === 'saving'}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <p>{t('examImportPreview', { count: preview.file.questions.length })}</p>
          <p className={styles.preview}>{preview.file.questions[0].stem}</p>
          {existing && (
            <p role="status">
              {t('examReplaceHint', { name: existing.name, count: existing.count })}
            </p>
          )}
          <Button
            size="m"
            disabled={!validBankName(name) || stage !== 'idle'}
            onClick={() => void save()}
          >
            {t(
              stage === 'saving'
                ? 'examSavingBank'
                : existing
                  ? 'examReplaceBank'
                  : 'examConfirmImport'
            )}
          </Button>
        </>
      )}
    </section>
  )
}
