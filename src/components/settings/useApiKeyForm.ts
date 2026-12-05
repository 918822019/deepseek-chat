import { useState } from 'react'
import { ApiError, verifyApiKey } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import { apiKeyScope, setApiKey, useSettings } from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'

export const useApiKeyForm = (onSaved?: () => void) => {
  const t = useTranslate()
  const scope = useSettings(apiKeyScope)
  const address = useSettings((s) => s.providerBaseUrl)
  const [draft, setDraft] = useState({ scope, value: '' })
  const value = draft.scope === scope ? draft.value : ''
  const setValue = (value: string) => setDraft({ scope, value })
  const [saving, setSaving] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [feedback, setFeedback] = useState<{
    scope: string
    address: string
    text: string
    error: boolean
  } | null>(null)
  const notice = feedback?.scope === scope && feedback.address === address ? feedback : null
  const notify = (text: string, error: boolean) => setFeedback({ scope, address, text, error })
  const save = async (key: string | null) => {
    if (saving || scope !== apiKeyScope(useSettings.getState())) {
      return
    }
    setSaving(true)
    setFeedback(null)
    try {
      await setApiKey(key)
      if (scope === apiKeyScope(useSettings.getState())) {
        setValue('')
        onSaved?.()
      }
    } catch {
      notify(t('apiKeyStoreFailed'), true)
    } finally {
      setSaving(false)
    }
  }
  const test = async () => {
    const current = useSettings.getState()
    if (!current.apiKey || verifying || apiKeyScope(current) !== scope) {
      return
    }
    setVerifying(true)
    setFeedback(null)
    try {
      const result = await verifyApiKey(current.apiKey)
      if (useSettings.getState().apiKey === current.apiKey) {
        notify(
          t(
            result === 'reply'
              ? 'nvidiaTestPassed'
              : result === 'thinking'
                ? 'nvidiaTestThinking'
                : 'apiKeyTestPassed'
          ),
          false
        )
      }
    } catch (cause) {
      const kind = classifyApiError(cause)
      if (useSettings.getState().apiKey === current.apiKey) {
        notify(
          kind === 'unauthorized'
            ? t('apiKeyInvalid')
            : cause instanceof ApiError && cause.localMessage
              ? t(cause.localMessage.key, cause.localMessage.params)
              : t(kind === 'network' ? 'commonNetworkErrorToast' : 'apiKeyTestFailed'),
          true
        )
      }
    } finally {
      setVerifying(false)
    }
  }
  return {
    value,
    setValue,
    saving,
    verifying,
    notice,
    submit: () => (value.trim() ? save(value.trim()) : Promise.resolve()),
    forget: () => save(null),
    test,
  }
}
