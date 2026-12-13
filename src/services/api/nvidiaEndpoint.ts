export const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1'
export const NVIDIA_LOCAL_PATH = '/proxy/nvidia/v1'
export const NVIDIA_PARSE_PATH = '/document/parse'
export const NVIDIA_PDF_OCR_PAGES = 12
export const NVIDIA_PARSE_URL =
  'https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3.5-parse/parse'

export const canParseNvidiaPdf = (apiKey: string | null | undefined, baseUrl: string) => {
  const address = baseUrl.trim().replace(/\/+$/, '')
  return Boolean(
    apiKey &&
    /^nvapi-[^\s,]+$/i.test(apiKey) &&
    (!address ||
      address === NVIDIA_BASE_URL ||
      address === NVIDIA_LOCAL_PATH ||
      address === __NVIDIA_RELAY_BASE_URL__?.trim().replace(/\/+$/, ''))
  )
}

export const isLocalNvidiaAddress = (address: string) =>
  address.trim().replace(/\/+$/, '') === NVIDIA_LOCAL_PATH

export function nvidiaRequest(url: string, method = 'GET') {
  const verb = method.toUpperCase()
  if (
    verb === 'POST' &&
    (url === NVIDIA_PARSE_URL || url === NVIDIA_LOCAL_PATH + NVIDIA_PARSE_PATH)
  ) {
    return { route: 'parse', path: NVIDIA_LOCAL_PATH + NVIDIA_PARSE_PATH }
  }
  if (
    verb === 'GET' &&
    (url === NVIDIA_BASE_URL + '/models' || url === NVIDIA_LOCAL_PATH + '/models')
  ) {
    return { route: 'models', path: NVIDIA_LOCAL_PATH + '/models' }
  }
  if (
    verb === 'POST' &&
    (url === NVIDIA_BASE_URL + '/chat/completions' ||
      url === NVIDIA_LOCAL_PATH + '/chat/completions')
  ) {
    return { route: 'chat', path: NVIDIA_LOCAL_PATH + '/chat/completions' }
  }
  return null
}

// A busy model can return 503 while the relay itself is healthy.
export function nvidiaChatIssue(status: number, message: string) {
  if (status === 404 || status === 410) {
    return 'nvidiaTestModelUnavailable' as const
  }
  if (status === 429) {
    return 'nvidiaRateLimited' as const
  }
  if (status === 503 && /overload|queue|max_wait_ms|capacity|temporarily busy/i.test(message)) {
    return 'nvidiaModelBusy' as const
  }
  return null
}
