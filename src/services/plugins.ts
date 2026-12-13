import { create } from 'zustand'
import { getDesktopBridge } from './desktopBridge.js'
import { type PluginConfig, type PluginEntry } from './pluginConfig.js'
import { describeResearchTool, type ResearchQuery } from './researchTools.js'
export type { PluginConfig } from './pluginConfig.js'

export type Schema = {
  type?: string | string[]
  title?: string
  description?: string
  enum?: unknown[]
  default?: unknown
  properties?: Record<string, Schema>
  required?: string[]
  [key: string]: unknown
}
export type PluginTool = {
  name: string
  title?: string
  description?: string
  inputSchema: Schema
  readOnly?: boolean | null
  destructive?: boolean | null
}
export type PluginSource = {
  id: string
  plugin: string
  tool: string
  at: number
  title?: string
  url?: string
  automatic?: boolean
}
export type PluginResult = PluginSource & { text: string }
type Issue = { code: string; detail?: string }
type Runtime = {
  status: 'offline' | 'connecting' | 'online' | 'calling' | 'closing'
  tools: PluginTool[]
  request?: string
  result?: PluginResult
  issue?: Issue
}
export const offline: Runtime = { status: 'offline', tools: [] }
const channel = 'workspace-plugins'
const storageKey = 'desktop-workspace:plugins:v1'
const learn: PluginConfig = {
  id: '1cc60a2f-b89c-45ae-8a43-917cbfb1196a',
  name: 'Microsoft Learn',
  kind: 'http',
  endpoint: 'https://learn.microsoft.com/api/mcp',
}
const tokens = new Map<string, string>()
const environments = new Map<string, Record<string, string>>()
const presets: PluginConfig[] = [
  learn,
  {
    id: '42d84727-3109-4ab2-b365-6456484d7dac',
    name: 'DeepWiki',
    kind: 'http',
    endpoint: 'https://mcp.deepwiki.com/mcp',
  },
]

function readConfigs(): PluginConfig[] {
  try {
    const raw = localStorage.getItem(storageKey)
    if (raw === null) {
      return presets
    }
    const items: unknown = JSON.parse(raw)
    if (!Array.isArray(items)) {
      return presets
    }
    return items.filter(
      (p): p is PluginConfig =>
        p &&
        typeof p.id === 'string' &&
        typeof p.name === 'string' &&
        (p.kind === 'http'
          ? typeof p.endpoint === 'string'
          : p.kind === 'stdio' &&
            typeof p.command === 'string' &&
            Array.isArray(p.args) &&
            p.args.every((a: unknown) => typeof a === 'string') &&
            (p.envKeys === undefined ||
              (Array.isArray(p.envKeys) &&
                p.envKeys.every((key: unknown) => typeof key === 'string'))))
    )
  } catch {
    return presets
  }
}

export const usePlugins = create<{
  configs: PluginConfig[]
  selected: string | null
  live: Record<string, Runtime>
  storageError: boolean
}>(() => ({ configs: readConfigs(), selected: null, live: {}, storageError: false }))

export const selectPlugin = (selected: string) => usePlugins.setState({ selected })

function persist(configs: PluginConfig[]) {
  let storageError = false
  try {
    localStorage.setItem(storageKey, JSON.stringify(configs))
  } catch {
    storageError = true
  }
  usePlugins.setState({ configs, storageError })
}
const runtime = (id: string) => usePlugins.getState().live[id] ?? offline
const update = (id: string, value: Runtime) =>
  usePlugins.setState((s) => ({ live: { ...s.live, [id]: value } }))
export const getPluginToken = (id: string) => tokens.get(id) ?? ''
export const getPluginEnvironment = (id: string) => environments.get(id)
function setCredentials({ config, token, environment }: PluginEntry) {
  const id = config.id
  if (token) {
    tokens.set(id, token)
  } else {
    tokens.delete(id)
  }
  if (config.kind === 'stdio') {
    environments.set(id, environment)
  } else {
    environments.delete(id)
  }
}

export function importPlugins(entries: PluginEntry[]) {
  entries.forEach(setCredentials)
  persist([...usePlugins.getState().configs, ...entries.map((entry) => entry.config)])
}

