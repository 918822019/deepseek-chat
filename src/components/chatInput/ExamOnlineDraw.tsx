import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { appendFishBatch } from '../../services/civilService/bankLibrary.js'
import { BankFileError } from '../../services/civilService/bankTransfer.js'
import {
  canRequestFish,
  fishCredit,
  fishSubjects,
  requestFishBatch,
  type FishSubject,
} from '../../services/civilService/dataFish.js'
import type { ExamQuestion } from '../../services/civilService/questions.js'
import { Button } from '../base/Button.js'
import styles from './ExamResources.module.css'

type Draw = Awaited<ReturnType<typeof appendFishBatch>>

export function ExamOnlineDraw({
  apiKey,
  onKey,
  onBack,
  onDone,
}: {
  apiKey: string
  onKey: (value: string) => void
  onBack: () => void
  onDone: (draw: Draw) => void
}) {
  const t = useTranslate()
  const [available, setAvailable] = useState<boolean>()
  const [subject, setSubject] = useState<FishSubject>('zhice')
  const [stage, setStage] = useState<'idle' | 'loading' | 'saving'>('idle')
  const [error, setError] = useState<TranslationKey>()
  const [unsaved, setUnsaved] = useState<ExamQuestion[]>()
  const active = useRef<AbortController>()
  useEffect(() => {
    const controller = new AbortController()
    void canRequestFish(controller.signal)
      .catch(() => false)
      .then((value) => {
        if (!controller.signal.aborted) {
          setAvailable(value)
        }
      })
    return () => {
      controller.abort()
      active.current?.abort()
    }
  }, [])

  async function draw() {
    if (active.current || !available || (!apiKey.trim() && !unsaved)) {
      return
    }
    const controller = new AbortController()
    active.current = controller
    setError(undefined)
    let rows = unsaved
    try {
      if (!rows) {
        setStage('loading')
        rows = await requestFishBatch(subject, apiKey.trim(), controller.signal)
      }
      controller.signal.throwIfAborted()
      setStage('saving')
      const saved = await appendFishBatch(subject, rows)
      if (!controller.signal.aborted) {
        onDone(saved)
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setUnsaved(rows)
        setError(
          rows ? 'examFishSaveError' : cause instanceof BankFileError ? cause.key : 'examFishFailed'
        )
      }
    } finally {
      active.current = undefined
      if (!controller.signal.aborted) {
        setStage('idle')
      }
    }
  }
  return (
    <section className={styles.bankBox} aria-label={t('examFishBank')}>
      <div className={styles.sectionHeading}>
        <h3>{t('examFishBank')}</h3>
        <button
          type="button"
          className={styles.textButton}
          disabled={stage === 'saving'}
          onClick={onBack}
        >
          {t('examBackToBanks')}
        </button>
      </div>
      {available === undefined ? (
        <p role="status">{t('examPreparing')}</p>
      ) : !available ? (
        <p role="status">{t('examFishUnavailable')}</p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void draw()
          }}
        >
          <label className={styles.field}>
            {t('examSubject')}
            <select
              value={subject}
              disabled={stage !== 'idle' || !!unsaved}
              onChange={(event) => setSubject(event.target.value as FishSubject)}
            >
              {Object.entries(fishSubjects).map(([value, item]) => (
                <option key={value} value={value}>
                  {t(item.label)}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            {t('examFishKey')}
            <input
              type="password"
              value={apiKey}
              autoComplete="off"
              maxLength={512}
              disabled={stage !== 'idle' || !!unsaved}
              onChange={(event) => {
                onKey(event.target.value)
                setError(undefined)
              }}
            />
          </label>
          <p className={styles.source}>
            {t('examFishUsage')}{' '}
            <a href={fishCredit.source} target="_blank" rel="noreferrer">
              {t('examFishAccount')}
            </a>
          </p>
          {error && <p role="alert">{t(error)}</p>}
          <Button
            type="submit"
            size="m"
            disabled={stage !== 'idle' || (!apiKey.trim() && !unsaved)}
          >
            {t(
              stage === 'saving'
                ? 'examSavingBank'
                : stage === 'loading'
                  ? 'examPreparing'
                  : unsaved
                    ? 'examFishRetrySave'
                    : 'examFishDraw'
            )}
          </Button>
        </form>
      )}
    </section>
  )
}
