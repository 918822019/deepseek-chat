import { useSettings } from '../settings.js'
import { useSpeechModels } from './modelManager.js'

/** 语音输入是否走本地模型：已选择本地引擎且对应模型已下载 */
export const isLocalAsrActive = (): boolean => {
  const { asrEngine, localAsrModel } = useSettings.getState()
  return asrEngine === 'local' && Boolean(useSpeechModels.getState().installed[localAsrModel])
}

/** 朗读是否走本地模型 */
export const isLocalTtsActive = (): boolean => {
  const { ttsEngine, localTtsModel } = useSettings.getState()
  return ttsEngine === 'local' && Boolean(useSpeechModels.getState().installed[localTtsModel])
}
