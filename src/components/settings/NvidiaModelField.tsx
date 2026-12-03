import { useId } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { useModelCatalog } from './useModelCatalog.js'
import { remoteNvidiaBrowser } from '../../services/api/webview2.js'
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
      {catalog.route && catalog.routeNotice && (
        <div role="status" className={styles.description}>
          {t(catalog.routeNotice, { url: catalog.route.baseUrl })}
        </div>
      )}
      {catalog.notice && (
        <div role="status" className={styles.description}>
          {t(catalog.notice)}
          {catalog.notice === 'nvidiaAutoUnavailable' && remoteNvidiaBrowser() && (
            <>
              {' '}
              <a href="http://localhost:8080/" target="_blank" rel="noreferrer">
                {t('nvidiaOpenLocal')}
              </a>
            </>
          )}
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
      {catalog.canRefresh &&
        (catalog.route || (catalog.notice && catalog.notice !== 'modelCatalogLoading')) && (
          <button type="button" className={styles.confirm} onClick={catalog.refresh}>
            {t(baseUrl ? 'nvidiaModelsRetry' : 'nvidiaAutoRetry')}
          </button>
        )}
    </div>
  )
}
