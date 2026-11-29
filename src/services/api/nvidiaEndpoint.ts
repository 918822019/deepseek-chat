export const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1'
export const NVIDIA_LOCAL_PATH = '/proxy/nvidia/v1'

export const isLocalNvidiaAddress = (address: string) =>
  address.trim().replace(/\/+$/, '') === NVIDIA_LOCAL_PATH

export function nvidiaRequest(url: string, method = 'GET') {
  const verb = method.toUpperCase()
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
