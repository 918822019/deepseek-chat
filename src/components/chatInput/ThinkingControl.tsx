import clsx from 'clsx'
import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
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
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import { IconCheckOutline16, IconChevronDownOutline14, IconThinkOutline14 } from '../base/icons.js'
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

function NumericSlider({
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
  const step = control.unit === 'tokens' ? 1024 : 1

  return (
    <div className={styles.thinkingPopSection}>
      <input
        type="range"
        min={control.min}
        max={control.max}
        step={step}
        disabled={disabled}
        value={value}
        aria-label={label}
        className={styles.thinkingPopRange}
        onChange={(event) => {
          setInvalid(undefined)
          onValue(Number(event.currentTarget.value))
        }}
      />
      <div className={styles.thinkingPopMeta}>
        <span>{control.min}</span>
        <span>
          {control.unit === 'tokens' ? `${value} Tokens` : `${value} / ${control.max}`}
        </span>
        <span>{control.max}</span>
      </div>
      <label className={styles.thinkingPopNum}>
        <span>{label}</span>
        <input
          type="number"
          inputMode="numeric"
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
        />
      </label>
    </div>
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
  const [expanded, setExpanded] = useState(false)
  const open = expanded && !disabled && 'levels' in reasoning

  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { align: 'start', side: 'top', offset: 8, maxHeight: 380, minSpace: 200 })

  const positioned = Boolean(position)
  useLayoutEffect(() => {
    if (!open) {
      setExpanded(false)
    } else if (positioned) {
      const list = floatingRef.current
      const selected = list?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      const target = selected ?? list?.querySelector('button')
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'nearest' })
    }
  }, [open, positioned, floatingRef])

  const close = () => {
    if (floatingRef.current?.contains(document.activeElement)) {
      anchorRef.current?.focus({ preventScroll: true })
    }
    setExpanded(false)
  }
  useDismiss(open, [anchorRef, floatingRef], close, { captureEscape: true })

  if (!('levels' in reasoning)) {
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

  const numeric = reasoning.kind === 'number' ? reasoning : undefined
  const outdated = saved !== undefined && effort === undefined
  const hint = outdated
    ? t('chatReasoningOutdatedHint')
    : numeric
      ? t(numeric.unit === 'tokens' ? 'reasoningTokensHint' : 'reasoningIntensityHint', {
          min: numeric.min,
          max: numeric.max,
        })
      : t(reasoning.levels.includes('none') ? 'chatReasoningLevels' : 'chatReasoningFixedLevels')

  let summaryText = t('chatReasoningDefault')
  if (outdated) {
    summaryText = t('chatReasoningOutdated')
  } else if (typeof effort === 'number') {
    summaryText =
      effort === -1
        ? t('chatReasoningUnlimited')
        : numeric?.unit === 'tokens'
          ? `${effort} Tok`
          : `${effort}/100`
  } else if (effort !== undefined) {
    const known = reasoningLevels.find((item) => item === effort)
    summaryText = known ? t(labels[known]) : effort
  }

  const active = effort !== undefined && effort !== 'none'
  const sliderValue = typeof effort === 'number' && effort >= 0 ? effort : (numeric?.initial ?? 0)

  return (
    <>
      <Tooltip content={hint}>
        <button
          ref={anchorRef}
          type="button"
          className={clsx(styles.toggle, active && styles.selected)}
          aria-label={t('chatReasoningLabel')}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setExpanded(!expanded)}
        >
          <IconThinkOutline14 />
          <span className={styles.toggleLabel}>
            {t('reasoningChipPrefix')} · {summaryText}
          </span>
          <IconChevronDownOutline14 />
        </button>
      </Tooltip>
      {open &&
        createPortal(
          <div
            ref={floatingRef}
            role="dialog"
            aria-label={t('chatReasoningLabel')}
            className={styles.thinkingPopover}
            onBlur={(event) => {
              const next = event.relatedTarget
              if (next instanceof Node && !event.currentTarget.contains(next) &&
                  !anchorRef.current?.contains(next)) {
                setExpanded(false)
              }
            }}
            style={position ?? { visibility: 'hidden' }}
          >
            <div className={styles.thinkingPopHead}>{t('chatReasoningLabel')}</div>
            <div className={styles.thinkingPopHint}>{hint}</div>
            <div className={styles.thinkingPopList} role="radiogroup">
              <button
                type="button"
                role="radio"
                aria-checked={effort === undefined && !outdated}
                className={clsx(
                  styles.thinkingPopItem,
                  effort === undefined && !outdated && styles.thinkingPopItemActive
                )}
                onClick={() => {
                  setReasoningEffort(key, undefined)
                  if (!numeric) {
                    close()
                  }
                }}
              >
                <span>{t('chatReasoningDefault')}</span>
                {effort === undefined && !outdated ? <IconCheckOutline16 /> : null}
              </button>
              {reasoning.levels.map((level) => {
                const known = reasoningLevels.find((item) => item === level)
                const selected = effort === level
                return (
                  <button
                    key={level}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={clsx(
                      styles.thinkingPopItem,
                      selected && styles.thinkingPopItemActive
                    )}
                    onClick={() => {
                      setReasoningEffort(key, level)
                      if (!numeric) {
                        close()
                      }
                    }}
                  >
                    <span>{known ? t(labels[known]) : level}</span>
                    {selected ? <IconCheckOutline16 /> : null}
                  </button>
                )
              })}
              {numeric?.unit === 'tokens' ? (
                <button
                  type="button"
                  role="radio"
                  aria-checked={effort === -1}
                  className={clsx(
                    styles.thinkingPopItem,
                    effort === -1 && styles.thinkingPopItemActive
                  )}
                  onClick={() => setReasoningEffort(key, -1)}
                >
                  <span>{t('chatReasoningUnlimited')}</span>
                  {effort === -1 ? <IconCheckOutline16 /> : null}
                </button>
              ) : null}
              {numeric ? (
                <button
                  type="button"
                  role="radio"
                  aria-checked={typeof effort === 'number' && effort >= 0}
                  className={clsx(
                    styles.thinkingPopItem,
                    typeof effort === 'number' && effort >= 0 && styles.thinkingPopItemActive
                  )}
                  onClick={() =>
                    setReasoningEffort(
                      key,
                      typeof effort === 'number' && effort >= 0 ? effort : numeric.initial
                    )
                  }
                >
                  <span>
                    {t(numeric.unit === 'tokens' ? 'chatReasoningBudget' : 'chatReasoningCustom')}
                  </span>
                  {typeof effort === 'number' && effort >= 0 ? <IconCheckOutline16 /> : null}
                </button>
              ) : null}
            </div>
            {numeric ? (
              <NumericSlider
                control={numeric}
                value={sliderValue}
                disabled={disabled}
                onValue={(n) => setReasoningEffort(key, n)}
              />
            ) : null}
          </div>,
          document.body
        )}
    </>
  )
}
