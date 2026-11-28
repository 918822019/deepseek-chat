import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import styles from './Plugins.module.css'

type Hit = { title: string; content: string; url?: URL }
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

function preview(text: string): { json?: string; hits?: Hit[] } {
  try {
    const data: unknown = JSON.parse(text)
    if (!record(data) && !Array.isArray(data)) {
      return {}
    }
    const json = JSON.stringify(data, null, 2)
    const rows: unknown = Array.isArray(data) ? data : data.results
    if (!Array.isArray(rows) || !rows.length) {
      return { json }
    }
    const hits: Hit[] = []
    for (const row of rows) {
      if (!record(row) || typeof row.title !== 'string' || !row.title.trim()) {
        return { json }
      }
      const content = row.content ?? row.snippet ?? row.description
      const address = row.contentUrl ?? row.url
      if (typeof content !== 'string' && typeof address !== 'string') {
        return { json }
      }
      let url: URL | undefined
      if (typeof address === 'string' && URL.canParse(address)) {
        const candidate = new URL(address)
        if (
          ['https:', 'http:'].includes(candidate.protocol) &&
          !candidate.username &&
          !candidate.password
        ) {
          url = candidate
        }
      }
      const heading = '# ' + row.title + '\n'
      const body = typeof content === 'string' ? content.trim() : ''
      hits.push({
        title: row.title,
        content: (body.startsWith(heading) ? body.slice(heading.length) : body).trim(),
        url,
      })
    }
    return { json, hits }
  } catch {
    return {}
  }
}

export function PluginOutput({ text }: { text: string }) {
  const t = useTranslate()
  const { json, hits } = useMemo(() => preview(text), [text])
  const [limit, setLimit] = useState(5)
  if (!hits) {
    return (
      <pre className={styles.output} tabIndex={0}>
        {json ?? text}
      </pre>
    )
  }
  return (
    <>
      <ul className={styles.results} aria-label={t('pluginSearchResults', { count: hits.length })}>
        {hits.slice(0, limit).map((hit, index) => (
          <li key={index}>
            {hit.url ? <a href={hit.url.href}>{hit.title}</a> : <strong>{hit.title}</strong>}
            {hit.url && <small>{hit.url.hostname}</small>}
            {hit.content && <p>{hit.content}</p>}
          </li>
        ))}
      </ul>
      {limit < hits.length && (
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
