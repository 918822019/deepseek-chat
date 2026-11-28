import type { PluginResult, PluginSource } from './plugins.js'

export type SearchHit = {
  title: string
  content: string
  url?: URL
  original: Record<string, unknown>
}
export type PluginPreview = { json?: string; hits?: SearchHit[]; single?: SearchHit }
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

export function sourceUrl(value: unknown) {
  if (typeof value !== 'string' || !URL.canParse(value)) {
    return
  }
  const url = new URL(value)
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
    ? url
    : undefined
}

function searchHit(row: unknown): SearchHit | undefined {
  if (!record(row) || typeof row.title !== 'string' || !row.title.trim()) {
    return
  }
  const content = row.content ?? row.snippet ?? row.description
  const address = row.contentUrl ?? row.url
  if (typeof content !== 'string' && typeof address !== 'string') {
    return
  }
  const heading = '# ' + row.title + '\n'
  const body = typeof content === 'string' ? content.trim() : ''
  return {
    title: row.title,
    content: (body.startsWith(heading) ? body.slice(heading.length) : body).trim(),
    url: sourceUrl(address),
    original: row,
  }
}

export function previewPluginResult(text: string): PluginPreview {
  try {
    const data: unknown = JSON.parse(text)
    if (!record(data) && !Array.isArray(data)) {
      return {}
    }
    const json = JSON.stringify(data, null, 2)
    const rows: unknown = Array.isArray(data) ? data : data.results
    if (!Array.isArray(rows) || !rows.length) {
      return { json, single: searchHit(data) }
    }
    const hits: SearchHit[] = []
    for (const row of rows) {
      const hit = searchHit(row)
      if (!hit) {
        return { json }
      }
      hits.push(hit)
    }
    return { json, hits }
  } catch {
    return {}
  }
}

export function selectedPluginResults(
  result: PluginResult,
  hits: SearchHit[],
  selected: Set<number>
): PluginResult[] {
  return hits.flatMap((hit, index) =>
    selected.has(index)
      ? [
          {
            id: result.id + '/' + index,
            plugin: result.plugin,
            tool: result.tool,
            at: result.at,
            title: hit.title,
            url: hit.url?.href,
            text: JSON.stringify(hit.original),
          },
        ]
      : []
  )
}

export const sourceLabel = (source: PluginSource) =>
  source.title ?? source.plugin + ' / ' + source.tool

export function sourceReferences(sources: PluginSource[], heading: string): string {
  const links = new Map<string, string>()
  for (const source of sources) {
    const url = sourceUrl(source.url)
    if (!url || !source.title || links.has(url.href)) {
      continue
    }
    const label = source.title
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/([\\[\]*_<>!&~`])/g, '\\$1')
    const address = url.href
      .replaceAll('\\', '%5C')
      .replaceAll('<', '%3C')
      .replaceAll('>', '%3E')
      .replaceAll('&', '&amp;')
    links.set(url.href, '- [' + label + '](<' + address + '>)')
  }
  return links.size ? '\n## ' + heading + '\n\n' + [...links.values()].join('\n') + '\n' : ''
}
