import { Capacitor } from '@capacitor/core'
import { useState } from 'react'
import { IconEditOutline16 } from '../base/icons.js'
import { restoreModelSettings, useSettings } from '../../services/settings.js'
import { useIsMobile } from '../../app/viewport.js'
import { IconButton } from '../base/IconButton.js'
import { useApiKeyForm } from './useApiKeyForm.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './Settings.module.css'

/** API Key 的编辑状态：输入框与移动端底部的「确定」按钮共用 */
export const useApiKeyEditor = () => {
  const apiKey = useSettings((state) => state.apiKey)
  const [editing, setEditing] = useState(false)
  const form = useApiKeyForm(() => setEditing(false))
  return { apiKey, editing, setEditing, form, showInput: !apiKey || editing }
}

type ApiKeyEditor = ReturnType<typeof useApiKeyEditor>

/** API Key：保存后只显示掩码，点编辑按钮才能重新输入 */
export const ApiKeyField = ({ editor }: { editor: ApiKeyEditor }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const { apiKey, editing, setEditing, form } = editor
  const isNvidia = useSettings((s) => s.provider === 'nvidia')
  const storageError = useSettings((s) => s.modelSettingsError)

  return (
    <div className={styles.cell}>
      <div className={styles.apiKey}>
        <div className={styles.label}>
          {apiKey && !editing ? t('apiKeyStored') : t('apiKeyStart')}
        </div>
        {apiKey && !editing ? (
          <div className={styles.apiKeySaved}>
            <span className={styles.apiKeyMask} aria-hidden="true">
              ••••••••
            </span>
            <button
              type="button"
              className={styles.confirm}
              disabled={form.verifying}
              onClick={() => void form.test()}
            >
              {t(form.verifying ? 'apiKeyVerifying' : isNvidia ? 'nvidiaTestChat' : 'apiKeyTest')}
            </button>
            <IconButton
              tone="primary"
              icon={<IconEditOutline16 />}
              tooltip={t('apiKeyEdit')}
              onClick={() => setEditing(true)}
            />
          </div>
        ) : (
          <div className={styles.apiKeyInput}>
            <input
              type="password"
              aria-label={t('apiKeyPlaceholder')}
              placeholder={t('apiKeyPlaceholder')}
              autoComplete="off"
              spellCheck={false}
              autoFocus={editing}
              value={form.value}
              onChange={(event) => form.setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  void form.submit()
                }
              }}
            />
            {!isMobile && form.value.trim() ? (
              <>
                <span className={styles.divider} />
                <button
                  type="button"
                  className={styles.confirm}
                  disabled={form.saving}
                  // 保持输入框焦点
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void form.submit()}
                >
                  {t(form.saving ? 'apiKeySaving' : 'apiKeySave')}
                </button>
              </>
            ) : null}
          </div>
        )}
        {apiKey && editing && (
          <div className={styles.row}>
            <button
              type="button"
              className={styles.apiKeyManage}
              disabled={form.saving}
              onClick={() => {
                form.setValue('')
                setEditing(false)
              }}
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              className={styles.apiKeyManage}
              disabled={form.saving}
              onClick={() => void form.forget()}
            >
              {t('apiKeyForget')}
            </button>
          </div>
        )}
        {form.notice && (
          <div role="status" className={form.notice.error ? styles.error : styles.description}>
            {form.notice.text}
          </div>
        )}
        {storageError && (
          <div className={styles.error} role="status">
            {t('modelSettingsUnavailable')}{' '}
            <button
              type="button"
              className={styles.apiKeyManage}
              onClick={() => void restoreModelSettings()}
            >
              {t('retry')}
            </button>
          </div>
        )}
        <a
          className={styles.apiKeyTutorial}
          href="https://gitee.com/weasd13123/deepseek-chat/blob/main/docs/api-key.zh-CN.md"
          target={Capacitor.getPlatform() === 'android' ? undefined : '_blank'}
          rel="noopener noreferrer"
        >
          {t('apiKeyTutorial')}
        </a>
      </div>
    </div>
  )
}

/** 移动端：输入 API Key 时在选项下方显示整行「确定」 */
export const ApiKeyConfirm = ({ editor: { showInput, form } }: { editor: ApiKeyEditor }) => {
  const t = useTranslate()
  return showInput && form.value.trim() ? (
    <button
      type="button"
      className={styles.mobileConfirm}
      disabled={form.saving}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void form.submit()}
    >
      {t(form.saving ? 'apiKeySaving' : 'apiKeySave')}
    </button>
  ) : null
}
