import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { previewPluginResult, type PluginPreview } from '../../services/pluginResults.js'
import styles from './Plugins.module.css'

export function PluginOutput({
  text,
  preview,
  selection,
}: {
  text: string
  preview?: PluginPreview
  selection?: { indices: Set<number>; toggle: (index: number) => void }
}) {
  const t = useTranslate()
  const { json, hits, single } = useMemo(
    () => preview ?? previewPluginResult(text),
    [preview, text]
  )
  const [limit, setLimit] = useState(5)
  if (!hits && !single) {
    return (
      <pre className={styles.output} tabIndex={0}>
        {json ?? text}
      </pre>
    )
  }
  return (
    <>
      {single && (
        <div className={styles.singleHit}>
          {single.url ? (
            <a href={single.url.href}>{single.title}</a>
          ) : (
            <strong>{single.title}</strong>
          )}
          {single.content && <div>{single.content}</div>}
        </div>
      )}
      {hits && (
        <ul
          className={styles.results}
          aria-label={t('pluginSearchResults', { count: hits.length })}
        >
          {hits.slice(0, limit).map((hit, index) => (
            <li key={index} className={selection ? styles.selectableHit : undefined}>
              {selection && (
                <input
                  type="checkbox"
                  aria-label={t('pluginSelectHit', { index: index + 1, title: hit.title })}
                  checked={selection.indices.has(index)}
                  onChange={() => selection.toggle(index)}
                />
              )}
              <div className={styles.hitText}>
                {hit.url ? <a href={hit.url.href}>{hit.title}</a> : <strong>{hit.title}</strong>}
                {hit.url && <small>{hit.url.hostname}</small>}
                {hit.content && <p>{hit.content}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {hits && limit < hits.length && (
        <button type="button" className={styles.link} onClick={() => setLimit(limit + 5)}>
          {t('pluginMoreResults', { count: Math.min(5, hits.length - limit) })}
        </button>
      )}
      <details>
        <summary>{t('pluginOriginalResult')}</summary>
        <pre className={styles.output} tabIndex={0}>
          {text}
        </pre>
      </details>
    </>
  )
}
