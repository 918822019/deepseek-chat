import clsx from 'clsx'
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  setAsrEngine,
  setLocalAsrLanguage,
  setLocalAsrModel,
  setLocalTtsModel,
  setLocalTtsSpeed,
  setLocalTtsVoice,
  setSpeechCustomMirror,
  setSpeechMirror,
  setTtsEngine,
  useSettings,
  type LocalAsrLanguage,
} from '../../services/settings.js'
import {
  formatModelSize,
  getSpeechModelDefinition,
  listSpeechModelsByKind,
  type LocalAsrModelId,
  type LocalTtsModelId,
  type SpeechEngineMode,
  type SpeechMirrorId,
  type SpeechModelDefinition,
  type SpeechModelKind,
} from '../../services/speech/modelCatalog.js'
import {
  activateLocalSpeechModel,
  cancelSpeechModelDownload,
  clearAllSpeechModels,
  downloadSpeechModel,
  initSpeechModels,
  removeSpeechModel,
  totalInstalledSpeechBytes,
  useSpeechModels,
} from '../../services/speech/modelManager.js'
import {
  estimateSpeechStorage,
  getRecommendedModelId,
  isHeavyForMobile,
  isMobileSpeechPlatform,
  supportsLocalSpeechRuntime,
} from '../../services/speech/platform.js'
import {
  describeReadAloudError,
  SPEECH_PREVIEW_MESSAGE_ID,
  stopReadAloud,
  toggleReadAloud,
  useReadAloud,
} from '../../services/speech/readAloud.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import settingsStyles from './Settings.module.css'
import styles from './SpeechModels.module.css'

const Row = ({
  label,
  description,
  children,
}: {
  label: string
  description?: string
  children: ReactNode
}) => (
  <div className={clsx(settingsStyles.cell, settingsStyles.row)}>
    <div className={settingsStyles.text}>
      <div className={settingsStyles.label}>{label}</div>
      {description ? <div className={settingsStyles.description}>{description}</div> : null}
    </div>
    {children}
  </div>
)

const downloadErrorKey = (code: string | undefined): TranslationKey =>
  code === 'storage'
    ? 'speechStorageFailed'
    : code === 'invalidMirror'
      ? 'speechInvalidMirror'
      : 'speechDownloadFailed'

const ModelCard = ({
  model,
  mobile,
  recommended,
  runtimeSupported,
}: {
  model: SpeechModelDefinition
  mobile: boolean
  recommended: boolean
  runtimeSupported: boolean
}) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const localVoice = useSettings((state) => state.localTtsVoice)
  const installed = useSpeechModels((state) => state.installed[model.id])
  const download = useSpeechModels((state) => state.downloads[model.id])
  const inUse = useSettings((state) =>
    model.kind === 'asr'
      ? state.asrEngine === 'local' && state.localAsrModel === model.id
      : state.ttsEngine === 'local' && state.localTtsModel === model.id
  )
  const previewId = `${SPEECH_PREVIEW_MESSAGE_ID}:${model.id}`
  const previewing = useReadAloud(
    (state) => state.messageId === previewId && state.status !== 'idle'
  )
  const downloading = download?.status === 'downloading'
  const heavyMobile = mobile && isHeavyForMobile(model.id)

  const handlePreview = () => {
    const sampleText =
      model.architecture === 'vits' || localVoice.startsWith('af_') || localVoice.startsWith('bf_')
        ? t('speechPreviewSampleEn')
        : t('speechPreviewSampleZh')
    toggleReadAloud(
      previewId,
      sampleText,
      (error) => showToast(describeReadAloudError(error)),
      model.id as LocalTtsModelId
    )
  }

  return (
    <div className={clsx(styles.card, inUse && styles.active)}>
      <div className={styles.head}>
        <div className={styles.info}>
          <div className={styles.title}>
            {zh ? model.nameZh : model.nameEn}
            {recommended ? <span className={styles.tag}>{t('speechRecommended')}</span> : null}
            {heavyMobile ? (
              <span className={clsx(styles.tag, styles.tagWarn)}>{t('speechMobileHeavyTag')}</span>
            ) : null}
            {installed ? (
              <span className={clsx(styles.tag, styles.tagOk)}>
                {inUse ? t('speechInUse') : t('speechInstalled')}
              </span>
            ) : null}
          </div>
          <div className={styles.meta}>{zh ? model.summaryZh : model.summaryEn}</div>
          <div className={styles.meta}>
            {zh ? model.languagesZh : model.languagesEn} ·{' '}
            {formatModelSize(installed?.totalBytes ?? model.estimatedBytes)}
          </div>
        </div>
        <div className={styles.actions}>
          {downloading ? (
            <Button variant="outlined" size="m" onClick={() => cancelSpeechModelDownload(model.id)}>
              {t('speechCancel')}
            </Button>
          ) : installed ? (
            <>
              {model.kind === 'tts' && runtimeSupported ? (
                <Button variant="outlined" size="m" onClick={handlePreview}>
                  {t(previewing ? 'speechPreviewStop' : 'speechPreview')}
                </Button>
              ) : null}
              {!inUse ? (
                <Button
                  variant="outlined"
                  size="m"
                  onClick={() => activateLocalSpeechModel(model.id)}
                >
                  {t('speechUse')}
                </Button>
              ) : null}
              <Button
                variant="dangerOutlined"
                size="m"
                onClick={() => {
                  if (previewing) {
                    stopReadAloud()
                  }
                  void removeSpeechModel(model.id).catch(() => {})
                }}
              >
                {t('speechDelete')}
              </Button>
            </>
          ) : (
            <Button
              variant="outlined"
              size="m"
              disabled={!runtimeSupported}
              onClick={() => void downloadSpeechModel(model.id)}
            >
              {t(download ? 'speechRetry' : 'speechDownload')}
            </Button>
          )}
        </div>
      </div>
      {downloading ? (
        <>
          <div className={styles.bar} role="progressbar" aria-valuenow={download.progress}>
            <div className={styles.barFill} style={{ width: `${download.progress}%` }} />
          </div>
          <div className={styles.meta}>
            {t('speechDownloading', {
              progress: download.progress,
              loaded: formatModelSize(download.loadedBytes),
              total: formatModelSize(download.totalBytes),
            })}
          </div>
        </>
      ) : download?.status === 'error' ? (
        <div className={settingsStyles.error}>{t(downloadErrorKey(download.errorCode))}</div>
      ) : null}
    </div>
  )
}

