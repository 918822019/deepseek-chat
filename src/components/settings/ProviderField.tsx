import { PROVIDERS, PROVIDER_PRESETS, type ProviderId } from '../../services/api/providers.js'
import { getDesktopBridge } from '../../services/desktopBridge.js'
import { setProviderConfig, useSettings } from '../../services/settings.js'
import { connectionFor } from '../../services/modelPreferences.js'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { NvidiaModelField } from './NvidiaModelField.js'
import styles from './Settings.module.css'

/** 后端选择：DeepSeek 官方，或 NVIDIA / ModelScope / 自定义的 OpenAI 兼容接口 */
export const ProviderField = () => {
  const t = useTranslate()
  const { provider, providerBaseUrl, providerModel } = useSettings()
  const preset = PROVIDER_PRESETS[provider]
  const update = (
    patch: Partial<{ provider: ProviderId; providerBaseUrl: string; providerModel: string }>
  ) => setProviderConfig({ provider, providerBaseUrl, providerModel, ...patch })

  const baseUrl = providerBaseUrl.trim().replace(/\/+$/, '')
  const { relayBaseUrl } = preset
  const desktopNvidia = provider === 'nvidia' && Boolean(getDesktopBridge())
  const connectionOptions =
    provider === 'nvidia'
      ? [
          { value: '', label: t('providerAuto') },
          { value: preset.baseUrl, label: t('providerDirect') },
        ]
      : null
  if (connectionOptions && relayBaseUrl && !desktopNvidia) {
    connectionOptions.push({ value: relayBaseUrl.replace(/\/+$/, ''), label: t('providerRelay') })
  }
  if (
    connectionOptions &&
    baseUrl &&
    !connectionOptions.some((option) => option.value === baseUrl)
  ) {
    connectionOptions.push({ value: baseUrl, label: t('providerCustomAddress') })
  }

  return (
    <div className={styles.cell}>
      <div style={{ width: '100%' }}>
        <div className={styles.label}>{t('providerLabel')}</div>
        <div className={`${styles.row} ${styles.providerSelectors}`}>
          <Select
            ariaLabel={t('providerLabel')}
            value={provider}
            options={PROVIDERS.map((p) => ({
              value: p.id,
              label: p.id === 'custom' ? t('providerCustomLabel') : p.label,
            }))}
            onChange={(value) => setProviderConfig(connectionFor(value))}
          />
          {connectionOptions ? (
            <Select
              ariaLabel={t('providerConnection')}
              value={baseUrl}
              options={connectionOptions}
              onChange={(value) => update({ providerBaseUrl: value })}
            />
          ) : null}
        </div>
        {provider !== 'deepseek' ? (
          <>
            <label className={styles.connectionField}>
              {t('providerBaseUrl')}
              <input
                spellCheck={false}
                placeholder={
                  provider === 'nvidia' && !baseUrl
                    ? t('providerAutoAddress')
                    : preset.baseUrl || t('connectionRequired')
                }
                value={providerBaseUrl}
                onChange={(event) => update({ providerBaseUrl: event.target.value })}
              />
            </label>
            {provider === 'nvidia' &&
              !desktopNvidia &&
              baseUrl === 'https://deepseek-chat-nvidia.918822019.workers.dev/v1' &&
              relayBaseUrl?.startsWith('https://') &&
              relayBaseUrl !== baseUrl && (
                <div className={styles.providerRoute}>
                  <span className={styles.description}>
                    {t('nvidiaRelayMoved', { url: relayBaseUrl })}
                  </span>
                  <Button
                    variant="outlined"
                    size="s"
                    onClick={() => update({ providerBaseUrl: relayBaseUrl })}
                  >
                    {t('nvidiaSwitchRelay')}
                  </Button>
                </div>
              )}
            {desktopNvidia && baseUrl && (
              <div className={styles.providerRoute}>
                <span className={styles.description}>
                  {t(baseUrl === preset.baseUrl ? 'providerNvidiaDesktop' : 'providerNvidiaCustom')}
                </span>
                {baseUrl !== preset.baseUrl && (
                  <Button
                    variant="outlined"
                    size="s"
                    onClick={() => update({ providerBaseUrl: preset.baseUrl })}
                  >
                    {t('providerNvidiaReset')}
                  </Button>
                )}
              </div>
            )}
            {provider === 'nvidia' ? (
              <NvidiaModelField
                baseUrl={baseUrl}
                model={providerModel.trim() || preset.model}
                onChange={(providerModel) => update({ providerModel })}
              />
            ) : (
              <label className={styles.connectionField}>
                {t('providerModelId')}
                <input
                  spellCheck={false}
                  placeholder={preset.model || t('connectionRequired')}
                  value={providerModel}
                  onChange={(event) => update({ providerModel: event.target.value })}
                />
              </label>
            )}
          </>
        ) : null}
      </div>
    </div>
  )
}
