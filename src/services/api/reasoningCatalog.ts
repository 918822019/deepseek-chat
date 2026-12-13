import { isWireLevel, type ReasoningLevel } from './reasoningValue.js'
import type { ProviderId } from './providers.js'

type Catalog = Map<string, ReasoningLevel[]>
const cache = new Map<string, Catalog>()
const listeners = new Set<() => void>()
let revision = 0
export const catalogRevision = () => revision
export const subscribeReasoningCatalog = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const slot = (provider: ProviderId, scope: string) =>
  'chat-demo:catalog-efforts:' + JSON.stringify([provider, scope])
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const levels = (values: unknown) =>
  Array.isArray(values) ? [...new Set(values.slice(0, 32).filter(isWireLevel))] : []

export function declaredEfforts(provider: ProviderId, scope: string, id: string) {
  const key = slot(provider, scope)
  let catalog = cache.get(key)
  if (!catalog) {
    catalog = new Map()
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (record(saved)) {
        for (const [model, raw] of Object.entries(saved).slice(0, 1600)) {
          const valid = levels(raw)
          if (model.length <= 256 && valid.length) {
            catalog.set(model, valid)
          }
        }
      }
    } catch {
      /* Storage is optional. */
    }
    cache.set(key, catalog)
  }
  return catalog.get(id)
}

// Only consume an explicit per-model list of wire values. A generic "reasoning"
// capability or a model name alone cannot tell us which settings an endpoint accepts.
export function rememberCatalogEfforts(provider: ProviderId, scope: string, response: unknown) {
  if (!record(response) || !Array.isArray(response.data)) {
    return
  }
  const catalog: Catalog = new Map()
  for (const model of response.data.slice(0, 1600)) {
    if (
      !record(model) ||
      typeof model.id !== 'string' ||
      !model.id.trim() ||
      model.id.length > 256
    ) {
      continue
    }
    const valid = levels(
      record(model.effort) && Array.isArray(model.effort.supported_levels)
        ? model.effort.supported_levels
        : model.supported_reasoning_efforts
    )
    if (valid.length) {
      catalog.set(model.id.trim().toLowerCase(), valid)
    }
  }
  const key = slot(provider, scope)
  const serialized = JSON.stringify(Object.fromEntries(catalog))
  const previous = cache.get(key)
  if (previous && serialized === JSON.stringify(Object.fromEntries(previous))) {
    return
  }
  cache.set(key, catalog)
  try {
    if (catalog.size) {
      localStorage.setItem(key, serialized)
    } else {
      localStorage.removeItem(key)
    }
  } catch {
    /* Keep the live response in memory. */
  }
  revision++
  for (const listener of listeners) {
    listener()
  }
}
