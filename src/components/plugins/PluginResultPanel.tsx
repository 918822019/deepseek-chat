import { useMemo, useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { getDraft, setDraftText } from '../../services/chat/drafts.js'
import { newChat } from '../../services/chat/store.js'
import {
  previewPluginResult,
  selectedPluginResults,
  sourceLabel,
} from '../../services/pluginResults.js'
import type { PluginResult } from '../../services/plugins.js'
import { clearOverlayStage } from '../../app/stage.js'
import { attachPluginResults, goToChat, goToTasks } from '../../services/tasks/store.js'
import { Button } from '../base/Button.js'
import { PluginOutput } from './PluginOutput.js'
import styles from './Plugins.module.css'

export function PluginResultPanel({
  result,
  onAttached,
}: {
  result: PluginResult
  onAttached?: () => void
}) {
  const t = useTranslate()
  const preview = useMemo(() => previewPluginResult(result.text), [result.text])
  const [pick, setPick] = useState(!!onAttached)
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [adding, setAdding] = useState(false)
  const [sourceError, setSourceError] = useState(false)
  const hits = preview.hits
  const picking = !!hits && pick
  const disabled = adding || (picking && !selected.size)
  const chosen = () => (pick && hits ? selectedPluginResults(result, hits, selected) : [result])
  const attached = onAttached ?? goToTasks
  const toggle = (index: number) =>
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(index)) {
        next.delete(index)
      } else {
        next.add(index)
      }
      return next
    })

  return (
    <section className={styles.panel}>
      <h2>{t('pluginResult')}</h2>
      <p className={styles.address}>
        {result.plugin} / {result.tool}
      </p>
      {hits && (
        <div className={styles.pickBar}>
          <div className={styles.switch} role="group" aria-label={t('pluginResultRange')}>
            <button type="button" aria-pressed={pick} onClick={() => setPick(true)}>
              {t('pluginPickHits')}
            </button>
            <button type="button" aria-pressed={!pick} onClick={() => setPick(false)}>
              {t('pluginWholeResult')}
            </button>
          </div>
          {picking && (
            <div className={styles.inline}>
              <span role="status">
                {t('pluginPickedCount', { count: selected.size, total: hits.length })}
              </span>
              <button
                type="button"
                className={styles.link}
                onClick={() =>
                  setSelected(
                    selected.size === hits.length
                      ? new Set()
                      : new Set(hits.map((_, index) => index))
                  )
                }
              >
                {t(selected.size === hits.length ? 'pluginClearHits' : 'pluginAllHits')}
              </button>
            </div>
          )}
        </div>
      )}
      <PluginOutput
        text={result.text}
        preview={preview}
        selection={picking ? { indices: selected, toggle } : undefined}
      />
      <div className={clsx(styles.inline, onAttached && styles.attachActions)}>
        <Button
          size="m"
          disabled={disabled}
          onClick={async () => {
            setAdding(true)
            setSourceError(false)
            try {
              await attachPluginResults(chosen())
              attached()
            } catch {
              setSourceError(true)
            } finally {
              setAdding(false)
            }
          }}
        >
          {picking ? t('pluginAddPicked', { count: selected.size }) : t('pluginUseTask')}
        </Button>
        <Button
          size="m"
          variant="outlined"
          disabled={disabled}
          onClick={() => {
            const sources = chosen().map((item) => sourceLabel(item) + '\n' + item.text)
            newChat()
            const prior = getDraft(null).text
            setDraftText(null, [prior, ...sources].filter(Boolean).join('\n\n'))
            clearOverlayStage()
            goToChat()
          }}
        >
          {t(picking ? 'pluginChatPicked' : 'pluginUseChat')}
        </Button>
      </div>
      {sourceError && (
        <p className={styles.error} role="alert">
          {t('pluginStorageError')}
        </p>
      )}
    </section>
  )
}
