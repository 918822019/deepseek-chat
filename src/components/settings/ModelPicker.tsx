import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { modelCapabilities } from '../../services/api/modelCapabilities.js'
import { connectionFor, type ModelConnection } from '../../services/modelPreferences.js'
import { PROVIDER_PRESETS, type ProviderId } from '../../services/api/providers.js'
import { setProviderConfig, useSettings } from '../../services/settings.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import {
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconRefreshOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
} from '../base/icons.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { openSettings } from './settingsDialogState.js'
import { effectiveModel, useModelCatalog } from './useModelCatalog.js'
import {
  modelName,
  recentModels,
  rememberModel,
  sameModel,
  searchModels,
  type ModelChoice,
} from './modelChoices.js'
import styles from './ModelPicker.module.css'

const providerOrder: ProviderId[] = ['nvidia', 'deepseek', 'modelscope', 'custom']
const optionKey = (choice: ModelChoice) => choice.provider + ':' + choice.id

const capabilityLabels = {
  reasoning: 'modelReasoningBadge',
  images: 'modelImagesBadge',
  search: 'modelSearchBadge',
} as const
type Capability = keyof typeof capabilityLabels

function ModelOptions({
  current,
  activeKey,
  positioned,
  showNativeSearch,
  close,
}: {
  current: ModelConnection
  activeKey: string | null | undefined
  positioned: boolean
  showNativeSearch: boolean
  close: () => void
}) {
  const t = useTranslate()
  const [provider, setProvider] = useState(current.provider)
  const [filter, setFilter] = useState<Capability | ''>('')
  const [search, setSearch] = useState('')
  const [highlight, setHighlight] = useState('')
  const [recent] = useState(recentModels)
  const [manual, setManual] = useState<string | null>(null)
  const searchField = useRef<HTMLInputElement>(null)
  const manualField = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const manualLabel = useId()
  const config = provider === current.provider ? current : connectionFor(provider)
  const currentChoice = { provider: current.provider, id: effectiveModel(current) }
  const catalog = useModelCatalog(
    provider,
    config.providerBaseUrl,
    provider === current.provider ? activeKey : undefined
  )
  const label = (id: ProviderId) =>
    id === 'custom' ? t('modelCustomProvider') : PROVIDER_PRESETS[id].label
  const savedModel = effectiveModel(config)
  const capabilities = (choice: ModelChoice): Capability[] => {
    const destination =
      choice.provider === current.provider
        ? current
        : choice.provider === provider
          ? config
          : connectionFor(choice.provider)
    const { reasoning, images } = modelCapabilities(
      choice.provider,
      choice.id,
      destination.providerBaseUrl
    )
    const keys: Capability[] = []
    if (reasoning.kind !== 'provider') {
      keys.push('reasoning')
    }
    if (images > 0) {
      keys.push('images')
    }
    if (showNativeSearch && choice.provider === 'deepseek') {
      keys.push('search')
    }
    return keys
  }
  const accepts = (choice: ModelChoice) => !filter || capabilities(choice).includes(filter)
  const recents = search.trim()
    ? []
    : recent.filter((choice) => !sameModel(choice, currentChoice) && accepts(choice))
  const catalogIds = [...new Set([savedModel, ...catalog.models].filter(Boolean))]
  const matches = searchModels(catalogIds, search)
  const shown = matches
    .map((id) => ({ provider, id }))
    .filter(accepts)
    .filter((choice) => !recents.some((recentChoice) => sameModel(recentChoice, choice)))
  const pinned = search.trim()
    ? undefined
    : shown.find((choice) => sameModel(choice, currentChoice))
  const available = shown.filter((choice) => choice !== pinned)
  const recentStart = pinned ? 1 : 0
  const choices = [...(pinned ? [pinned] : []), ...recents, ...available]
  const activeIndex = choices.findIndex((choice) => optionKey(choice) === highlight)
  const idAt = (index: number) => listId + '-model-' + index
  const needAddress = provider === 'custom' && !config.providerBaseUrl.trim()
  const notice = needAddress
    ? 'modelMissingAddress'
    : catalog.hasKey === false && !catalog.publishedOnly
      ? 'modelMissingKey'
      : (catalog.notice ?? catalog.routeNotice)
  const manualId = manual?.trim() ?? ''
  const manualOpen = manual !== null
  const validId = manualId.length > 0 && !/\s/.test(manualId)

  useEffect(() => {
    if (positioned) {
      searchField.current?.focus({ preventScroll: true })
    }
  }, [positioned])
  useEffect(() => {
    if (list.current) {
      list.current.scrollTop = 0
    }
  }, [search, provider, filter])
  useEffect(() => {
    if (manualOpen) {
      manualField.current?.focus({ preventScroll: true })
    }
  }, [manualOpen])

  const choose = (choice: ModelChoice) => {
    const destination =
      choice.provider === current.provider ? current : connectionFor(choice.provider)
    setProviderConfig({ ...destination, providerModel: choice.id })
    rememberModel(choice)
    close()
  }
  const manage = (switchProvider = false) => {
    if (switchProvider && provider !== current.provider) {
      setProviderConfig(config)
    }
    close()
    openSettings('connection')
  }
  const navigate = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const choice = activeIndex >= 0 ? choices[activeIndex] : search.trim() ? shown[0] : undefined
      if (choice) {
        choose(choice)
      }
      return
    }
    if (!choices.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) {
      return
    }
    event.preventDefault()
    const next =
      event.key === 'ArrowDown'
        ? (activeIndex + 1) % choices.length
        : activeIndex <= 0
          ? choices.length - 1
          : activeIndex - 1
    setHighlight(optionKey(choices[next]))
    document.getElementById(idAt(next))?.scrollIntoView({ block: 'nearest' })
  }

  const option = (choice: ModelChoice, index: number) => {
    const selected = sameModel(choice, currentChoice)
    const title = modelName(choice.id)
    const meta =
      choice.provider === provider ? choice.id : label(choice.provider) + ' · ' + choice.id
    return (
      <button
        key={optionKey(choice)}
        id={idAt(index)}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={selected}
        data-highlighted={index === activeIndex || undefined}
        data-model-id={choice.id}
        title={label(choice.provider) + ' · ' + choice.id}
        className={styles.option}
        onClick={() => choose(choice)}
      >
        <span className={styles.optionText}>
          <strong>{title}</strong>
          <small>{meta}</small>
        </span>
        <span className={styles.badges}>
          {capabilities(choice).map((key) => (
            <span key={key}>{t(capabilityLabels[key])}</span>
          ))}
        </span>
        {selected && (
          <span className={styles.current}>
            <IconCheckOutline16 />
            {t('modelCurrent')}
          </span>
        )}
      </button>
    )
  }

  return (
    <>
      <div className={styles.providers} role="group" aria-label={t('providerLabel')}>
        {providerOrder.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={provider === id}
            onClick={() => {
              setProvider(id)
              setHighlight('')
              setManual(null)
            }}
          >
            {label(id)}
          </button>
        ))}
      </div>
      {provider !== current.provider && currentChoice.id && (
        <div className={styles.currentSummary}>
          <span>{t('modelCurrent')}</span>
          <strong title={currentChoice.id}>{modelName(currentChoice.id)}</strong>
          <span>{label(current.provider)}</span>
        </div>
      )}
      <div className={styles.searchRow}>
        <div className={styles.search}>
          <IconSearchOutline16 />
          <input
            ref={searchField}
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={activeIndex < 0 ? undefined : idAt(activeIndex)}
            aria-label={t('modelSearch')}
            placeholder={t('modelSearch')}
            spellCheck={false}
            maxLength={256}
            value={search}
            onKeyDown={navigate}
            onChange={(e) => {
              setSearch(e.target.value)
              setHighlight('')
            }}
          />
        </div>
        {catalog.canRefresh && (
          <button
            className={styles.refresh}
            type="button"
            title={t('modelRefresh')}
            aria-label={t('modelRefresh')}
            onClick={catalog.refresh}
          >
            <IconRefreshOutline16 />
          </button>
        )}
      </div>
      <div className={styles.providers} role="group" aria-label={t('modelCapabilitiesFilter')}>
        {(
          ['', 'reasoning', 'images', ...(showNativeSearch ? (['search'] as const) : [])] as const
        ).map((capability) => (
          <button
            key={capability}
            type="button"
            aria-pressed={filter === capability}
            onClick={() => {
              setFilter(capability)
              setHighlight('')
            }}
          >
            {t(capability ? capabilityLabels[capability] : 'uxAll')}
          </button>
        ))}
      </div>
      {notice && (
        <div className={styles.notice}>
          <span role="status">{t(notice, { url: catalog.route?.baseUrl ?? '' })}</span>
          {(needAddress || catalog.hasKey === false) && provider !== current.provider && (
            <button type="button" onClick={() => manage(true)}>
              {t('modelConfigureProvider', { provider: label(provider) })}
            </button>
          )}
        </div>
      )}
      <div
        id={listId}
        className={styles.list}
        ref={list}
        role="listbox"
        aria-label={t('taskModel')}
      >
        {pinned && option(pinned, 0)}
        {recents.length > 0 && (
          <div role="group" aria-label={t('modelRecent')}>
            <div className={styles.listLabel} aria-hidden="true">
              {t('modelRecent')}
            </div>
            {recents.map((choice, index) => option(choice, recentStart + index))}
          </div>
        )}
        <div role="group" aria-label={label(provider)}>
          {recents.length > 0 && (
            <div className={styles.listLabel} aria-hidden="true">
              {label(provider)}
            </div>
          )}
          {available.map((choice, index) => option(choice, recentStart + recents.length + index))}
        </div>
        {choices.length === 0 && (!!search.trim() || filter !== '') && (
          <p className={styles.empty} role="status">
            {t('modelNoMatches')}
          </p>
        )}
      </div>
      {manual !== null && (
        <div className={styles.manual}>
          <label className={styles.hiddenLabel} htmlFor={manualLabel}>
            {t('modelManualId')}
          </label>
          <input
            ref={manualField}
            id={manualLabel}
            value={manual}
            maxLength={256}
            placeholder={t('modelManualId')}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setManual(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                e.preventDefault()
                if (validId) {
                  choose({ provider, id: manualId })
                }
              }
            }}
          />
          <button
            type="button"
            disabled={!validId}
            onClick={() => choose({ provider, id: manualId })}
          >
            {t('modelApplyId')}
          </button>
          {manualId && !validId && <p className={styles.error}>{t('modelInvalidId')}</p>}
        </div>
      )}
      <div className={styles.footer}>
        {provider !== 'deepseek' && !needAddress && (
          <button
            type="button"
            aria-expanded={manual !== null}
            onClick={() => setManual(manual === null ? search.trim() : null)}
          >
            <TaskIcon name="add" size={16} />
            {t('modelManualId')}
          </button>
        )}
        <button type="button" onClick={() => manage()}>
          <IconSettingsOutline16 />
          {t('modelManage')}
        </button>
      </div>
    </>
  )
}

