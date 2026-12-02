import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { ApiError } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import {
  modelCapabilities,
  reasoningForRequest,
  reasoningPreferenceKey,
} from '../../services/api/modelCapabilities.js'
import { resolveProvider } from '../../services/api/providers.js'
import { selectedChatModel } from '../../services/api/types.js'
import type { StudyCommand } from '../../services/chat/study.js'
import {
  explainExam,
  type CoachMode,
  type CoachReport,
} from '../../services/civilService/examCoach.js'
import { answerLetters, correctAnswers } from '../../services/civilService/bankFiles.js'
import { letters, optionText } from '../../services/civilService/questions.js'
import {
  coachCacheKey,
  readCoachReport,
  saveCoachReport,
  type AnsweredQuestion,
  type PracticeBank,
} from '../../services/civilService/practiceHistory.js'
import { useSettings, type Locale } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Markdown } from '../markdown/Markdown.js'
import { ensureModelConnection, openSettings } from '../settings/settingsDialogState.js'
import styles from './ExamResources.module.css'

type Props = {
  bank: PracticeBank
  items: AnsweredQuestion[]
  mode: CoachMode
  auto?: boolean
  canSend: boolean
  onSend: (command: StudyCommand) => boolean
}
const failureKeys = {
  unauthorized: 'apiKeyInvalidRetry',
  insufficientBalance: 'insufficientBalance',
  rateLimited: 'rateLimited',
  tooLarge: 'examCoachTooLong',
  serverBusy: 'examCoachBusy',
  network: 'examCoachNetwork',
  other: 'examCoachFailed',
} as const

export function ExamCoach(props: Props) {
  const locale = useSettings((s) => s.locale)
  const key = coachCacheKey(props.bank, props.mode, props.items, locale)
  return <CoachSession key={JSON.stringify(key)} {...props} locale={locale} reportKey={key} />
}

