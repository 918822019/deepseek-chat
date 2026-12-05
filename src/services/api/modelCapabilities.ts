import { isLocalNvidiaAddress, NVIDIA_BASE_URL } from './nvidiaEndpoint.js'
import type { ProviderId } from './providers.js'
import { declaredEfforts } from './reasoningCatalog.js'

import type { ReasoningEffort, ReasoningLevel } from './reasoningValue.js'
export type { ReasoningEffort, ReasoningLevel } from './reasoningValue.js'

// Protocol fields depend on the deployment, even when two endpoints serve the same weights.
type Wire =
  | 'native'
  | 'deepseek-openai'
  | 'effort'
  | 'template-effort'
  | 'toggle'
  | 'low-flag'
  | 'medium-flag'
  | 'effort-or-toggle'
  | 'qwen4'
  | 'deepseek-template'
  | 'template-or-toggle'
  | 'mode'
  | 'metadata-toggle'
type Levels = {
  kind: 'levels'
  wire: Wire
  levels: readonly ReasoningLevel[]
  defaultThinking: boolean
}
type Numeric = {
  kind: 'number'
  unit: 'tokens' | 'effort'
  levels: readonly ReasoningLevel[]
  min: number
  max: number
  initial: number
  defaultThinking: boolean
}
export type ReasoningControl = { kind: 'provider' | 'always' } | Levels | Numeric
export type ModelCapabilities = { reasoning: ReasoningControl; images: number }

const providerDefault: ReasoningControl = { kind: 'provider' }
const fixed: ReasoningControl = { kind: 'always' }
const choices = (
  wire: Wire,
  levels: readonly ReasoningLevel[],
  defaultThinking = true
): Levels => ({ kind: 'levels', wire, levels, defaultThinking })
const native = choices('native', ['none', 'low', 'high', 'max'])
const toggle = choices('toggle', ['none', 'on'])
const lowToMax = choices('effort', ['low', 'high', 'max'])
const three = ['low', 'medium', 'high'] as const
const five = [...three, 'xhigh', 'max'] as const
const step = choices('template-effort', three)
const superLow = choices('low-flag', ['none', 'low', 'high'])
const budget: Numeric = {
  kind: 'number',
  unit: 'tokens',
  levels: ['none', 'on'],
  min: 0,
  max: 32768,
  initial: 16384,
  defaultThinking: true,
}
const numericEffort: Numeric = {
  kind: 'number',
  unit: 'effort',
  levels: ['none'],
  min: 1,
  max: 100,
  initial: 75,
  defaultThinking: true,
}

const nvidia: Record<string, ReasoningControl> = {
  'nvidia/nemotron-3.5-bolt-e4b': toggle,
  'poolside/laguna-xs-2.1': toggle,
  'nvidia/nemotron-3.5-lightning-30b-a3b': budget,
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning': budget,
  'nvidia/nemotron-3-nano-30b-a3b': toggle,
  'nvidia/nemotron-3-super-120b-a12b': superLow,
  'nvidia/nemotron-3.5-super-vl-120b-a12b': superLow,
  'nvidia/nemotron-3-ultra-550b-a55b': choices('medium-flag', ['none', 'medium', 'high']),
  'openai/gpt-oss-20b': choices('effort', three),
  'openai/gpt-oss-120b': choices('effort', three),
  'moonshotai/kimi-k3.1-pro': lowToMax,
  'z-ai/glm-5.3-flash': lowToMax,
  'thinkingmachines/inkling-2-small': choices('effort', five),
  'minimaxai/minimax-m3.1-flash': choices('template-effort', five),
  'mistralai/mistral-large-4-1t-a52b': choices('effort', ['none', 'high'], false),
  'stepfun-ai/step-5-preview': step,
}

