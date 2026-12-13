import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  applyOtaUpdate,
  cancelAppUpdateDownload,
  checkForAppUpdates,
  closeUpdateDialog,
  installPackageUpdate,
  openUpdateDialog,
  reloadWebForUpdate,
  resetOtaToBundled,
  setAutoCheckUpdates,
  setCustomUpdateUrl,
  useAppUpdateStore,
} from '../../services/appUpdate.js'
import type { RemotePackageAsset, UpdatePlatform } from '../../services/appUpdateCore.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import styles from './UpdateDialog.module.css'

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B'
  }
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function mapApplyErrorKey(code: string | null): TranslationKey | null {
  if (!code) {
    return null
  }
  switch (code) {
    case 'busy_active_work':
      return 'updateErrorBusy'
    case 'checksum_mismatch':
    case 'checksum_required':
    case 'invalid_checksum':
      return 'updateErrorChecksum'
    case 'network':
    case 'timeout':
      return 'updateErrorNetwork'
    case 'native_upgrade_required':
      return 'updateErrorNativeRequired'
    case 'install_permission_denied':
      return 'updateErrorPermission'
    case 'storage':
      return 'updateErrorStorage'
    default:
      return 'updateErrorGeneric'
  }
}

function mapSourceKey(source: string): TranslationKey {
  switch (source) {
    case 'cloudflare':
      return 'updateSourceCloudflare'
    case 'github-pages':
      return 'updateSourceGithubPages'
    case 'github-release':
      return 'updateSourceGithubRelease'
    case 'same-origin':
      return 'updateSourceSameOrigin'
    default:
      return 'updateSourceCustom'
  }
}

export function UpdateDialog() {
  const dialogOpen = useAppUpdateStore((s) => s.dialogOpen)
  if (!dialogOpen) {
    return null
  }
  return <UpdateDialogContent />
}

function buildFallbackUrls(version: string, file: string): string[] {
  const tag = encodeURIComponent(`v${version}`)
  const encodedFile = encodeURIComponent(file)
  const primary = (__UPDATE_PRIMARY_ORIGIN__ || '').trim().replace(/\/+$/, '')
  const repo = (__UPDATE_GITHUB_REPO__ || '').trim().replace(/^\/+|\/+$/g, '')
  const urls: string[] = []
  if (primary) {
    urls.push(`${primary}/api/update/asset/${tag}/${encodedFile}`)
  }
  if (repo) {
    urls.push(`https://github.com/${repo}/releases/download/${tag}/${encodedFile}`)
  }
  return urls
}

