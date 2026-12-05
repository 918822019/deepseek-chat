export const reasoningLevels = [
  'none',
  'on',
  'adaptive',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const
export type BuiltinLevel = (typeof reasoningLevels)[number]
type DeclaredLevel = string & { readonly __declaredLevel: unique symbol }
export type ReasoningLevel = BuiltinLevel | DeclaredLevel

export const isWireLevel = (value: unknown): value is ReasoningLevel =>
  typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value)
export type ReasoningEffort = ReasoningLevel | number

export const isReasoningEffort = (value: unknown): value is ReasoningEffort =>
  isWireLevel(value) ||
  (typeof value === 'number' && Number.isSafeInteger(value) && value >= -1 && value <= 32768)