const qwen38 = choices('effort-or-toggle', ['none', 'low', 'medium', 'xhigh'])
const v4 = choices('deepseek-template', ['none', 'low', 'high', 'max'])
const nex = choices('effort', ['none', 'medium', 'high'])
const modelscope: Record<string, ReasoningControl> = {
  'deepseek-ai/deepseek-v4.1-flash': numericEffort,
  'deepseek-ai/deepseek-v4.1-flash-1017': numericEffort,
  'deepseek-ai/deepseek-v4-flash-0731': v4,
  'deepseek-ai/deepseek-v4-pro-0813': v4,
  'deepseek-ai/deepseek-v4-pro': choices('deepseek-template', ['none', 'high', 'max']),
  'moonshotai/kimi-k3.1-pro': lowToMax,
  'nex-agi/nex-n2.5-mini': nex,
  'nex-agi/nex-n2.5-pro': nex,
  'minimax/minimax-m3': choices('mode', ['none', 'adaptive', 'on']),
  'qwen/qwen3.5-122b-a10b': toggle,
  'qwen/qwen3.5-27b': toggle,
  'qwen/qwen3.5-35b-a3b': toggle,
  'qwen/qwen3.5-397b-a17b': toggle,
  'qwen/qwen3.8-27b': qwen38,
  'qwen/qwen3.8-flash-next': qwen38,
  'qwen/qwen4-35b-a3b': choices('qwen4', ['none', 'low', 'high', 'xhigh']),
  'zhipuai/glm-4.7-flash': toggle,
  'zhipuai/glm-5.2': choices('template-or-toggle', ['none', 'high', 'max']),
  'shanghai_ai_laboratory/intern-s1': toggle,
  'shanghai_ai_laboratory/intern-s1-mini': toggle,
  'shanghai_ai_laboratory/intern-s2-preview': toggle,
  'xingchen-agi/xing4.1-preview': toggle,
  'paddlepaddle/ernie-4.5-vl-28b-a3b-pt': choices('metadata-toggle', ['none', 'on']),
  'stepfun-ai/step-3.5-flash': fixed,
  'stepfun-ai/step-3.7-flash': step,
  'stepfun-ai/step-5-preview': step,
}

// These published routes forward the same NVIDIA request body. This affects UI
// preferences only and never changes routing, credential scopes or authorization.
const projectNvidia = new Set([
  'https://deepseek-nim.cipherchat1.dpdns.org/v1',
  'https://deepseek-chat.cipherchat1.dpdns.org/proxy/nvidia/v1',
])

export function reasoningScope(provider: ProviderId, baseUrl: string) {
  const address = baseUrl.trim().replace(/\/+$/, '')
  const relay =
    typeof __NVIDIA_RELAY_BASE_URL__ === 'string'
      ? __NVIDIA_RELAY_BASE_URL__.replace(/\/+$/, '')
      : ''
  if (
    !address ||
    provider === 'deepseek' ||
    (provider === 'nvidia' &&
      (address === NVIDIA_BASE_URL ||
        isLocalNvidiaAddress(address) ||
        projectNvidia.has(address) ||
        address === relay)) ||
    (provider === 'modelscope' && address === 'https://api-inference.modelscope.cn/v1')
  ) {
    return ''
  }
  return address
}

export function modelCapabilities(
  provider: ProviderId,
  model: string,
  baseUrl = ''
): ModelCapabilities {
  const id = model.trim().toLowerCase()
  const scope = reasoningScope(provider, baseUrl)
  const catalog =
    provider === 'nvidia' ? nvidia : provider === 'modelscope' ? modelscope : undefined
  const customCatalog =
    provider === 'custom' && (scope === NVIDIA_BASE_URL || projectNvidia.has(scope))
      ? nvidia
      : provider === 'custom' && scope === 'https://api-inference.modelscope.cn/v1'
        ? modelscope
        : undefined
  const lookup = !scope ? catalog : customCatalog
  const known =
    provider === 'deepseek'
      ? native
      : provider === 'custom' &&
          /^https:\/\/api\.deepseek\.com(?:\/v1)?$/.test(scope) &&
          (id === 'deepseek-flash' || id === 'deepseek-v4-pro')
        ? choices('deepseek-openai', native.levels)
        : lookup && Object.hasOwn(lookup, id)
          ? lookup[id]
          : undefined
  const flat = known?.kind === 'levels' && known.wire === 'effort'
  const declared = !known || flat ? declaredEfforts(provider, scope, id) : undefined
  const levels =
    declared?.length && flat && known.levels.includes('none') && !declared.includes('none')
      ? ['none' as const, ...declared]
      : declared
  return {
    reasoning: levels?.length
      ? choices('effort', levels, flat ? known.defaultThinking : false)
      : (known ?? providerDefault),
    images: provider === 'nvidia' && id === 'stepfun-ai/step-5-preview' ? 8 : 0,
  }
}

