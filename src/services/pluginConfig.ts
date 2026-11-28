import type { ResearchTool } from './researchTools.js'

export type PluginConfig = (
  | { id: string; name: string; kind: 'http'; endpoint: string }
  | { id: string; name: string; kind: 'stdio'; command: string; args: string[]; envKeys?: string[] }
) & { researchEnabled?: boolean; researchTools?: ResearchTool[] }
export type PluginEntry = {
  config: PluginConfig
  token: string
  environment: Record<string, string>
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function pluginEndpoint(raw: string) {
  const url = new URL(raw.trim())
  const loopback =
    url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.[0-9.]+$/.test(url.hostname)
  if (
    !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new Error('url')
  }
  return url.href
}

export function pluginArguments(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 96 ||
    !value.every((v) => typeof v === 'string' && !v.includes('\0'))
  ) {
    throw new Error('args')
  }
  return value
}

export function pluginEnvironment(value: unknown): Record<string, string> {
  if (!object(value)) {
    throw new Error('env')
  }
  const entries = Object.entries(value)
  if (
    entries.length > 64 ||
    entries.some(
      ([k, v]) =>
        !k || k.includes('=') || k.includes('\0') || typeof v !== 'string' || v.includes('\0')
    )
  ) {
    throw new Error('env')
  }
  return value as Record<string, string>
}

export function parsePluginImport(text: string, existing: PluginConfig[]): PluginEntry[] {
  const input: unknown = JSON.parse(text)
  if (!object(input) || !object(input.mcpServers)) {
    throw new Error('config')
  }
  const servers = Object.entries(input.mcpServers)
  if (!servers.length) {
    throw new Error('config')
  }
  const names = new Set(existing.map((p) => p.name.toLowerCase()))
  return servers.map(([label, data]) => {
    const name = label.trim()
    if (!name || name.length > 100 || !object(data)) {
      throw new Error('config')
    }
    if (names.has(name.toLowerCase())) {
      throw new Error('duplicate')
    }
    names.add(name.toLowerCase())
    const id = crypto.randomUUID()
    if (typeof data.url === 'string') {
      if (
        (data.type !== undefined && data.type !== 'http' && data.type !== 'streamable-http') ||
        Object.keys(data).some((k) => !['type', 'url', 'headers'].includes(k))
      ) {
        throw new Error('config')
      }
      const headers = data.headers === undefined ? {} : data.headers
      if (!object(headers)) {
        throw new Error('config')
      }
      let token = ''
      for (const [key, value] of Object.entries(headers)) {
        const match = typeof value === 'string' && /^Bearer ([^\s]+)$/i.exec(value)
        if (key.toLowerCase() !== 'authorization' || !match || token) {
          throw new Error('config')
        }
        token = match[1]
      }
      return {
        config: { id, name, kind: 'http', endpoint: pluginEndpoint(data.url) },
        token,
        environment: {},
      }
    }
    if (
      typeof data.command !== 'string' ||
      !data.command.trim() ||
      data.command.includes('\0') ||
      (data.type !== undefined && data.type !== 'stdio') ||
      Object.keys(data).some((k) => !['type', 'command', 'args', 'env'].includes(k))
    ) {
      throw new Error('config')
    }
    const args = pluginArguments(data.args === undefined ? [] : data.args)
    const environment = pluginEnvironment(data.env === undefined ? {} : data.env)
    const config: PluginConfig = {
      id,
      name,
      kind: 'stdio',
      command: data.command.trim(),
      args,
      envKeys: Object.keys(environment),
    }
    return { config, token: '', environment }
  })
}
