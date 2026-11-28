import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { sourceLabel } from '../../services/pluginResults.js'
import type { PluginSource } from '../../services/plugins.js'
import { loadPluginSource } from '../../services/tasks/history.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { PluginOutput } from '../plugins/PluginOutput.js'
import { TaskIcon } from './TaskIcon.js'
import { TaskSourceDialog } from './TaskSourceDialog.js'
import styles from './Workbench.module.css'

export function PluginSourceList({
  sources,
  onRemove,
}: {
  sources: PluginSource[]
  onRemove?: (id: string) => void
}) {
  const t = useTranslate()
  const [view, setView] = useState<PluginSource | null>(null)
  return (
    <>
      <ul className={styles.savedSources}>
        {sources.map((source) => (
          <li key={source.id} className={styles.sourceRow}>
            <button
              type="button"
              className={styles.sourceLink}
              onClick={() => setView(source)}
              aria-label={t('pluginPreviewSource', { name: sourceLabel(source) })}
            >
              <TaskIcon name="file" size={16} />
              <span>
                <strong>{sourceLabel(source)}</strong>
                {source.title && (
                  <small>
                    {source.plugin} / {source.tool}
                  </small>
                )}
              </span>
            </button>
            {onRemove && (
              <button
                type="button"
                className={styles.textButton}
                onClick={() => onRemove(source.id)}
                aria-label={t('pluginDetachSource', { name: sourceLabel(source) })}
              >
                {t('pluginRemoveSource')}
              </button>
            )}
          </li>
        ))}
      </ul>
      {view && <SavedSource key={view.id} source={view} close={() => setView(null)} />}
    </>
  )
}

function SavedSource({ source, close }: { source: PluginSource; close: () => void }) {
  const t = useTranslate()
  const locale = useSettings((s) => s.locale)
  const [text, setText] = useState<string | undefined | null>()
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    setText(undefined)
    loadPluginSource(source.id).then(
      (value) => {
        if (active) {
          setText(value ?? null)
        }
      },
      () => {
        if (active) {
          setText(null)
        }
      }
    )
    return () => {
      active = false
    }
  }, [source.id, reload])
  const date = new Date(source.at)
  return (
    <TaskSourceDialog title={t('pluginSavedSource')} onClose={close}>
      <div className={styles.snapshot}>
        <div className={styles.snapshotMeta}>
          <strong>
            {source.plugin} / {source.tool}
          </strong>
          {Number.isFinite(date.getTime()) && (
            <time dateTime={date.toISOString()}>
              {t('pluginRetrieved', {
                time: new Intl.DateTimeFormat(locale, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }).format(date),
              })}
            </time>
          )}
        </div>
        {text === undefined ? (
          <p role="status">{t('taskLoadingPreview')}</p>
        ) : text === null ? (
          <div role="alert">
            <p>{t('pluginSourceMissing', { name: sourceLabel(source) })}</p>
            <Button size="m" variant="outlined" onClick={() => setReload((n) => n + 1)}>
              {t('retry')}
            </Button>
          </div>
        ) : (
          <PluginOutput text={text} />
        )}
      </div>
    </TaskSourceDialog>
  )
}
