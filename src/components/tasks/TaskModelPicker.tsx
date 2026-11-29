import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { connectionFor, type ModelConnection } from '../../services/modelPreferences.js'
import { PROVIDERS, PROVIDER_PRESETS, type ProviderId } from '../../services/api/providers.js'
import { setProviderConfig, useSettings } from '../../services/settings.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import {
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconRefreshOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
} from '../base/icons.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { effectiveModel, useModelCatalog } from '../settings/useModelCatalog.js'
import { TaskIcon } from './TaskIcon.js'
import styles from './TaskEntry.module.css'

function ModelOptions({
  current,
  activeKey,
  close,
}: {
  current: ModelConnection
  activeKey: string | null
  close: () => void
}) {
  const t = useTranslate()
  const [provider, setProvider] = useState(current.provider)
  const [search, setSearch] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const config = provider === current.provider ? current : connectionFor(provider)
  const model = effectiveModel(config)
  const catalog = useModelCatalog(
    provider,
    config.providerBaseUrl,
    provider === current.provider ? activeKey : undefined
  )
  const query = search.trim()
  const choices = [...new Set([model, ...catalog.models].filter(Boolean))]
  const matches = choices.filter((item) => item.toLowerCase().includes(query.toLowerCase()))
  const manual =
    provider !== 'deepseek' &&
    query.length > 0 &&
    query.length <= 256 &&
    !/\s/.test(query) &&
    !choices.includes(query)
  const choose = (value: string) => {
    setProviderConfig({ ...config, providerModel: value })
    close()
  }
  const keys = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) {
      return
    }
    const options = Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>('[role=option]') ?? []
    )
    if (!options.length) {
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const i = options.indexOf(document.activeElement as HTMLButtonElement)
      const next =
        event.key === 'ArrowDown' ? (i + 1) % options.length : i <= 0 ? options.length - 1 : i - 1
      options[next].focus()
    } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault()
      options[0].click()
    }
  }
  return (
    <>
      <div className={styles.menuHead}>
        <select
          aria-label={t('providerLabel')}
          value={provider}
          onChange={(e) => {
            setProvider(e.target.value as ProviderId)
            setSearch('')
          }}
        >
          {PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        {catalog.enabled && (
          <button
            type="button"
            title={t('modelRefresh')}
            aria-label={t('modelRefresh')}
            onClick={catalog.refresh}
          >
            <IconRefreshOutline16 />
          </button>
        )}
      </div>
      <div className={styles.searchModel}>
        <IconSearchOutline16 />
        <input
          autoFocus
          type="search"
          aria-controls={id}
          aria-label={t('modelSearch')}
          placeholder={t('modelSearch')}
          maxLength={256}
          value={search}
          onKeyDown={keys}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div
        className={styles.modelList}
        role="listbox"
        id={id}
        aria-label={t('taskModel')}
        ref={list}
        onKeyDown={keys}
      >
        {matches.map((value) => (
          <button
            key={value}
            type="button"
            role="option"
            aria-selected={
              config.provider === current.provider && value === effectiveModel(current)
            }
            onClick={() => choose(value)}
          >
            <span>{value}</span>
            {config.provider === current.provider && value === effectiveModel(current) && (
              <IconCheckOutline16 />
            )}
          </button>
        ))}
        {manual && (
          <button type="button" role="option" aria-selected={false} onClick={() => choose(query)}>
            <span>{t('modelUseId', { id: query })}</span>
          </button>
        )}
      </div>
      {((!matches.length && !manual) || catalog.notice) && (
        <p role="status" className={styles.modelNotice}>
          {t(catalog.notice ?? 'taskNoMatch')}
        </p>
      )}
      <button
        type="button"
        className={styles.manageModels}
        onClick={() => {
          if (provider !== current.provider) {
            setProviderConfig(config)
          }
          close()
          openSettings('data')
        }}
      >
        <IconSettingsOutline16 />
        {t('modelManage')}
      </button>
    </>
  )
}

export function TaskModelPicker({ className }: { className?: string } = {}) {
  const t = useTranslate()
  const provider = useSettings((s) => s.provider)
  const providerModel = useSettings((s) => s.providerModel)
  const providerBaseUrl = useSettings((s) => s.providerBaseUrl)
  const apiKey = useSettings((s) => s.apiKey)
  const current = { provider, providerModel, providerBaseUrl }
  const model = effectiveModel(current)
  const [open, setOpen] = useState(false)
  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { align: 'end', side: 'bottom', offset: 7, maxHeight: 390, minSpace: 235 })
  const close = () => {
    if (floatingRef.current?.contains(document.activeElement)) {
      anchorRef.current?.focus({ preventScroll: true })
    }
    setOpen(false)
  }
  useDismiss(open, [anchorRef, floatingRef], close, { captureEscape: true })
  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={clsx(styles.modelTrigger, className)}
        aria-label={t('modelChoose')}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={PROVIDER_PRESETS[provider].label + (model ? ' · ' + model : '')}
        onClick={() => setOpen(!open)}
      >
        <TaskIcon name="layers" size={16} />
        <span className={styles.modelLabel}>{t('taskModel')}</span>
        <span className={styles.modelName}>{model || t('modelChoose')}</span>
        <IconChevronDownOutline14 />
      </button>
      {open &&
        createPortal(
          <div
            role="dialog"
            aria-label={t('modelChoose')}
            ref={floatingRef}
            className={styles.modelMenu}
            style={position ?? { visibility: 'hidden' }}
            onBlur={(e) => {
              if (
                e.relatedTarget instanceof Node &&
                !e.currentTarget.contains(e.relatedTarget) &&
                !anchorRef.current?.contains(e.relatedTarget)
              ) {
                setOpen(false)
              }
            }}
          >
            <ModelOptions current={current} activeKey={apiKey} close={close} />
          </div>,
          document.body
        )}
    </>
  )
}