export const reasoningPreferenceKey = (provider: ProviderId, model: string, baseUrl = '') => {
  const scope = reasoningScope(provider, baseUrl)
  return JSON.stringify([provider, model.trim().toLowerCase(), ...(scope ? [scope] : [])])
}

export function supportedEffort(
  control: ReasoningControl,
  value: unknown
): ReasoningEffort | undefined {
  if (!('levels' in control)) {
    return undefined
  }
  if (typeof value === 'number') {
    return control.kind === 'number' &&
      Number.isSafeInteger(value) &&
      ((value >= control.min && value <= control.max) ||
        (control.unit === 'tokens' && value === -1))
      ? value
      : undefined
  }
  return control.levels.find((level) => level === value)
}

export function reasoningForRequest(control: ReasoningControl, preferred: unknown) {
  const reasoningEffort = supportedEffort(control, preferred)
  return {
    thinking:
      reasoningEffort === undefined
        ? control.kind === 'always' || ('defaultThinking' in control && control.defaultThinking)
        : reasoningEffort !== 'none',
    reasoningEffort,
  }
}

export function nativeReasoningParams(thinking: boolean, value: ReasoningEffort | undefined) {
  const effort = supportedEffort(native, value)
  const enabled = effort === undefined ? thinking : effort !== 'none'
  return {
    thinking: { type: enabled ? 'enabled' : 'disabled' },
    ...(enabled && effort !== undefined && { output_config: { effort } }),
  }
}

export function openAIReasoningParams(
  control: ReasoningControl | undefined,
  value: ReasoningEffort | undefined
) {
  if (!control || !('levels' in control)) {
    return {}
  }
  const effort = supportedEffort(control, value)
  if (effort === undefined) {
    return {}
  }
  const enabled = effort !== 'none'
  const template = (params: Record<string, string | number | boolean>) => ({
    chat_template_kwargs: params,
  })
  if (control.kind === 'number') {
    if (control.unit === 'effort') {
      return template({
        thinking: enabled,
        ...(typeof effort === 'number' && { reasoning_effort: effort }),
      })
    }
    return {
      ...template({ enable_thinking: enabled }),
      ...(typeof effort === 'number' && { reasoning_budget: effort }),
    }
  }
  switch (control.wire) {
    case 'native':
      return {}
    case 'deepseek-openai':
      return {
        thinking: { type: enabled ? 'enabled' : 'disabled' },
        ...(enabled && { reasoning_effort: effort }),
      }
    case 'effort':
      return { reasoning_effort: effort }
    case 'template-effort':
      return template({ reasoning_effort: effort })
    case 'toggle':
      return template({ enable_thinking: enabled })
    case 'low-flag':
    case 'medium-flag': {
      const flag = control.wire === 'low-flag' ? 'low' : 'medium'
      return template({
        enable_thinking: enabled,
        ...(effort === flag && { [flag + '_effort']: true }),
      })
    }
    case 'effort-or-toggle':
      return enabled ? { reasoning_effort: effort } : template({ enable_thinking: false })
    case 'qwen4':
      return template({ reasoning_effort: enabled ? effort : 'off' })
    case 'deepseek-template':
      return template({ thinking: enabled, ...(enabled && { reasoning_effort: effort }) })
    case 'template-or-toggle':
      return template({ enable_thinking: enabled, ...(enabled && { reasoning_effort: effort }) })
    case 'mode':
      return template({
        thinking_mode: effort === 'adaptive' ? 'adaptive' : enabled ? 'enabled' : 'disabled',
      })
    case 'metadata-toggle':
      return { metadata: { enable_thinking: enabled } }
  }
}
