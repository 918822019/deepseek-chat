import { useId } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { useModelCatalog } from './useModelCatalog.js'
import styles from './Settings.module.css'

export const NvidiaModelField = ({
  baseUrl,
  model,
  onChange,
}: {
  baseUrl: string
  model: string
  onChange: (model: string) => void
}) => {
  const t = useTranslate()
  const id = useId()
  const key = useSettings((s) => s.apiKey)
  const catalog = useModelCatalog('nvidia', baseUrl, key)
  const models = [...new Set([model, ...catalog.models].filter(Boolean))]
  return (
    <div className={styles.modelPicker}>
      <label className={styles.label} htmlFor={id}>
        {t('nvidiaModelLabel')}
      </label>
      <select
        id={id}
        className={styles.modelSelect}
        value={model}
        onChange={(e) => onChange(e.target.value)}
      >
        {models.map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
      {catalog.notice && (
        <div role="status" className={styles.description}>
          {t(catalog.notice)}
          {(catalog.notice === 'modelCatalogNvidiaBrowser' ||
            catalog.notice === 'nvidiaDirectUnavailable') && (
            <>
              {' '}
              <a
                href="https://github.com/918822019/deepseek-chat/releases"
                target="_blank"
                rel="noreferrer"
              >
                {t('nvidiaClientDownloads')}
              </a>
            </>
          )}
        </div>
      )}
      {catalog.canRefresh && catalog.notice && catalog.notice !== 'modelCatalogLoading' && (
        <button type="button" className={styles.confirm} onClick={catalog.refresh}>
          {t('nvidiaModelsRetry')}
        </button>
      )}
    </div>
  )
}