export function ClientDownloadsSection() {
  const t = useTranslate()
  const manifest = useAppUpdateStore((s) => s.manifest)
  const bundleVersion = useAppUpdateStore((s) => s.bundleVersion)
  const version = manifest?.version || bundleVersion || '0.7.9'
  const repo = (__UPDATE_GITHUB_REPO__ || '').trim().replace(/^\/+|\/+$/g, '')
  const releasesUrl = repo ? `https://github.com/${repo}/releases` : ''

  const rows: Array<{
    platform: UpdatePlatform
    labelKey: TranslationKey
    defaultFile: string
    pkg?: RemotePackageAsset
    requireAvailableSize?: boolean
  }> = [
    {
      platform: 'macos',
      labelKey: 'downloadClientMacLabel',
      defaultFile: `Desktop-Workspace-${version}-macos-arm64.dmg`,
      pkg: manifest?.packages.macos,
    },
    {
      platform: 'windows',
      labelKey: 'downloadClientWinLabel',
      defaultFile: `Desktop-Workspace-${version}-x64-setup.exe`,
      pkg: manifest?.packages.windows,
    },
    {
      platform: 'android',
      labelKey: 'downloadClientAndroidLabel',
      defaultFile: `DeepSeek-Chat-${version}-debug.apk`,
      pkg: manifest?.packages.android,
      requireAvailableSize: true,
    },
  ]

  return (
    <div className={styles.downloadSection}>
      <div className={styles.downloadSectionTitle}>
        {t('downloadClientSectionTitle', { version })}
      </div>
      <div className={styles.downloadList}>
        {rows.map((row) => {
          const file = row.pkg?.file || row.defaultFile
          const size = row.pkg?.size ?? 0
          const urls = row.pkg?.urls?.length ? row.pkg.urls : buildFallbackUrls(version, file)
          const showDirect = !row.requireAvailableSize || size > 0
          const primaryUrl = urls[0] ?? ''
          const mirrorUrl = urls[1] ?? ''
          return (
            <div key={row.platform} className={styles.downloadRow}>
              <div className={styles.downloadInfo}>
                <span className={styles.downloadName}>{t(row.labelKey)}</span>
                <span className={styles.downloadMeta}>
                  {size > 0 ? `${file} · ${formatBytes(size)}` : file}
                </span>
              </div>
              <div className={styles.downloadLinks}>
                {showDirect && primaryUrl ? (
                  <>
                    <a
                      className={styles.downloadPrimary}
                      href={primaryUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t('downloadClientFast')}
                    </a>
                    {mirrorUrl ? (
                      <a
                        className={styles.downloadSecondary}
                        href={mirrorUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t('downloadClientMirror')}
                      </a>
                    ) : null}
                  </>
                ) : releasesUrl ? (
                  <a
                    className={styles.downloadSecondary}
                    href={releasesUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('downloadClientReleases')}
                  </a>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function UpdateDialogContent() {
  const t = useTranslate()
  const locale = useSettings((s) => s.locale)
  const platform = useAppUpdateStore((s) => s.platform)
  const bundleVersion = useAppUpdateStore((s) => s.bundleVersion)
  const manifest = useAppUpdateStore((s) => s.manifest)
  const decision = useAppUpdateStore((s) => s.decision)
  const applying = useAppUpdateStore((s) => s.applying)
  const progress = useAppUpdateStore((s) => s.progress)
  const applyError = useAppUpdateStore((s) => s.applyError)
  const checking = useAppUpdateStore((s) => s.checking)
  const autoRequested = useRef(false)

  useEffect(() => {
    if (!manifest && !checking && !autoRequested.current) {
      autoRequested.current = true
      void checkForAppUpdates({ manual: false })
    }
  }, [manifest, checking])

  const busy = applying !== 'none'
  const errorKey = mapApplyErrorKey(applyError)

  const notesText = manifest
    ? (locale === 'zh-CN' ? manifest.notes['zh-CN'] : manifest.notes['en-US']) ||
      manifest.notes['zh-CN'] ||
      manifest.notes['en-US']
    : ''

  const publishedDate =
    manifest?.publishedAt && !Number.isNaN(Date.parse(manifest.publishedAt))
      ? new Date(manifest.publishedAt).toLocaleDateString(locale)
      : ''

  const otaSize = manifest?.ota?.size ?? 0
  const pkgAsset = manifest ? manifest.packages[platform] : undefined
  const pkgSize = pkgAsset?.size ?? 0

  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null

  let modeTagKey: TranslationKey = 'updateModePackageTag'
  if (decision.mode === 'ota') {
    modeTagKey = 'updateModeOtaTag'
  } else if (decision.mode === 'web-reload') {
    modeTagKey = 'updateModeWebTag'
  }

  return (
    <Modal
      title={
        manifest && decision.hasUpdate
          ? t('updateDialogTitle', { version: manifest.version })
          : t('updateDialogUpToDateTitle')
      }
      closable={!busy}
      className={styles.modal}
      onClose={closeUpdateDialog}
      footer={
        <div className={styles.footerActions}>
          <div>
            {manifest?.releaseUrl && !busy ? (
              <button
                type="button"
                className={styles.textLinkBtn}
                onClick={() => window.open(manifest.releaseUrl, '_blank', 'noopener,noreferrer')}
              >
                {t('updateActionOpenRelease')}
              </button>
            ) : null}
            {decision.mode === 'ota' && decision.canAlsoDownloadPackage && !busy ? (
              <button
                type="button"
                className={styles.textLinkBtn}
                onClick={() => void installPackageUpdate()}
              >
                {t('updateActionAlsoPackage')}
              </button>
            ) : null}
          </div>

          <div className={styles.footerRight}>
            {busy ? (
              <Button variant="outlined" onClick={() => void cancelAppUpdateDownload()}>
                {t('updateCancelDownload')}
              </Button>
            ) : (
              <Button variant="outlined" onClick={closeUpdateDialog}>
                {t('cancel')}
              </Button>
            )}

            {!decision.hasUpdate ? (
              <Button
                disabled={checking || busy}
                onClick={() => void checkForAppUpdates({ manual: true })}
              >
                {t(checking ? 'updateChecking' : 'updateCheckNow')}
              </Button>
            ) : decision.mode === 'web-reload' ? (
              <Button disabled={busy} onClick={() => void reloadWebForUpdate()}>
                {t('updateActionWebReload')}
              </Button>
            ) : decision.mode === 'ota' ? (
              <Button disabled={busy} onClick={() => void applyOtaUpdate()}>
                {otaSize > 0
                  ? t('updateActionOta', { size: formatBytes(otaSize) })
                  : t('updateActionOtaNoSize')}
              </Button>
            ) : (
              <Button disabled={busy} onClick={() => void installPackageUpdate()}>
                {pkgSize > 0
                  ? t('updateActionPackage', { size: formatBytes(pkgSize) })
                  : t('updateActionPackageNoSize')}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className={styles.body}>
        <div className={styles.summaryCard}>
          <div className={styles.summaryHeader}>
            <div className={styles.versionFlow}>
              <span className={styles.versionOld}>v{bundleVersion}</span>
              {manifest && decision.hasUpdate ? (
                <>
                  <span aria-hidden="true">→</span>
                  <span>v{manifest.version}</span>
                </>
              ) : null}
            </div>
            {decision.hasUpdate ? <span className={styles.modeTag}>{t(modeTagKey)}</span> : null}
          </div>

          {manifest && decision.hasUpdate ? (
            <p className={styles.modeHint}>
              {decision.mode === 'ota'
                ? t('updateModeOtaHint')
                : decision.mode === 'web-reload'
                  ? t('updateModeWebHint')
                  : t('updateModePackageHint', { minNative: manifest.minNativeVersion })}
            </p>
          ) : (
            <p className={styles.modeHint}>{t('updateAlreadyLatest')}</p>
          )}

          {manifest ? (
            <div className={styles.metaRow}>
              <span>{t(mapSourceKey(manifest.source))}</span>
              {publishedDate ? (
                <span>{t('updatePublishedAt', { date: publishedDate })}</span>
              ) : null}
            </div>
          ) : null}
        </div>

        {manifest && decision.hasUpdate ? (
          <div className={styles.notesSection}>
            <span className={styles.notesLabel}>{t('updateNotesTitle')}</span>
            <pre className={styles.notesBox}>{notesText || t('updateNotesEmpty')}</pre>
          </div>
        ) : null}

        {busy && progress ? (
          <div className={styles.progressBox} role="status" aria-live="polite">
            <div className={styles.progressTop}>
              <span>
                {t(applying === 'ota' ? 'updateDownloadingOta' : 'updateDownloadingPackage')}
              </span>
              <span className={styles.progressMeta}>
                {percent !== null
                  ? t('updateProgressText', {
                      downloaded: formatBytes(progress.downloaded),
                      total: formatBytes(progress.total),
                      percent,
                    })
                  : t('updateProgressIndeterminate', {
                      downloaded: formatBytes(progress.downloaded),
                    })}
              </span>
            </div>
            <div className={styles.progressTrack}>
              <div
                className={styles.progressFill}
                style={{ width: `${percent ?? 35}%` }}
              />
            </div>
          </div>
        ) : null}

        {errorKey ? <p className={styles.errorBox}>{t(errorKey)}</p> : null}

        <ClientDownloadsSection />
      </div>
    </Modal>
  )
}

export function AppUpdateSettingsSection() {
  const t = useTranslate()
  const bundleVersion = useAppUpdateStore((s) => s.bundleVersion)
  const nativeVersion = useAppUpdateStore((s) => s.nativeVersion)
  const activeOtaVersion = useAppUpdateStore((s) => s.activeOtaVersion)
  const autoCheck = useAppUpdateStore((s) => s.autoCheck)
  const customUpdateUrl = useAppUpdateStore((s) => s.customUpdateUrl)
  const checking = useAppUpdateStore((s) => s.checking)
  const applying = useAppUpdateStore((s) => s.applying)
  const manifest = useAppUpdateStore((s) => s.manifest)
  const decision = useAppUpdateStore((s) => s.decision)

  const [urlDraft, setUrlDraft] = useState(customUpdateUrl)
  const [urlError, setUrlError] = useState(false)

  const busy = checking || applying !== 'none'
  const versionSub =
    activeOtaVersion && activeOtaVersion !== nativeVersion
      ? t('updateCurrentWithNative', { version: bundleVersion, native: nativeVersion })
      : t('updateCurrentVersion', { version: bundleVersion })

  return (
    <div className={styles.settingsBlock}>
      <div className={styles.settingsRow}>
        <div className={styles.settingsInfo}>
          <div className={styles.settingsTitleRow}>
            <span className={styles.settingsTitle}>{t('updateSectionTitle')}</span>
            {decision.hasUpdate && manifest ? (
              <span className={styles.newPill}>v{manifest.version}</span>
            ) : null}
          </div>
          <span className={styles.settingsSub}>{versionSub}</span>
        </div>

        <div className={styles.settingsButtons}>
          {activeOtaVersion ? (
            <Button
              size="m"
              variant="outlined"
              disabled={busy}
              onClick={() => void resetOtaToBundled()}
            >
              {t(applying === 'reset' ? 'updateRestoringBundled' : 'updateRestoreBundled')}
            </Button>
          ) : null}

          {decision.hasUpdate && manifest ? (
            <Button size="m" disabled={busy} onClick={openUpdateDialog}>
              {t('updateViewAvailable', { version: manifest.version })}
            </Button>
          ) : (
            <Button
              size="m"
              variant="outlined"
              disabled={busy}
              onClick={() =>
                void checkForAppUpdates({ manual: true, openDialogIfFound: true })
              }
            >
              {t(checking ? 'updateChecking' : 'updateCheckNow')}
            </Button>
          )}
        </div>
      </div>

      <div className={styles.settingsRow}>
        <span className={styles.settingsTitle}>{t('updateAutoCheck')}</span>
        <input
          type="checkbox"
          aria-label={t('updateAutoCheck')}
          checked={autoCheck}
          onChange={(ev) => setAutoCheckUpdates(ev.target.checked)}
        />
      </div>

      <details className={styles.customUrlDetails}>
        <summary className={styles.customUrlSummary}>{t('updateCustomUrlLabel')}</summary>
        <div className={styles.customUrlBox}>
          <div className={styles.customUrlInputRow}>
            <input
              type="url"
              className={styles.customUrlInput}
              value={urlDraft}
              placeholder={t('updateCustomUrlPlaceholder')}
              onChange={(ev) => {
                setUrlDraft(ev.target.value)
                if (urlError) {
                  setUrlError(false)
                }
              }}
            />
            <Button
              size="m"
              variant="outlined"
              disabled={urlDraft.trim() === customUpdateUrl}
              onClick={() => {
                if (setCustomUpdateUrl(urlDraft)) {
                  setUrlError(false)
                  setUrlDraft(urlDraft.trim())
                  showToast({ key: 'updateCustomUrlSaved' })
                } else {
                  setUrlError(true)
                }
              }}
            >
              {t('updateCustomUrlSave')}
            </Button>
          </div>
          {urlError ? (
            <p className={styles.errorBox}>{t('updateCustomUrlInvalid')}</p>
          ) : (
            <p className={styles.customUrlHint}>{t('updateCustomUrlHint')}</p>
          )}
        </div>
      </details>

      <ClientDownloadsSection />
    </div>
  )
}
