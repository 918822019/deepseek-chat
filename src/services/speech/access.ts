import { connectionFor, readModelKey } from '../modelPreferences.js'
import { useSettings } from '../settings.js'

export const readSpeechKey = () => {
  const { apiKey, provider, modelKeyLoading } = useSettings.getState()
  return provider === 'deepseek' && !modelKeyLoading
    ? Promise.resolve(apiKey)
    : readModelKey(connectionFor('deepseek'))
}