function CoachSession(
  props: Props & { locale: Locale; reportKey: ReturnType<typeof coachCacheKey> }
) {
  const t = useTranslate()
  // The component key pins one bank, locale, set of questions and submitted answers for this request.
  const [session] = useState(() => props)
  const { mode, items, bank, reportKey } = session
  const [stage, setStage] = useState<'cache' | 'reading' | 'writing' | 'idle'>('cache')
  const [report, setReport] = useState<CoachReport>()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<TranslationKey>()
  const [unsaved, setUnsaved] = useState(false)
  const [followUp, setFollowUp] = useState('')
  const [needsSetup, setNeedsSetup] = useState(false)
  const active = useRef<AbortController>()
  const configured = useSettings((s) =>
    Boolean(
      s.apiKey && (s.provider !== 'custom' || (s.providerBaseUrl.trim() && s.providerModel.trim()))
    )
  )
  const keyLoading = useSettings((s) => s.modelKeyLoading)

  const generate = useCallback(
    async (signal: AbortSignal) => {
      const settings = useSettings.getState()
      const provider = resolveProvider(settings.provider, {
        baseUrl: settings.providerBaseUrl,
        model: settings.providerModel,
      })
      if (
        !settings.apiKey ||
        settings.modelKeyLoading ||
        (provider && (!provider.baseUrl || !provider.model))
      ) {
        setStage('idle')
        return
      }
      setError(undefined)
      setDraft('')
      setStage('reading')
      try {
        const chatModel = selectedChatModel(settings.providerModel)
        const name = provider?.model ?? chatModel
        const { reasoning } = modelCapabilities(settings.provider, name, settings.providerBaseUrl)
        const result = await explainExam(
          {
            apiKey: settings.apiKey,
            provider,
            chatModel,
            ...reasoningForRequest(
              reasoning,
              settings.thinking,
              settings.reasoningByModel[reasoningPreferenceKey(settings.provider, name)]
            ),
            signal,
          },
          bank,
          mode,
          items,
          session.locale,
          () => {
            if (!signal.aborted) {
              setStage('writing')
            }
          },
          (value) => {
            if (!signal.aborted) {
              setDraft(value)
            }
          }
        )
        signal.throwIfAborted()
        setReport(result)
        const saved = await saveCoachReport(reportKey, items, result).catch(() => false)
        if (!signal.aborted) {
          setUnsaved(!saved)
        }
      } catch (err) {
        if (!signal.aborted) {
          setError(
            err instanceof ApiError && err.localMessage?.key === 'examCoachTooLong'
              ? 'examCoachTooLong'
              : failureKeys[classifyApiError(err)]
          )
        }
      } finally {
        if (!signal.aborted) {
          setDraft('')
          setStage('idle')
        }
      }
    },
    [bank, items, mode, reportKey, session.locale]
  )

  useEffect(() => {
    const controller = new AbortController()
    active.current = controller
    const signal = controller.signal
    void readCoachReport(reportKey)
      .catch(() => undefined)
      .then((cached) => {
        if (signal.aborted) {
          return
        }
        if (cached) {
          setReport(cached)
        }
        if (!cached && session.auto) {
          void generate(signal)
        } else {
          setStage('idle')
        }
      })
    return () => active.current?.abort()
  }, [generate, reportKey, session.auto])

  const start = () => {
    if (!configured) {
      setNeedsSetup(true)
      return
    }
    if (!ensureModelConnection()) {
      return
    }
    active.current?.abort()
    active.current = new AbortController()
    void generate(active.current.signal)
  }
  const cancel = () => {
    active.current?.abort()
    setDraft('')
    setStage('idle')
  }
  const busy = stage === 'reading' || stage === 'writing'
  const visibleText = busy ? draft : report?.text
  const ask = () => {
    if (!report || !followUp.trim()) {
      return
    }
    const questions = items.map(({ number, question: q, attempt }) =>
      [
        t('examCoachNumber', { number }) + ' · ' + q.stem,
        ...q.options.map((_, i) => letters[i] + '. ' + optionText(q, i)),
        t('examAnswerRecord', {
          choice: answerLetters(attempt.choice),
          answer: answerLetters(correctAnswers(q)),
        }),
        q.explanation && t('examCoachSource') + '\n' + q.explanation,
      ]
        .filter(Boolean)
        .join('\n')
    )
    props.onSend({
      track: 'civil-service',
      action: mode === 'review' ? 'review' : 'explain',
      text: [
        bank.name,
        bank.source,
        ...questions,
        t('examCoachPrevious') + '\n' + report.text,
        t('examCoachFollowUp') + '\n' + followUp.trim(),
      ]
        .filter(Boolean)
        .join('\n\n'),
    })
  }

  return (
    <section
      className={styles.coach}
      aria-label={t(mode === 'review' ? 'examCoachGroup' : 'examExplain')}
    >
      {stage === 'idle' && !report && (
        <div className={styles.actions}>
          <Button size="m" variant="outlined" disabled={keyLoading} onClick={start}>
            {t(error ? 'retry' : mode === 'review' ? 'examCoachGroup' : 'examExplain')}
          </Button>
        </div>
      )}
      {needsSetup && !configured && (
        <p role="status">
          {t('examCoachSetupHint')}{' '}
          <Button size="s" variant="outlined" onClick={() => openSettings('connection')}>
            {t('examCoachConnect')}
          </Button>
        </p>
      )}
      {busy && (
        <div className={styles.actions}>
          <span role="status">
            {t(stage === 'reading' ? 'examCoachReading' : 'examCoachWriting')}
          </span>
          <Button size="s" variant="outlined" onClick={cancel}>
            {t('cancel')}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert">
          {t(error)}{' '}
          {error === 'apiKeyInvalidRetry' && (
            <Button size="s" variant="outlined" onClick={() => openSettings('connection')}>
              {t('modelConnection')}
            </Button>
          )}
        </p>
      )}
      {visibleText && (
        <>
          <div className={styles.coachHeading}>
            <h3>{t('examCoachPrevious')}</h3>
            {report && !busy && configured && (
              <Button variant="outlined" size="s" disabled={keyLoading} onClick={start}>
                {t('examCoachRegenerate')}
              </Button>
            )}
          </div>
          <Markdown content={visibleText} cacheKey={reportKey.id} loading={busy} disableLink />
          {report && !busy && (
            <>
              <details className={styles.guide}>
                <summary>
                  {t(report.checks.length ? 'examCoachCalculations' : 'examCoachDetails')}
                </summary>
                {report.checks.map((check, i) => (
                  <p key={i}>
                    {t('examCoachNumber', { number: check.number })} · {check.equation}
                  </p>
                ))}
                <p className={styles.source}>{t('examCoachBy', { model: report.model })}</p>
              </details>
              {unsaved && <p className={styles.source}>{t('examCoachUnsaved')}</p>}
              <form
                className={styles.urlForm}
                onSubmit={(e) => {
                  e.preventDefault()
                  ask()
                }}
              >
                <label className={styles.field}>
                  {t('examCoachFollowUp')}
                  <input
                    value={followUp}
                    onChange={(e) => setFollowUp(e.target.value)}
                    placeholder={t('examCoachFollowHint')}
                  />
                </label>
                <Button
                  type="submit"
                  size="s"
                  variant="outlined"
                  disabled={!props.canSend || !followUp.trim()}
                >
                  {t('examCoachContinue')}
                </Button>
              </form>
            </>
          )}
        </>
      )}
    </section>
  )
}
