import qrcode from 'qrcode-generator'
import { useMemo, useRef, useState, type FormEvent } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { AccountAuthError, requestAccountAuth } from '../../services/appAuth.js'
import { useSettings } from '../../services/settings.js'
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import { DesktopProxyDisclosure } from '../settings/DesktopProxyField.js'
import styles from './AppLoginGate.module.css'

type Step = 'email' | 'email-code' | 'setup' | 'totp' | 'recover'

const authErrorMessages = new Map<string, TranslationKey>([
  ['challenge_inactive', 'accountVerificationInactive'],
  ['challenge_expired', 'accountVerificationExpired'],
  ['attempt_limit', 'accountVerificationAttemptsExhausted'],
  ['totp_mismatch', 'accountAuthenticatorMismatch'],
  ['totp_used', 'accountAuthenticatorCodeUsed'],
  ['authenticator_changed', 'accountAuthenticatorChanged'],
])

const downloadUrls = {
  'zh-CN':
    'https://support.microsoft.com/zh-cn/authenticator/download-microsoft-authenticator-in-china',
  'en-US': 'https://support.microsoft.com/en-us/authenticator/download-microsoft-authenticator',
}
const androidApkUrl = 'https://3g.lenovomm.com/w3g/yydownload/com.azure.authenticator/17071'

function makeQr(value: string) {
  const qr = qrcode(0, 'M')
  qr.addData(value)
  qr.make()
  return qr.createDataURL(5, 20)
}

function makeSetupQr(email: string, key: string) {
  const issuer = 'DeepSeek Chat'
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(email.trim().toLowerCase())}`
  const options = new URLSearchParams({ secret: key, algorithm: 'SHA1', digits: '6', period: '30' })
  return makeQr(`otpauth://totp/${label}?${options}&issuer=${encodeURIComponent(issuer)}`)
}

function AuthenticatorDownload({ collapsed }: { collapsed: boolean }) {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const url = downloadUrls[locale]
  const qr = useMemo(() => makeQr(url), [url])
  const download = (
    <div className={styles.download}>
      <img className={styles.downloadQr} src={qr} alt={t('accountAuthenticatorDownloadQr')} />
      <div>
        {!collapsed ? (
          <p className={styles.downloadTitle}>{t('accountAuthenticatorDownload')}</p>
        ) : null}
        <a className={styles.downloadLink} href={url} target="_blank" rel="noopener noreferrer">
          {t('accountAuthenticatorDownloadLink')}
        </a>
        {locale === 'zh-CN' ? (
          <a
            className={styles.downloadLink}
            href={androidApkUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('accountAuthenticatorAndroidApk')}
          </a>
        ) : null}
      </div>
    </div>
  )
  return collapsed ? (
    <details className={`${styles.subtitle} ${styles.downloadDetails}`}>
      <summary>{t('accountAuthenticatorDownload')}</summary>
      {download}
    </details>
  ) : (
    download
  )
}

