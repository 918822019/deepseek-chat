import clsx from 'clsx'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  modelCapabilities,
  reasoningPreferenceKey,
  supportedEffort,
  type ReasoningEffort,
} from '../../services/api/modelCapabilities.js'
import { setReasoningEffort, setThinking, useSettings } from '../../services/settings.js'
import { IconChevronDownOutline14, IconThinkOutline14 } from '../base/icons.js'
import { Tooltip } from '../base/Tooltip.js'
import styles from './ChatInput.module.css'

const effortLabels: Record<ReasoningEffort, TranslationKey> = {
  none: 'chatReasoningOff',
  low: 'chatReasoningLow',
  medium: 'chatReasoningMedium',
  high: 'chatReasoningHigh',
  max: 'chatReasoningMax',
}

export function ThinkingControl({ model, disabled }: { model: string; disabled: boolean }) {
  const t = useTranslate()
  const provider = useSettings((state) => state.provider)
  const baseUrl = useSettings((state) => state.providerBaseUrl)
  const { reasoning } = modelCapabilities(provider, model, baseUrl)
  const key = reasoningPreferenceKey(provider, model)
  const effort = useSettings((state) => supportedEffort(reasoning, state.reasoningByModel[key]))
  const thinking = useSettings((state) => state.thinking)

  if ('levels' in reasoning) {
    const hint = t(
      reasoning.levels.includes('none') ? 'chatReasoningLevels' : 'chatReasoningFixedLevels'
    )
    return (
      <Tooltip content={hint}>
        <label
          className={clsx(
            styles.toggle,
            styles.thinkingSelect,
            effort && effort !== 'none' && styles.selected
          )}
          title={hint}
        >
          <IconThinkOutline14 />
          <select
            aria-label={t('chatReasoningLabel')}
            disabled={disabled}
            value={effort ?? ''}
            onChange={(event) =>
              setReasoningEffort(key, reasoning.levels.find((level) => level === event.target.value))
            }
          >
            <option value="">{t('chatReasoningDefault')}</option>
            {reasoning.levels.map((level) => (
              <option key={level} value={level}>
                {t(effortLabels[level])}
              </option>
            ))}
          </select>
          <IconChevronDownOutline14 />
        </label>
      </Tooltip>
    )
  }

  if (reasoning.kind === 'native' || reasoning.kind === 'template') {
    const hint = t('deactivatedThinkTooltip')
    return (
      <Tooltip content={hint}>
        <button
          type="button"
          className={clsx(styles.toggle, thinking && styles.selected)}
          aria-label={t('thinkingSwitch')}
          aria-pressed={thinking}
          title={hint}
          disabled={disabled}
          onClick={() => setThinking(!thinking)}
        >
          <IconThinkOutline14 />
          <span className={styles.toggleLabel}>{t('thinkingSwitch')}</span>
        </button>
      </Tooltip>
    )
  }

  const always = reasoning.kind === 'always'
  const label = t(always ? 'chatThinkingAlways' : 'chatReasoningDefault')
  const hint = t(always ? 'chatThinkingAlwaysHint' : 'chatThinkingProvider')
  return (
    <Tooltip content={hint}>
      <span
        className={clsx(styles.toggle, styles.thinkingStatus)}
        title={hint}
        aria-label={label}
        tabIndex={0}
      >
        <IconThinkOutline14 />
        <span className={styles.toggleLabel}>{label}</span>
      </span>
    </Tooltip>
  )
}