export function savePlugin(
  config: PluginConfig,
  token: string,
  environment: Record<string, string> = {}
) {
  if (runtime(config.id).status !== 'offline') {
    return
  }
  const configs = usePlugins.getState().configs
  setCredentials({ config, token, environment })
  persist(
    configs.some((p) => p.id === config.id)
      ? configs.map((p) =>
          p.id === config.id ? { ...config, researchEnabled: p.researchEnabled } : p
        )
      : [...configs, config]
  )
  update(config.id, offline)
}

function rpc<T>(id: string, action: string, payload: object, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason)
  }
  const bridge = getDesktopBridge()
  if (!bridge) {
    return Promise.reject({ code: 'offline' })
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      if (action === 'call' || action === 'connect') {
        void rpc(crypto.randomUUID(), 'cancel', { request: id }).catch(() => {})
      }
      reject({ code: 'cancelled' })
    }, action === 'cancel' || action === 'disconnect' ? 10_000 : 120_000)
    const cleanup = () => {
      clearTimeout(timer)
      bridge.removeEventListener('message', receive)
      signal?.removeEventListener('abort', abort)
    }
    const abort = () => {
      cleanup()
      void rpc(crypto.randomUUID(), 'cancel', { request: id }).catch(() => {})
      reject(signal?.reason)
    }
    const receive = ({ data }: MessageEvent) => {
      if (data?.id !== id || data.channel !== channel) {
        return
      }
      cleanup()
      if (data.error) {
        reject({ code: data.error, detail: data.detail })
      } else {
        resolve(data.value as T)
      }
    }
    bridge.addEventListener('message', receive)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      bridge.postMessage({
        Type: channel,
        Action: action,
        Id: id,
        Payload: JSON.stringify(payload),
      })
    } catch {
      cleanup()
      reject({ code: 'connection' })
    }
  })
}

const issue = (e: unknown): Issue =>
  e && typeof e === 'object' && 'code' in e && typeof e.code === 'string'
    ? (e as Issue)
    : { code: 'failed' }

function connectionPayload(config: PluginConfig, pluginId: string) {
  const environment = environments.get(config.id)
  if (
    config.kind === 'stdio' &&
    config.envKeys?.some((key) => !environment || !Object.hasOwn(environment, key))
  ) {
    throw { code: 'environment' }
  }
  return {
    ...(config.kind === 'http'
      ? { kind: config.kind, endpoint: config.endpoint, token: tokens.get(config.id) }
      : { kind: config.kind, command: config.command, args: config.args, environment }),
    pluginId,
  }
}

export function enablePluginResearch(id: string, enabled: boolean) {
  persist(
    usePlugins
      .getState()
      .configs.map((config) =>
        config.id === id ? { ...config, researchEnabled: enabled } : config
      )
  )
}

export async function connectPlugin(config: PluginConfig) {
  if (runtime(config.id).status !== 'offline') {
    return
  }
  const request = crypto.randomUUID()
  update(config.id, { ...offline, status: 'connecting', request })
  try {
    const data = await rpc<{ tools: PluginTool[] }>(
      request,
      'connect',
      connectionPayload(config, config.id)
    )
    if (runtime(config.id).request === request) {
      const researchTools = data.tools.flatMap((tool) => describeResearchTool(config, tool) ?? [])
      persist(
        usePlugins.getState().configs.map((p) => (p.id === config.id ? { ...p, researchTools } : p))
      )
      update(config.id, { status: 'online', tools: data.tools })
    }
  } catch (e) {
    if (runtime(config.id).request === request) {
      update(config.id, { ...offline, issue: issue(e) })
    }
  }
}

function currentResearchConfig(expected: PluginConfig) {
  const config = usePlugins.getState().configs.find((p) => p.id === expected.id)
  const same =
    config?.kind === 'http' && expected.kind === 'http'
      ? config.endpoint === expected.endpoint
      : config?.kind === 'stdio' &&
        expected.kind === 'stdio' &&
        config.command === expected.command &&
        JSON.stringify(config.args) === JSON.stringify(expected.args) &&
        JSON.stringify(config.envKeys) === JSON.stringify(expected.envKeys)
  if (!config || !same || config.researchEnabled === false) {
    throw { code: 'offline' }
  }
  return config
}

