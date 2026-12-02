import { useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { parsePluginImport } from '../../services/pluginConfig.js'
import { importPlugins, usePlugins } from '../../services/plugins.js'
import { Button } from '../base/Button.js'
import styles from './Plugins.module.css'

export function PluginImport({ done, cancel }: { done: (id: string) => void; cancel: () => void }) {
  const t = useTranslate()
  const [text, setText] = useState('')
  const revision = useRef(0)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<'pluginBadImport' | 'pluginDuplicate' | null>(null)
  return (
    <form
      className={styles.panel}
      onSubmit={(event) => {
        event.preventDefault()
        if (reading) {
          return
        }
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
        {t('pluginImportFile')}
        <input
          type="file"
          accept=".json,application/json"
          onChange={async (event) => {
            const file = event.currentTarget.files?.[0]
            const request = ++revision.current
            setReading(Boolean(file))
            if (!file) {
              return
            }
            try {
              const contents = await file.text()
              if (request === revision.current) {
                setText(contents.replace(/^\uFEFF/, ''))
                setError(null)
              }
            } catch {
              if (request === revision.current) {
                setError('pluginBadImport')
              }
            } finally {
              if (request === revision.current) {
                setReading(false)
              }
            }
          }}
        />
      </label>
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
            revision.current += 1
            setReading(false)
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
        <Button type="submit" size="m" disabled={reading}>
          {t('pluginImportSave')}
        </Button>
        <Button size="m" variant="outlined" onClick={cancel}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  )
}
