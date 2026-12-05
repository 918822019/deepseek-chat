import clsx from 'clsx'
import { useState, useSyncExternalStore } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  modelCapabilities,
  reasoningPreferenceKey,
  supportedEffort,
  type ReasoningControl,
} from '../../services/api/modelCapabilities.js'
import { reasoningLevels, type BuiltinLevel } from '../../services/api/reasoningValue.js'
import { catalogRevision, subscribeReasoningCatalog } from '../../services/api/reasoningCatalog.js'
import { setReasoningEffort, useSettings } from '../../services/settings.js'
import { IconChevronDownOutline14, IconThinkOutline14 } from '../base/icons.js'
import { Tooltip } from '../base/Tooltip.js'
import styles from './ChatInput.module.css'

const labels: Record<BuiltinLevel, TranslationKey> = {
  none: 'chatReasoningOff',
  on: 'chatReasoningOn',
  adaptive: 'chatReasoningAdaptive',
  minimal: 'chatReasoningMinimal',
  low: 'chatReasoningLow',
  medium: 'chatReasoningMedium',
  high: 'chatReasoningHigh',
  xhigh: 'chatReasoningXHigh',
  max: 'chatReasoningMax',
}

function NumericField({
  control,
  value,
  disabled,
  onValue,
}: {
  control: Extract<ReasoningControl, { kind: 'number' }>
  value: number
  disabled: boolean
  onValue: (value: number) => void
}) {
  const t = useTranslate()
  const [invalid, setInvalid] = useState<string>()
  const label = t(control.unit === 'tokens' ? 'chatReasoningTokens' : 'chatReasoningNumber')
  const range = t('chatReasoningRange', { min: control.min, max: control.max })
  return (
    <label className={styles.thinkingNumber} title={label + ' · ' + range}>
      <input
        type="number"
        inputMode="numeric"
        aria-label={label}
        aria-invalid={invalid !== undefined}
        min={control.min}
        max={control.max}
        step={1}
        disabled={disabled}
        value={invalid ?? value}
        onChange={(event) => {
          const { value: raw, valueAsNumber: n, validity } = event.currentTarget
          if (raw && validity.valid && Number.isInteger(n)) {
            setInvalid(undefined)
            onValue(n)
          } else {
            setInvalid(raw)
          }
        }}
        onBlur={() => setInvalid(undefined)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }}
      />
      <span>{control.unit === 'tokens' ? 'tokens' : '/ 100'}</span>
    </label>
  )
}

export function ThinkingControl({ model, disabled }: { model: string; disabled: boolean }) {
  const t = useTranslate()
  const provider = useSettings((state) => state.provider)
  const baseUrl = useSettings((state) => state.providerBaseUrl)
  useSyncExternalStore(subscribeReasoningCatalog, catalogRevision, catalogRevision)
  const { reasoning } = modelCapabilities(provider, model, baseUrl)
  const key = reasoningPreferenceKey(provider, model, baseUrl)
  const saved = useSettings((state) => state.reasoningByModel[key])
  const effort = supportedEffort(reasoning, saved)

  if ('levels' in reasoning) {
    const numeric = reasoning.kind === 'number' ? reasoning : undefined
    const outdated = saved !== undefined && effort === undefined
    const hint = outdated
      ? t('chatReasoningOutdatedHint')
      : numeric
        ? t(numeric.unit === 'tokens' ? 'chatReasoningBudgetHint' : 'chatReasoningNumberHint', {
            min: numeric.min,
            max: numeric.max,
          })
        : t(reasoning.levels.includes('none') ? 'chatReasoningLevels' : 'chatReasoningFixedLevels')
    const selection = outdated
      ? '_previous'
      : typeof effort === 'number'
        ? effort === -1
          ? 'unlimited'
          : 'custom'
        : (effort ?? '')
    return (
      <>
        <Tooltip content={hint}>
          <label
            className={clsx(
              styles.toggle,
              styles.thinkingSelect,
              effort !== undefined && effort !== 'none' && styles.selected
            )}
            title={hint}
          >
            <IconThinkOutline14 />
            <select
              aria-label={t('chatReasoningLabel')}
              disabled={disabled}
              value={selection}
              onChange={(event) => {
                const v = event.target.value
                const choice =
                  numeric && v === 'custom'
                    ? numeric.initial
                    : numeric?.unit === 'tokens' && v === 'unlimited'
                      ? -1
                      : supportedEffort(reasoning, v)
                setReasoningEffort(key, choice)
              }}
            >
              {outdated && (
                <option value="_previous" disabled>
                  {t('chatReasoningOutdated')}
                </option>
              )}
              <option value="">{t('chatReasoningDefault')}</option>
              {reasoning.levels.map((level) => {
                const known = reasoningLevels.find((item) => item === level)
                return (
                  <option key={level} value={level}>
                    {known ? t(labels[known]) : level}
                  </option>
                )
              })}
              {numeric && (
                <option value="custom">
                  {t(numeric.unit === 'tokens' ? 'chatReasoningBudget' : 'chatReasoningCustom')}
                </option>
              )}
              {numeric?.unit === 'tokens' && (
                <option value="unlimited">{t('chatReasoningUnlimited')}</option>
              )}
            </select>
            <IconChevronDownOutline14 />
          </label>
        </Tooltip>
        {numeric && typeof effort === 'number' && effort >= 0 && (
          <NumericField
            key={key}
            control={numeric}
            value={effort}
            disabled={disabled}
            onValue={(n) => setReasoningEffort(key, n)}
          />
        )}
      </>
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
