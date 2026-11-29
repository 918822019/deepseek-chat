import { isProviderId, type ProviderId } from '../../services/api/providers.js'

export type ModelChoice = { provider: ProviderId; id: string }

const names: Record<string, string> = {
  ai: 'AI',
  deepseek: 'DeepSeek',
  glm: 'GLM',
  gpt: 'GPT',
  it: 'IT',
  minimax: 'MiniMax',
  nvidia: 'NVIDIA',
  oss: 'OSS',
  vl: 'VL',
}

export function modelName(id: string) {
  const name = id.slice(id.lastIndexOf('/') + 1)
  return (
    name
      .split(/[-_]/)
      .filter(Boolean)
      .map((word) => {
        const lower = word.toLowerCase()
        if (Object.hasOwn(names, lower)) {
          return names[lower]
        }
        if (/^[a-z]?\d+(?:\.\d+)?[bmk]$/i.test(word)) {
          return word.toUpperCase()
        }
        return word.charAt(0).toUpperCase() + word.slice(1)
      })
      .join(' ') || id
  )
}

export function searchModels(ids: string[], value: string) {
  const query = value.trim().normalize('NFKC').toLowerCase()
  if (!query) {
    return ids
  }
  const words = query.split(/[\s/_-]+/).filter(Boolean)
  return ids
    .map((id) => {
      const full = id.normalize('NFKC').toLowerCase()
      const label = modelName(id).normalize('NFKC').toLowerCase()
      const short = full.slice(full.lastIndexOf('/') + 1)
      const rank =
        full === query || short === query || label === query
          ? 0
          : full.startsWith(query) || label.startsWith(query)
            ? 1
            : words.length && words.every((word) => full.includes(word) || label.includes(word))
              ? 2
              : -1
      return { id, rank }
    })
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(({ id }) => id)
}

const recentKey = 'desktop-workspace:recent-model-choices'
export const sameModel = (a: ModelChoice, b: ModelChoice) =>
  a.provider === b.provider && a.id === b.id

export function recentModels(): ModelChoice[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(recentKey) ?? 'null')
    if (!Array.isArray(value)) {
      return []
    }
    return value
      .filter(
        (item): item is ModelChoice =>
          item &&
          isProviderId(item.provider) &&
          typeof item.id === 'string' &&
          item.id.length > 0 &&
          item.id.length <= 256
      )
      .slice(0, 5)
  } catch {
    return []
  }
}

export function rememberModel(choice: ModelChoice) {
  try {
    localStorage.setItem(
      recentKey,
      JSON.stringify(
        [choice, ...recentModels().filter((item) => !sameModel(item, choice))].slice(0, 5)
      )
    )
  } catch {
    // Model settings can be saved even when the list of recent choices cannot.
  }
}