export function AccountLoginGate({ onSuccess }: { onSuccess: () => void }) {
  const t = useTranslate()
  const [step, setStep] = useState<Step>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState('')
  const [setupKey, setSetupKey] = useState('')
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([])
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed' | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [checkCodeLength, setCheckCodeLength] = useState(false)
  const codeInput = useRef<HTMLInputElement>(null)
  const numericCodeStep = step === 'email-code' || step === 'setup' || step === 'totp'
  const missingDigits = checkCodeLength && numericCodeStep ? 6 - code.length : 0
  const setupQr = useMemo(() => (setupKey ? makeSetupQr(email, setupKey) : ''), [email, setupKey])

  const sendEmail = async () => {
    const result = await requestAccountAuth('email/send', { email })
    if (!result.challenge) {
      throw new Error(t('accountAuthUnavailable'))
    }
    setChallenge(result.challenge)
    setCode('')
    setCheckCodeLength(false)
    setStep('email-code')
  }

  const changeStep = (next: Step) => {
    setCode('')
    setError('')
    setCheckCodeLength(false)
    setStep(next)
  }

  const run = async (action: () => Promise<void>) => {
    setLoading(true)
    setError('')
    try {
      await action()
    } catch (cause) {
      const errorCode = cause instanceof AccountAuthError ? cause.code : undefined
      const message =
        errorCode === 'totp_mismatch' && step === 'setup'
          ? 'accountAuthenticatorSetupMismatch'
          : errorCode && authErrorMessages.get(errorCode)
      const fallback = cause instanceof Error ? cause.message : t('accountAuthUnavailable')
      setError(message ? t(message) : fallback)
    } finally {
      setLoading(false)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (numericCodeStep && code.length < 6) {
      setError('')
      setCheckCodeLength(true)
      codeInput.current?.focus()
      return
    }
    setCheckCodeLength(false)
    void run(async () => {
      switch (step) {
        case 'email':
          await sendEmail()
          break
        case 'email-code':
        case 'recover': {
          const result = await requestAccountAuth(
            step === 'email-code' ? 'email/verify' : 'totp/recover',
            { challenge, code }
          )
          if (!result.challenge) {
            throw new Error(t('accountAuthUnavailable'))
          }
          setChallenge(result.challenge)
          setSetupKey(result.setupKey ?? '')
          changeStep(result.setupKey ? 'setup' : 'totp')
          break
        }
        case 'setup':
        case 'totp': {
          const result = await requestAccountAuth('totp/verify', { challenge, code })
          setSetupKey('')
          if (result.recoveryCodes?.length) {
            setRecoveryCodes(result.recoveryCodes)
          } else {
            onSuccess()
          }
          break
        }
      }
    })
  }

  const reset = () => {
    setChallenge('')
    setSetupKey('')
    changeStep('email')
  }

  if (recoveryCodes.length) {
    return (
      <main className={styles.backdrop}>
        <section className={styles.card} aria-labelledby="account-recovery-codes">
          <h1 className={styles.title} id="account-recovery-codes">
            {t('accountRecoveryCodes')}
          </h1>
          <p className={styles.subtitle}>{t('accountRecoveryCodesDescription')}</p>
          <pre className={styles.recoveryCodes}>{recoveryCodes.join('\n')}</pre>
          {copyStatus ? (
            <p role="status" className={styles.subtitle}>
              {t(copyStatus === 'copied' ? 'accountRecoveryCopied' : 'accountRecoveryCopyFailed')}
            </p>
          ) : null}
          <Button
            size="s"
            variant="outlined"
            onClick={async () => {
              setCopyStatus((await copyText(recoveryCodes.join('\n'))) ? 'copied' : 'failed')
            }}
          >
            {t('accountRecoveryCopy')}
          </Button>
          <Button size="m" onClick={onSuccess}>
            {t('accountRecoverySaved')}
          </Button>
        </section>
      </main>
    )
  }

  const description = {
    email: t('accountSignInDescription'),
    'email-code': t('accountCodeDestination', { destination: email }),
    setup: t('accountAuthenticatorSetup'),
    totp: t('accountAuthenticatorCode'),
    recover: t('accountRecoveryStep'),
  }[step]
  const recoveryStep = step === 'recover'
  return (
    <main className={styles.backdrop}>
      <form className={styles.card} onSubmit={submit} aria-busy={loading}>
        <h1 className={styles.title}>{t('accountSignIn')}</h1>
        <p className={styles.subtitle}>{description}</p>
        {step === 'email' ? (
          <label>
            {t('accountEmail')}
            <input
              className={styles.input}
              type="email"
              autoComplete="email"
              autoFocus
              value={email}
              disabled={loading}
              onChange={(event) => setEmail(event.target.value)}
              required
              maxLength={254}
            />
          </label>
        ) : null}
        {step === 'setup' ? (
          <>
            <img className={styles.setupQr} src={setupQr} alt={t('accountAuthenticatorQr')} />
            <details className={styles.subtitle}>
              <summary>{t('accountAuthenticatorManual')}</summary>
              <code className={styles.setupKey}>{setupKey}</code>
            </details>
          </>
        ) : null}
        {step !== 'email' ? (
          <label key={step}>
            {t(recoveryStep ? 'accountRecoveryCode' : 'accountCode')}
            <input
              ref={codeInput}
              className={styles.input}
              inputMode={recoveryStep ? 'text' : 'numeric'}
              autoComplete={step === 'email-code' ? 'one-time-code' : 'off'}
              autoCapitalize={recoveryStep ? 'characters' : 'none'}
              spellCheck={false}
              autoFocus={step !== 'setup'}
              maxLength={recoveryStep ? 32 : undefined}
              value={code}
              disabled={loading}
              required={recoveryStep}
              aria-invalid={missingDigits > 0 || undefined}
              aria-describedby={missingDigits > 0 ? 'account-code-length' : undefined}
              onChange={(event) =>
                setCode(
                  recoveryStep
                    ? event.target.value
                    : event.target.value.normalize('NFKC').replace(/\D/g, '').slice(0, 6),
                )
              }
            />
          </label>
        ) : null}
        {missingDigits > 0 ? (
          <p id="account-code-length" role="alert" className={styles.error}>
            {t('accountCodeMissingDigits', { count: missingDigits })}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
        <Button size="m" type="submit" disabled={loading}>
          {t(loading ? 'accountWorking' : step === 'email' ? 'accountSendEmail' : 'accountVerify')}
        </Button>
        {step === 'email-code' ? (
          <Button
            size="s"
            variant="outlined"
            disabled={loading}
            onClick={() => void run(sendEmail)}
          >
            {t('accountResend')}
          </Button>
        ) : null}
        {step === 'totp' || recoveryStep ? (
          <Button
            size="s"
            variant="outlined"
            disabled={loading}
            onClick={() => changeStep(recoveryStep ? 'totp' : 'recover')}
          >
            {t(recoveryStep ? 'accountUseAuthenticator' : 'accountUseRecovery')}
          </Button>
        ) : null}
        {step !== 'email' ? (
          <Button size="s" variant="outlined" disabled={loading} onClick={reset}>
            {t('accountRestart')}
          </Button>
        ) : null}
        {step === 'email' || step === 'setup' ? (
          <AuthenticatorDownload collapsed={step === 'setup'} />
        ) : null}
        <DesktopProxyDisclosure />
      </form>
    </main>
  )
}