export function ModelPicker({
  className,
  disabled = false,
  showNativeSearch = false,
  actionLabel,
}: {
  className?: string
  disabled?: boolean
  showNativeSearch?: boolean
  actionLabel?: string
}) {
  const t = useTranslate()
  const provider = useSettings((s) => s.provider)
  const providerModel = useSettings((s) => s.providerModel)
  const providerBaseUrl = useSettings((s) => s.providerBaseUrl)
  const apiKey = useSettings((s) => (s.modelKeyLoading ? undefined : s.apiKey))
  const current = { provider, providerModel, providerBaseUrl }
  const model = effectiveModel(current)
  const providerName =
    provider === 'custom' ? t('modelCustomProvider') : PROVIDER_PRESETS[provider].label
  const currentModelId = useId()
  const [expanded, setOpen] = useState(false)
  const open = expanded && !disabled
  useEffect(() => {
    if (disabled) {
      setOpen(false)
    }
  }, [disabled])
  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { align: 'end', side: 'top', offset: 8, maxHeight: 496, minSpace: 340 })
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
        className={clsx(styles.trigger, className)}
        aria-label={actionLabel ?? t('modelChoose')}
        aria-describedby={model ? currentModelId : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        title={providerName + (model ? ' · ' + model : '')}
        onClick={() => setOpen(!open)}
      >
        <TaskIcon name="layers" size={16} />
        <span id={currentModelId} className={styles.triggerName}>
          {actionLabel ?? (model ? modelName(model) : t('modelChoose'))}
        </span>
        {!actionLabel && <span className={styles.triggerProvider}>{providerName}</span>}
        <IconChevronDownOutline14 />
      </button>
      {open &&
        createPortal(
          <div
            role="dialog"
            aria-label={t('modelChoose')}
            ref={floatingRef}
            className={styles.menu}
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
            <ModelOptions
              current={current}
              activeKey={apiKey}
              positioned={!!position}
              showNativeSearch={showNativeSearch}
              close={close}
            />
          </div>,
          document.body
        )}
    </>
  )
}