export async function queryResearchPlugin(
  plan: ResearchQuery,
  signal: AbortSignal
): Promise<PluginResult> {
  const config = currentResearchConfig(plan.candidate.config)
  const live = runtime(config.id)
  if (live.status === 'connecting' || live.status === 'closing' || live.status === 'calling') {
    throw { code: 'busy' }
  }
  // A background lookup owns its temporary session. Manual sessions and their previews stay usable.
  const temporary = live.status === 'offline'
  const pluginId = temporary ? crypto.randomUUID() : config.id
  const request = crypto.randomUUID()
  try {
    const tools = temporary
      ? (
          await rpc<{ tools: PluginTool[] }>(
            crypto.randomUUID(),
            'connect',
            connectionPayload(config, pluginId),
            signal
          )
        ).tools
      : live.tools
    currentResearchConfig(config)
    const tool = tools.find((item) => item.name === plan.candidate.tool.name)
    const spec = tool && describeResearchTool(config, tool)
    if (
      !spec ||
      spec.queryParam !== plan.candidate.tool.queryParam ||
      spec.repository !== plan.candidate.tool.repository
    ) {
      throw { code: 'unavailable' }
    }
    const args: Record<string, string> = {}
    if (spec.queryParam && plan.query) {
      args[spec.queryParam] = plan.query
    }
    if (spec.repository && plan.repository) {
      args.repoName = plan.repository
    }
    const { text } = await rpc<{ text: string }>(
      request,
      'call',
      { pluginId, tool: spec.name, arguments: args },
      signal
    )
    return {
      id: request,
      plugin: config.name,
      tool: spec.name,
      at: Date.now(),
      text,
      automatic: true,
      ...(spec.repository && plan.repository
        ? { url: 'https://deepwiki.com/' + plan.repository }
        : {}),
    }
  } finally {
    if (temporary) {
      const closing = rpc(crypto.randomUUID(), 'disconnect', { pluginId }).catch(() => {})
      if (!signal.aborted) {
        await closing
      }
    }
  }
}

export async function callPlugin(
  config: PluginConfig,
  tool: PluginTool,
  args: Record<string, unknown>
) {
  const live = runtime(config.id)
  if (live.status !== 'online') {
    return
  }
  const request = crypto.randomUUID()
  update(config.id, { ...live, status: 'calling', request, result: undefined, issue: undefined })
  try {
    const { text } = await rpc<{ text: string }>(request, 'call', {
      pluginId: config.id,
      tool: tool.name,
      arguments: args,
    })
    if (runtime(config.id).request === request) {
      update(config.id, {
        status: 'online',
        tools: live.tools,
        result: { id: request, plugin: config.name, tool: tool.name, at: Date.now(), text },
      })
    }
  } catch (e) {
    if (runtime(config.id).request === request) {
      update(config.id, { status: 'online', tools: live.tools, issue: issue(e) })
    }
  }
}

export async function disconnectPlugin(id: string) {
  if (runtime(id).status === 'offline' || runtime(id).status === 'closing') {
    return
  }
  update(id, { ...runtime(id), request: undefined, status: 'closing' })
  try {
    await rpc(crypto.randomUUID(), 'disconnect', { pluginId: id })
    update(id, offline)
  } catch (e) {
    update(id, { ...offline, issue: issue(e) })
  }
}

export function cancelPlugin(id: string) {
  const request = runtime(id).request
  if (request) {
    void rpc(crypto.randomUUID(), 'cancel', { request }).catch(() => {})
  }
}

export function removePlugin(id: string) {
  if (runtime(id).status !== 'offline') {
    return
  }
  tokens.delete(id)
  environments.delete(id)
  persist(usePlugins.getState().configs.filter((p) => p.id !== id))
  usePlugins.setState((s) => {
    const { [id]: removed, ...live } = s.live
    return { live: removed ? live : s.live, selected: s.selected === id ? null : s.selected }
  })
}
