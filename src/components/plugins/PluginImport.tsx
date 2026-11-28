import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { parsePluginImport } from '../../services/pluginConfig.js'
import { importPlugins, usePlugins } from '../../services/plugins.js'
import { Button } from '../base/Button.js'
import styles from './Plugins.module.css'

export function PluginImport({ done, cancel }: { done: (id: string) => void; cancel: () => void }) {
  const t = useTranslate()
  const [text, setText] = useState('')
  const [error, setError] = useState<'pluginBadImport' | 'pluginDuplicate' | null>(null)
  return (
    <form
      className={styles.panel}
      onSubmit={(event) => {
        event.preventDefault()
        try {
          const entries = parsePluginImport(text, usePlugins.getState().configs)
          importPlugins(entries)
          done(entries[0].config.id)
        } catch (e) {
          setError(
            e instanceof Error && e.message === 'duplicate' ? 'pluginDuplicate' : 'pluginBadImport'
          )
        }
      }}
    >
      <h2>{t('pluginImport')}</h2>
      <label className={styles.field}>
        {t('pluginImportJson')}
        <textarea
          aria-label={t('pluginImportJson')}
          rows={8}
          spellCheck={false}
          autoComplete="off"
          required
          autoFocus
          value={text}
          placeholder={
            '{\n  "mcpServers": {\n    "Docs": { "url": "https://learn.microsoft.com/api/mcp" }\n  }\n}'
          }
          onChange={(e) => {
            setText(e.target.value)
            setError(null)
          }}
        />
        <small>{t('pluginImportHint')}</small>
      </label>
      {error && (
        <p className={styles.error} role="alert">
          {t(error)}
        </p>
      )}
      <div className={styles.inline}>
        <Button type="submit" size="m">
          {t('pluginImportSave')}
        </Button>
        <Button size="m" variant="outlined" onClick={cancel}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  )
}
