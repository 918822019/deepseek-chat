import type { ProviderId } from './providers.js'

export type ReasoningMode = 'native' | 'template' | 'always' | 'provider'
export type ModelCapabilities = { reasoning: ReasoningMode; images: number }

const nvidiaModels = new Map<string, ModelCapabilities>([
  ['stepfun-ai/step-5-preview', { reasoning: 'always', images: 8 }],
  ['nvidia/nemotron-3.5-lightning-30b-a3b', { reasoning: 'template', images: 0 }],
  ['nvidia/nemotron-3-nano-30b-a3b', { reasoning: 'template', images: 0 }],
])

export function modelCapabilities(provider: ProviderId, model: string): ModelCapabilities {
  if (provider === 'deepseek') {
    return { reasoning: 'native', images: 0 }
  }
  const known = provider === 'nvidia' ? nvidiaModels.get(model.toLowerCase()) : undefined
  return known ?? { reasoning: 'provider', images: 0 }
}
