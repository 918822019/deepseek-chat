import { PROVIDERS, PROVIDER_PRESETS, type ProviderId } from '../../services/api/providers.js'
import { getDesktopBridge } from '../../services/desktopBridge.js'
import { setProviderConfig, useSettings } from '../../services/settings.js'
import { connectionFor } from '../../services/modelPreferences.js'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { NvidiaModelField } from './NvidiaModelField.js'
import styles from './Settings.module.css'

const inputStyle = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '8px 12px',
  marginTop: 8,
  borderRadius: 8,
  border: '1px solid var(--border, #d0d0d0)',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
} as const

/** 后端选择：DeepSeek 官方，或 NVIDIA / ModelScope / 自定义的 OpenAI 兼容接口 */
export const ProviderField = () => {
  const t = useTranslate()
  const { provider, providerBaseUrl, providerModel } = useSettings()
  const preset = PROVIDER_PRESETS[provider]
  const update = (
    patch: Partial<{ provider: ProviderId; providerBaseUrl: string; providerModel: string }>
  ) => setProviderConfig({ provider, providerBaseUrl, providerModel, ...patch })

  const baseUrl = providerBaseUrl.trim().replace(/\/+$/, '')
  const connectionAddress = baseUrl === preset.baseUrl ? '' : baseUrl
  const { relayBaseUrl } = preset
  const desktopNvidia = provider === 'nvidia' && Boolean(getDesktopBridge())
  const connectionOptions =
    relayBaseUrl && !desktopNvidia
      ? [
          { value: '', label: t('providerDirect') },
          { value: relayBaseUrl, label: t('providerRelay') },
        ]
      : null
  if (connectionOptions && connectionAddress && connectionAddress !== relayBaseUrl) {
    connectionOptions.push({ value: connectionAddress, label: t('providerCustomAddress') })
  }

  return (
    <div className={styles.cell}>
      <div style={{ width: '100%' }}>
        <div className={styles.label}>{t('providerLabel')}</div>
        <div className={`${styles.row} ${styles.providerSelectors}`}>
          <Select
            ariaLabel={t('providerLabel')}
            value={provider}
            options={PROVIDERS.map((p) => ({ value: p.id, label: p.label }))}
            onChange={(value) => setProviderConfig(connectionFor(value))}
          />
          {connectionOptions ? (
            <Select
              ariaLabel={t('providerConnection')}
              value={connectionAddress}
              options={connectionOptions}
              onChange={(value) => update({ providerBaseUrl: value })}
            />
          ) : null}
        </div>
        {provider !== 'deepseek' ? (
          <>
            <input
              style={inputStyle}
              aria-label="Base URL"
              spellCheck={false}
              placeholder={`Base URL（默认 ${preset.baseUrl || '必填'}）`}
              value={providerBaseUrl}
              onChange={(event) => update({ providerBaseUrl: event.target.value })}
            />
            {desktopNvidia && (
              <div className={styles.providerRoute}>
                <span className={styles.description}>
                  {t(connectionAddress ? 'providerNvidiaCustom' : 'providerNvidiaDesktop')}
                </span>
                {connectionAddress && (
                  <Button
                    variant="outlined"
                    size="s"
                    onClick={() => update({ providerBaseUrl: '' })}
                  >
                    {t('providerNvidiaReset')}
                  </Button>
                )}
              </div>
            )}
            {provider === 'nvidia' ? (
              <NvidiaModelField
                baseUrl={(baseUrl || preset.baseUrl).replace(/\/+$/, '')}
                model={providerModel.trim() || preset.model}
                onChange={(providerModel) => update({ providerModel })}
              />
            ) : (
              <input
                style={inputStyle}
                spellCheck={false}
                placeholder={`模型 ID（默认 ${preset.model || '必填'}）`}
                value={providerModel}
                onChange={(event) => update({ providerModel: event.target.value })}
              />
            )}
          </>
        ) : null}
      </div>
    </div>
  )
}