const ModelGroup = ({
  kind,
  title,
  mobile,
  runtimeSupported,
}: {
  kind: SpeechModelKind
  title: TranslationKey
  mobile: boolean
  runtimeSupported: boolean
}) => {
  const t = useTranslate()
  const recommendedId = getRecommendedModelId(kind)
  return (
    <div className={styles.section}>
      <div className={styles.heading}>{t(title)}</div>
      {listSpeechModelsByKind(kind).map((model) => (
        <ModelCard
          key={model.id}
          model={model}
          mobile={mobile}
          recommended={model.id === recommendedId}
          runtimeSupported={runtimeSupported}
        />
      ))}
    </div>
  )
}

const EngineSelect = ({ kind, label }: { kind: SpeechModelKind; label: TranslationKey }) => {
  const t = useTranslate()
  const value = useSettings((state) => (kind === 'asr' ? state.asrEngine : state.ttsEngine))
  const installed = useSpeechModels((state) => state.installed)
  const hasModel = listSpeechModelsByKind(kind).some((model) => installed[model.id])
  return (
    <Row
      label={t(label)}
      description={value === 'local' && !hasModel ? t('speechLocalNeedsModel') : undefined}
    >
      <Select<SpeechEngineMode>
        ariaLabel={t(label)}
        value={value}
        options={[
          { value: 'cloud', label: t('speechEngineCloud') },
          { value: 'local', label: t('speechEngineLocal') },
        ]}
        onChange={(mode) => {
          if (mode === 'local') {
            const currentId =
              kind === 'asr'
                ? useSettings.getState().localAsrModel
                : useSettings.getState().localTtsModel
            if (!installed[currentId]) {
              const firstInstalled = listSpeechModelsByKind(kind).find(
                (item) => installed[item.id]
              )
              if (firstInstalled) {
                if (kind === 'asr') {
                  setLocalAsrModel(firstInstalled.id as LocalAsrModelId)
                } else {
                  setLocalTtsModel(firstInstalled.id as LocalTtsModelId)
                }
              }
            }
          }
          if (kind === 'asr') {
            setAsrEngine(mode)
          } else {
            setTtsEngine(mode)
          }
        }}
      />
    </Row>
  )
}

const AsrLanguageSetting = () => {
  const t = useTranslate()
  const language = useSettings((state) => state.localAsrLanguage)
  return (
    <Row label={t('speechAsrLanguage')}>
      <Select<LocalAsrLanguage>
        ariaLabel={t('speechAsrLanguage')}
        value={language}
        options={[
          { value: 'auto', label: t('speechAsrLanguageAuto') },
          { value: 'chinese', label: t('speechAsrLanguageZh') },
          { value: 'english', label: t('speechAsrLanguageEn') },
        ]}
        onChange={setLocalAsrLanguage}
      />
    </Row>
  )
}

