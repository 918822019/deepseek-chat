import type { PluginConfig } from './pluginConfig.js'
import type { PluginTool, Schema } from './plugins.js'

export type ResearchTool = {
  name: string
  description: string
  queryParam?: string
  repository?: true
}
export type ResearchCandidate = { id: string; config: PluginConfig; tool: ResearchTool }
export type ResearchQuery = { candidate: ResearchCandidate; query?: string; repository?: string }
const learn = 'https://learn.microsoft.com/api/mcp'
const wiki = 'https://mcp.deepwiki.com/mcp'
const presets: Record<string, ResearchTool[]> = {
  [learn]: [
    {
      name: 'microsoft_docs_search',
      queryParam: 'query',
      description: 'Search Microsoft Learn documentation.',
    },
    {
      name: 'microsoft_code_sample_search',
      queryParam: 'query',
      description: 'Find documented Microsoft code examples.',
    },
  ],
  [wiki]: [
    {
      name: 'ask_wiki_question',
      queryParam: 'question',
      repository: true,
      description: 'Ask a documentation question about a public GitHub repository.',
    },
    {
      name: 'read_wiki_structure',
      repository: true,
      description: 'Read the documentation outline of a public GitHub repository.',
    },
  ],
}
const builtins = (config: PluginConfig) =>
  config.kind === 'http' ? (presets[config.endpoint] ?? []) : []
const queryKey =
  /^(q|query|question|keyword|keywords|text|search|search[_-]?(query|term)|searchtext|term)$/i
const isQuery = (p: Schema | undefined) =>
  p?.type === 'string' || (Array.isArray(p?.type) && p.type.includes('string'))

export function describeResearchTool(
  config: PluginConfig,
  tool: PluginTool
): ResearchTool | undefined {
  const preset = builtins(config).find((p) => p.name === tool.name)
  if (tool.destructive === true || tool.readOnly === false || (!preset && tool.readOnly !== true)) {
    return
  }
  const words = tool.name.replace(/([a-z])([A-Z])/g, '$1_$2')
  if (
    !preset &&
    !/(^|[^a-z])(search|find|lookup|retrieve|ask|query)([^a-z]|$)|检索|搜索|查询/i.test(words)
  ) {
    return
  }
  const schema = tool.inputSchema
  if (
    !schema ||
    (schema.type && schema.type !== 'object') ||
    schema.oneOf ||
    schema.anyOf ||
    schema.$ref ||
    schema.allOf
  ) {
    return
  }
  if (schema.required !== undefined && !Array.isArray(schema.required)) {
    return
  }
  const properties = schema.properties ?? {}
  const queryParam =
    preset?.repository && !preset.queryParam
      ? undefined
      : Object.keys(properties).find((key) => queryKey.test(key) && isQuery(properties[key]))
  if (
    (!queryParam && !preset?.repository) ||
    (preset?.queryParam && preset.queryParam !== queryParam)
  ) {
    return
  }
  if (preset?.repository && !Object.hasOwn(properties, 'repoName')) {
    return
  }
  if (
    (schema.required ?? []).some(
      (p) => p !== queryParam && !(preset?.repository && p === 'repoName')
    )
  ) {
    return
  }
  return {
    name: tool.name,
    description: (tool.description || tool.title || preset?.description || tool.name).slice(0, 320),
    queryParam,
    ...(preset?.repository ? { repository: true } : {}),
  }
}

export function catalogFor(config: PluginConfig): ResearchTool[] {
  if (config.researchEnabled === false) {
    return []
  }
  const saved = config.researchTools
  if (!Array.isArray(saved)) {
    return builtins(config)
  }
  return saved.filter(
    (p) =>
      p &&
      typeof p.name === 'string' &&
      typeof p.description === 'string' &&
      (p.queryParam === undefined ||
        (typeof p.queryParam === 'string' && queryKey.test(p.queryParam))) &&
      (p.queryParam || p.repository === true)
  )
}

export function researchCatalog(configs: PluginConfig[]): ResearchCandidate[] {
  // Interleave catalogs so that a service with many tools cannot crowd out other plugins.
  const groups = configs
    .map((config) => ({ config, tools: catalogFor(config) }))
    .filter((group) => group.tools.length)
  const all: ResearchCandidate[] = []
  for (let index = 0; all.length < 48 && groups.some((g) => index < g.tools.length); index++) {
    for (const group of groups) {
      const tool = group.tools[index]
      if (tool && all.length < 48) {
        all.push({ id: 'T' + (all.length + 1), config: group.config, tool })
      }
    }
  }
  return all
}

export function parseResearchPlan(raw: string, catalog: ResearchCandidate[]): ResearchQuery[] {
  const text = raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1')
  const value: unknown = JSON.parse(text)
  if (
    !value ||
    typeof value !== 'object' ||
    !('queries' in value) ||
    !Array.isArray(value.queries)
  ) {
    throw new Error('plan')
  }
  const plan: ResearchQuery[] = []
  const seen = new Set<string>()
  for (const item of value.queries) {
    if (
      !item ||
      typeof item !== 'object' ||
      Object.keys(item).some((k) => !['tool', 'query', 'repository'].includes(k))
    ) {
      continue
    }
    const candidate = catalog.find((c) => c.id === item.tool)
    if (!candidate) {
      continue
    }
    const query = typeof item.query === 'string' ? item.query.trim() : undefined
    const repository = typeof item.repository === 'string' ? item.repository.trim() : undefined
    if (
      candidate.tool.queryParam
        ? !query || query.length > 400 || /[\r\n]/.test(query) || query.includes('\0')
        : item.query !== undefined
    ) {
      continue
    }
    if (
      candidate.tool.repository
        ? !repository || !/^[a-z\d][a-z\d-]{0,38}\/[a-z\d][a-z\d._-]{0,99}$/i.test(repository)
        : item.repository !== undefined
    ) {
      continue
    }
    const key = JSON.stringify([
      candidate.config.id,
      candidate.tool.name,
      query?.toLowerCase(),
      repository?.toLowerCase(),
    ])
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    plan.push({ candidate, query, repository })
    if (plan.length === 3) {
      break
    }
  }
  if (value.queries.length && !plan.length) {
    throw new Error('plan')
  }
  return plan
}
