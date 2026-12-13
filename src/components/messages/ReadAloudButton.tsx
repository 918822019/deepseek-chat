import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import {
  describeReadAloudError,
  toggleReadAloud,
  useReadAloud,
} from '../../services/speech/readAloud.js'
import { IconPlayMediaOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { showToast } from '../base/toastState.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import { ReadingBars } from './ReadingBars.js'
import { isLocalTtsActive } from '../../services/speech/engineMode.js'

/** 朗读按钮：未朗读时点击开始，加载中或朗读中点击停止；正文原样提交，由服务端过滤 markdown */
export const ReadAloudButton = ({ messageId, text }: { messageId: string; text: string }) => {
  const t = useTranslate()
  const nativeTools = useSettings((state) => state.provider === 'deepseek')
  const localTts = useSettings((state) => state.ttsEngine === 'local')
  const status = useReadAloud((state) => (state.messageId === messageId ? state.status : 'idle'))
  const label = status === 'idle' ? t('ttsPlay') : t('ttsStop')
  return (
    <IconButton
      icon={status === 'idle' ? <IconPlayMediaOutline16 /> : <ReadingBars mode={status} />}
      tooltip={status === 'idle' && !nativeTools && !localTts ? t('chatSpeechUsesDeepSeek') : label}
      aria-label={label}
      tooltipPlacement="bottom"
      onClick={() => {
        if (status !== 'idle' || !nativeTools || isLocalTtsActive() || ensureApiKey()) {
          toggleReadAloud(messageId, text, (error) => showToast(describeReadAloudError(error)))
        }
      }}
    />
  )
}