const VoiceAndSpeed = () => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const modelId = useSettings((state) => state.localTtsModel)
  const voice = useSettings((state) => state.localTtsVoice)
  const speed = useSettings((state) => state.localTtsSpeed)
  const voices = getSpeechModelDefinition(modelId)?.voices
  return (
    <>
      {voices ? (
        <Row label={t('speechVoice')}>
          <Select
            ariaLabel={t('speechVoice')}
            value={voice}
            options={voices.map((item) => ({
              value: item.id,
              label: zh ? item.labelZh : item.labelEn,
            }))}
            onChange={setLocalTtsVoice}
          />
        </Row>
      ) : null}
      <Row label={`${t('speechSpeed')} ×${speed.toFixed(2)}`}>
        <input
          type="range"
          className={styles.slider}
          aria-label={t('speechSpeed')}
          min={0.75}
          max={1.5}
          step={0.05}
          value={speed}
          onChange={(event) => setLocalTtsSpeed(Number(event.target.value))}
        />
      </Row>
    </>
  )
}

const MirrorSetting = () => {
  const t = useTranslate()
  const mirror = useSettings((state) => state.speechMirror)
  const custom = useSettings((state) => state.speechCustomMirror)
  return (
    <>
      <Row label={t('speechMirror')}>
        <Select<SpeechMirrorId>
          ariaLabel={t('speechMirror')}
          value={mirror}
          options={[
            { value: 'hf-mirror', label: t('speechMirrorHf') },
            { value: 'huggingface', label: t('speechMirrorOfficial') },
            { value: 'custom', label: t('speechMirrorCustom') },
          ]}
          onChange={setSpeechMirror}
        />
      </Row>
      {mirror === 'custom' ? (
        <div className={settingsStyles.cell}>
          <input
            className={styles.input}
            aria-label={t('speechMirrorCustom')}
            placeholder="https://hf-mirror.com"
            value={custom}
            onChange={(event) => setSpeechCustomMirror(event.target.value)}
          />
          <div className={settingsStyles.description}>{t('speechMirrorCustomHint')}</div>
        </div>
      ) : null}
    </>
  )
}

/** 设置 → 模型管理：下载、切换和删除本地 ASR / TTS 模型 */
export const SpeechModels = () => {
  const t = useTranslate()
  const storageError = useSpeechModels((state) => state.storageError)
  const used = useSpeechModels((state) => totalInstalledSpeechBytes(state.installed))
  const [clearing, setClearing] = useState(false)
  const [availableBytes, setAvailableBytes] = useState<number | null>(null)
  const mobile = isMobileSpeechPlatform()
  const runtimeSupported = supportsLocalSpeechRuntime()

  useEffect(() => {
    void initSpeechModels()
    let active = true
    void estimateSpeechStorage().then((estimate) => {
      if (active && estimate) {
        setAvailableBytes(Math.max(0, estimate.quotaBytes - estimate.usageBytes))
      }
    })
    return () => {
      active = false
      if (useReadAloud.getState().messageId?.startsWith(`${SPEECH_PREVIEW_MESSAGE_ID}:`)) {
        stopReadAloud()
      }
    }
  }, [])

  return (
    <>
      <div className={settingsStyles.description}>{t('speechModelsIntro')}</div>
      {!runtimeSupported ? (
        <div className={settingsStyles.error}>{t('speechRuntimeUnavailable')}</div>
      ) : null}
      {storageError ? <div className={settingsStyles.error}>{t('speechStorageUnavailable')}</div> : null}
      {mobile ? <div className={styles.hint}>{t('speechMobileHint')}</div> : null}
      <div className={styles.section}>
        <div className={styles.heading}>{t('speechEngineSection')}</div>
        <EngineSelect kind="asr" label="speechAsrEngine" />
        <EngineSelect kind="tts" label="speechTtsEngine" />
        <AsrLanguageSetting />
        <VoiceAndSpeed />
        <MirrorSetting />
      </div>
      <ModelGroup
        kind="asr"
        title="speechAsrModels"
        mobile={mobile}
        runtimeSupported={runtimeSupported}
      />
      <ModelGroup
        kind="tts"
        title="speechTtsModels"
        mobile={mobile}
        runtimeSupported={runtimeSupported}
      />
      <Row
        label={
          availableBytes !== null
            ? t('speechStorageQuota', {
                size: formatModelSize(used),
                available: formatModelSize(availableBytes),
              })
            : t('speechStorageUsed', { size: formatModelSize(used) })
        }
      >
        <Button
          variant="dangerOutlined"
          size="m"
          disabled={used === 0 || clearing}
          onClick={() => {
            if (useReadAloud.getState().messageId?.startsWith(`${SPEECH_PREVIEW_MESSAGE_ID}:`)) {
              stopReadAloud()
            }
            setClearing(true)
            clearAllSpeechModels()
              .catch(() => showToast({ key: 'speechStorageUnavailable', type: 'error' }))
              .finally(() => setClearing(false))
          }}
        >
          {t('speechClearAll')}
        </Button>
      </Row>
    </>
  )
}
