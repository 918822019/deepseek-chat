import { useSyncExternalStore, type MouseEventHandler } from 'react'
import { PROVIDER_PRESETS } from '../../services/api/providers.js'
import { clearOverlayStage, useStageStore } from '../../app/stage.js'
import { useTheme } from '../../app/theme.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  checkForAppUpdates,
  openUpdateDialog,
  useAppUpdateStore,
} from '../../services/appUpdate.js'
import { newChat, useChatStore } from '../../services/chat/store.js'
import { getDesktopBridge } from '../../services/desktopBridge.js'
import { setSiderCollapsed, setThemePreference, useSettings } from '../../services/settings.js'
import { goToChat, useTaskStore } from '../../services/tasks/store.js'
import {
  IconDarkOutline16,
  IconDownloadOutline16,
  IconLightOutline16,
  IconPanelLeftOutline16,
  IconSearchOutline16,
} from '../base/icons.js'
import styles from './TopBar.module.css'

function readAppVersion(): string {
  const version = document
    .querySelector('meta[name="application-version"]')
    ?.getAttribute('content')
    ?.trim()
  return version ? `v${version}` : 'v0.7.8'
}

function subscribeNetwork(update: () => void) {
  window.addEventListener('online', update)
  window.addEventListener('offline', update)
  return () => {
    window.removeEventListener('online', update)
    window.removeEventListener('offline', update)
  }
}

export function TopBar({ onSearch }: { onSearch?: MouseEventHandler<HTMLButtonElement> }) {
  const t = useTranslate()
  const theme = useTheme()
  const provider = useSettings((s) => s.provider)
  const online = useSyncExternalStore(subscribeNetwork, () => navigator.onLine)
  const providerName =
    provider === 'custom' ? t('modelCustomProvider') : PROVIDER_PRESETS[provider].label
  const networkLabel = t(online ? 'networkOnline' : 'networkOffline')
  const siderCollapsed = useSettings((s) => s.siderCollapsed)
  const overlayStage = useStageStore((s) => s.overlayStage)
  const activeId = useChatStore((s) => s.activeId)
  const taskPage = useTaskStore((s) => s.page)
  const desktop = Boolean(getDesktopBridge())
  const versionLabel = readAppVersion()
  const hasUpdate = useAppUpdateStore((s) => s.decision.hasUpdate)
  const latestVersion = useAppUpdateStore((s) => s.manifest?.version ?? '')
  const bundleVersion = useAppUpdateStore((s) => s.bundleVersion)

  let crumbKey: TranslationKey = 'crumbChatHome'
  if (overlayStage === 'notes') {
    crumbKey = 'crumbNotes'
  } else if (overlayStage === 'drill') {
    crumbKey = 'crumbDrill'
  } else if (overlayStage === 'image') {
    crumbKey = 'crumbImageGen'
  } else if (overlayStage === 'zlibrary') {
    crumbKey = 'crumbZlibrary'
  } else if (overlayStage === 'books') {
    crumbKey = 'bookStudy'
  } else if (overlayStage === 'publish') {
    crumbKey = 'crumbPublish'
  } else if (overlayStage === 'admin') {
    crumbKey = 'adminNavLabel'
  } else if (desktop && taskPage === 'compose') {
    crumbKey = 'crumbTaskHome'
  } else if (desktop && taskPage === 'detail') {
    crumbKey = 'crumbTaskExec'
  } else if (desktop && taskPage === 'history') {
    crumbKey = 'crumbTaskHistory'
  } else if (desktop && taskPage === 'plugins') {
    crumbKey = 'crumbPlugins'
  } else if (activeId !== null) {
    crumbKey = 'crumbChatThread'
  }

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined)
    } else {
      void document.documentElement.requestFullscreen?.().catch(() => undefined)
    }
  }

  return (
    <header className={styles.topbar}>
      <div className={styles.left}>
        <button
          type="button"
          className={styles.brandBtn}
          onClick={() => {
            clearOverlayStage()
            if (desktop) {
              goToChat()
            }
            newChat()
          }}
        >
          <svg
            className={styles.brandIcon}
            width={15}
            height={15}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            aria-hidden="true"
          >
            <path d="M12 3L3 7.5L12 12L21 7.5L12 3Z" />
            <path d="M3 12.5L12 17L21 12.5" />
            <path d="M3 17.5L12 22L21 17.5" />
          </svg>
          <span>{t(desktop ? 'desktopWorkspace' : 'appName')}</span>
        </button>
        <button
          type="button"
          className={styles.versionBadge}
          data-has-update={hasUpdate || undefined}
          title={
            hasUpdate && latestVersion
              ? t('updateViewAvailable', { version: latestVersion })
              : t('updateCheckNow')
          }
          onClick={() => {
            if (hasUpdate) {
              openUpdateDialog()
            } else {
              void checkForAppUpdates({ manual: true, openDialogIfFound: true })
            }
          }}
        >
          {hasUpdate && latestVersion ? (
            <>
              <span className={styles.updateDot} aria-hidden="true" />
              {t('updateTopBarAvailable', { current: bundleVersion, latest: latestVersion })}
            </>
          ) : (
            versionLabel
          )}
        </button>
        <button
          type="button"
          className={styles.siderBtn}
          title={t(siderCollapsed ? 'expandSiderbarButton' : 'collapseSiderbarButton')}
          aria-label={t(siderCollapsed ? 'expandSiderbarButton' : 'collapseSiderbarButton')}
          onClick={() => setSiderCollapsed(!siderCollapsed)}
        >
          <IconPanelLeftOutline16 />
        </button>
        <span className={styles.breadcrumb}>{t(crumbKey)}</span>
      </div>

      <div className={styles.right}>
        {!desktop ? (
          <button
            type="button"
            className={styles.themeBtn}
            onClick={openUpdateDialog}
          >
            <IconDownloadOutline16 />
            <span>{t('downloadClientNav')}</span>
          </button>
        ) : null}

        <button
          type="button"
          className={styles.themeBtn}
          onClick={() => setThemePreference(theme === 'dark' ? 'light' : 'dark')}
        >
          {theme === 'dark' ? <IconDarkOutline16 /> : <IconLightOutline16 />}
          <span>
            {t(
              theme === 'dark'
                ? 'avatarMenuSettingsDialogThemeSelectDarkOption'
                : 'avatarMenuSettingsDialogThemeSelectLightOption'
            )}
          </span>
        </button>

        <button
          type="button"
          className={styles.searchBtn}
          onClick={onSearch}
          disabled={!onSearch}
          aria-label={t('chatHistorySearch')}
          aria-haspopup="dialog"
          aria-keyshortcuts="Control+K Meta+K"
        >
          <IconSearchOutline16 />
          <span>{t('chatHistorySearch')}</span>
          <kbd>Ctrl K</kbd>
        </button>
        <span
          className={styles.connection}
          data-online={online}
          title={providerName + ' · ' + networkLabel}
        >
          <span aria-hidden="true" />
          {providerName}
          <span className={styles.networkText}> · {networkLabel}</span>
        </span>

        {!desktop && document.fullscreenEnabled ? (
          <button
            type="button"
            className={styles.fullBtn}
            title={t('toggleFullscreen')}
            aria-label={t('toggleFullscreen')}
            onClick={toggleFullscreen}
          >
            <svg
              width={11}
              height={11}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.7}
              aria-hidden="true"
            >
              <rect x="4" y="4" width="16" height="16" rx="1.5" />
            </svg>
          </button>
        ) : null}
      </div>
    </header>
  )
}
