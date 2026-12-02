import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  cancelBankDownload,
  startBankDownload,
  useDownloads,
} from '../../services/civilService/bankLibrary.js'
import {
  banks,
  dataLicense,
  isBank,
  warmupId,
  type Bank,
  type ImportedBank,
} from '../../services/civilService/questions.js'
import { warmupQuestions } from '../../services/civilService/warmup.js'
import { Button } from '../base/Button.js'
import { IconChevronRightOutline14 } from '../base/icons.js'
import { ExamBankImport, TransferProgress } from './ExamBankImport.js'
import { ExamOnlineDraw } from './ExamOnlineDraw.js'
import styles from './ExamResources.module.css'

export function ExamBankChooser({
  active,
  ids,
  imports,
  onChoose,
  onImport,
  onBack,
  apiKey,
  onKey,
}: {
  active: string
  ids: string[]
  imports: ImportedBank[]
  onChoose: (id: string) => void
  onImport: (bank: ImportedBank, batch?: { added: number; first: string }) => void
  onBack: () => void
  apiKey: string
  onKey: (value: string) => void
}) {
  const t = useTranslate()
  const jobs = useDownloads()
  const [pending, setPending] = useState<Bank>()
  const [page, setPage] = useState<'list' | 'import' | 'draw'>('list')
  const transfer = pending && jobs[pending]?.state
  useEffect(() => {
    if (pending && (transfer === 'saved' || transfer === 'memory')) {
      onChoose(pending)
    }
  }, [onChoose, pending, transfer])

  const sources = [
    {
      id: warmupId,
      title: t('examWarmup'),
      description: t('examWarmupDescription', { count: warmupQuestions.length }),
    },
    ...Object.entries(banks).map(([id, bank]) => ({
      id,
      title: t(bank.label),
      description: t(bank.description),
    })),
    ...imports.map((bank) => ({
      id: bank.id,
      title: bank.name,
      description: t(
        bank.id.startsWith('online:shujuyu:') ? 'examOnlineCount' : 'examImportedCount',
        { count: bank.count }
      ),
    })),
  ]
  if (page === 'draw') {
    return (
      <ExamOnlineDraw
        apiKey={apiKey}
        onKey={onKey}
        onBack={() => setPage('list')}
        onDone={(draw) => onImport(draw.bank, draw)}
      />
    )
  }
  if (page === 'import') {
    return <ExamBankImport imports={imports} onDone={onImport} onClose={() => setPage('list')} />
  }
  return (
    <section aria-label={t('examBank')}>
      <div className={styles.sectionHeading}>
        <h3>{t('examBank')}</h3>
        <button type="button" className={styles.textButton} onClick={onBack}>
          {t('examCoachBack')}
        </button>
      </div>
      <div className={styles.actions}>
        <Button
          size="s"
          variant="outlined"
          onClick={() => {
            setPending(undefined)
            setPage('draw')
          }}
        >
          {t('examFishBank')}
        </Button>
        <Button
          size="s"
          variant="outlined"
          onClick={() => {
            setPending(undefined)
            setPage('import')
          }}
        >
          {t('examImport')}
        </Button>
      </div>
      <ul className={styles.bankList}>
        {sources.map(({ id, title, description }) => {
          const online = isBank(id) ? id : undefined
          const job = online && jobs[online]
          const ready = !online || ids.includes(id) || Boolean(job?.rows)
          const busy = job?.state === 'loading' || job?.state === 'saving'
          return (
            <li key={id}>
              <button
                type="button"
                className={styles.bankRow}
                disabled={!ready && busy}
                onClick={() => {
                  if (online && !ready) {
                    setPending(online)
                    void startBankDownload(online)
                  } else {
                    onChoose(id)
                  }
                }}
              >
                <span>
                  <strong>{title}</strong>
                  <small>{description}</small>
                </span>
                <span className={styles.bankAction}>
                  {t(
                    busy && !ready
                      ? 'examPreparing'
                      : ready
                        ? active === id
                          ? 'examContinueBank'
                          : 'examStartBank'
                        : 'examDownload'
                  )}
                  <IconChevronRightOutline14 />
                </span>
              </button>
              {online && busy && (
                <div className={styles.actions}>
                  <TransferProgress progress={job.progress} />
                  {job.state === 'loading' && (
                    <Button
                      size="s"
                      variant="outlined"
                      onClick={() => {
                        if (pending === online) {
                          setPending(undefined)
                        }
                        cancelBankDownload(online)
                      }}
                    >
                      {t('examCancelDownload')}
                    </Button>
                  )}
                </div>
              )}
              {!ready && job?.state === 'failed' && <p role="alert">{t('examBankFailed')}</p>}
              {job?.state === 'cancelled' && <p role="status">{t('examDownloadCancelled')}</p>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function ExamBankSources() {
  const t = useTranslate()
  return (
    <details className={styles.guide}>
      <summary>{t('examBankSource')}</summary>
      <p>{t('examWarmupDescription', { count: warmupQuestions.length })}</p>
      {Object.values(banks).map((bank) => (
        <p key={bank.name}>
          {t(bank.label)} ·{' '}
          <a href={bank.source} target="_blank" rel="noreferrer">
            {bank.author}
          </a>
          {' · '}
          <a href={dataLicense} target="_blank" rel="noreferrer">
            {t('examLicense')}
          </a>
        </p>
      ))}
    </details>
  )
}
