import { isLocalNvidiaAddress, NVIDIA_BASE_URL } from './nvidiaEndpoint.js'
import type { ProviderId } from './providers.js'

export const reasoningEfforts = ['none', 'low', 'medium', 'high', 'max'] as const
export type ReasoningEffort = (typeof reasoningEfforts)[number]
export type ReasoningControl =
  | { kind: 'native' | 'template' | 'always' | 'provider' }
  | { kind: 'effort' | 'template-effort'; levels: readonly ReasoningEffort[] }
export type ModelCapabilities = { reasoning: ReasoningControl; images: number }

const providerDefault: ReasoningControl = { kind: 'provider' }
const native: ReasoningControl = { kind: 'native' }
const template: ReasoningControl = { kind: 'template' }
const gptOss: ReasoningControl = { kind: 'effort', levels: ['low', 'medium', 'high'] }

const nvidiaModels = new Map<string, ModelCapabilities>([
  ['stepfun-ai/step-5-preview', { reasoning: { kind: 'always' }, images: 8 }],
  ['nvidia/nemotron-3.5-lightning-30b-a3b', { reasoning: template, images: 0 }],
  ['nvidia/nemotron-3-nano-30b-a3b', { reasoning: template, images: 0 }],
  ['nvidia/nemotron-3-super-120b-a12b', { reasoning: template, images: 0 }],
  [
    'nvidia/nemotron-3-ultra-550b-a55b',
    { reasoning: { kind: 'template-effort', levels: ['none', 'medium', 'high'] }, images: 0 },
  ],
  [
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    { reasoning: template, images: 0 },
  ],
  ['openai/gpt-oss-20b', { reasoning: gptOss, images: 0 }],
  ['openai/gpt-oss-120b', { reasoning: gptOss, images: 0 }],
  [
    'moonshotai/kimi-k3.1-pro',
    { reasoning: { kind: 'effort', levels: ['low', 'high', 'max'] }, images: 0 },
  ],
  [
    'mistralai/mistral-large-4-1t-a52b',
    { reasoning: { kind: 'effort', levels: ['none', 'high'] }, images: 0 },
  ],
])

export function modelCapabilities(
  provider: ProviderId,
  model: string,
  baseUrl = ''
): ModelCapabilities {
  if (provider === 'deepseek') {
    return { reasoning: native, images: 0 }
  }
  const known = provider === 'nvidia' ? nvidiaModels.get(model.trim().toLowerCase()) : undefined
  const address = baseUrl.trim().replace(/\/+$/, '')
  const relay =
    typeof __NVIDIA_RELAY_BASE_URL__ === 'string' ? __NVIDIA_RELAY_BASE_URL__.replace(/\/+$/, '') : ''
  const official =
    !address || address === NVIDIA_BASE_URL || isLocalNvidiaAddress(address) || address === relay
  return {
    reasoning: (official && known?.reasoning) || providerDefault,
    images: known?.images ?? 0,
  }
}

export const reasoningPreferenceKey = (provider: ProviderId, model: string) =>
  JSON.stringify([provider, model.trim().toLowerCase()])

export const supportedEffort = (
  reasoning: ReasoningControl,
  effort: ReasoningEffort | undefined
) => (effort && 'levels' in reasoning && reasoning.levels.includes(effort) ? effort : undefined)

export function reasoningForRequest(
  reasoning: ReasoningControl,
  enabled: boolean,
  preferred: ReasoningEffort | undefined
) {
  const reasoningEffort = supportedEffort(reasoning, preferred)
  return {
    thinking:
      reasoning.kind === 'always' ||
      ((reasoning.kind === 'native' || reasoning.kind === 'template') && enabled) ||
      (reasoningEffort !== undefined && reasoningEffort !== 'none'),
    reasoningEffort,
  }
}

export function openAIReasoningParams(
  reasoning: ReasoningControl | undefined,
  thinking: boolean,
  requestedEffort: ReasoningEffort | undefined
) {
  if (!reasoning) {
    return {}
  }
  if (reasoning.kind === 'template') {
    return { chat_template_kwargs: { enable_thinking: thinking } }
  }
  const effort = supportedEffort(reasoning, requestedEffort)
  if (!effort) {
    return {}
  }
  if (reasoning.kind === 'template-effort') {
    return {
      chat_template_kwargs: {
        enable_thinking: effort !== 'none',
        ...(effort === 'medium' && { medium_effort: true }),
      },
    }
  }
  return { reasoning_effort: effort }
}
