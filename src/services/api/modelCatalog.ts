// Some NVIDIA entries omit model_type. Their IDs still identify specialized services.
const nonChatNvidiaId =
  /(?:^|[/-])(?:embed(?:dings?|qa)?|nvembedqa|nvclip|rerank(?:er|ing)?|nemoguard|guard|safety|gliner2|ai-synthetic-video-detector|ising-calibration|riva-translate)(?:[/-]|$)/i
const nonChatModelTypes = new Set([
  'embedding',
  'embeddings',
  'rerank',
  'reranking',
  'classification',
  'moderation',
  'text-to-speech',
  'speech-to-text',
  'text-to-image',
  'text-to-video',
])

export function chatModelIds(catalog: unknown): string[] | null {
  if (
    !catalog ||
    typeof catalog !== 'object' ||
    !('data' in catalog) ||
    !Array.isArray(catalog.data)
  ) {
    return null
  }
  const models = new Set<string>()
  for (const model of catalog.data as unknown[]) {
    if (!model || typeof model !== 'object' || !('id' in model) || typeof model.id !== 'string') {
      continue
    }
    const id = model.id.trim()
    const type =
      'model_type' in model && typeof model.model_type === 'string'
        ? model.model_type.trim().toLowerCase()
        : ''
    if (id && id.length <= 256 && !nonChatModelTypes.has(type) && !nonChatNvidiaId.test(id)) {
      models.add(id)
    }
  }
  return [...models].sort((a, b) => a.localeCompare(b, 'en')).slice(0, 1600)
}
