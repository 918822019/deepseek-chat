import { useState, type FormEvent } from 'react'
import { loginAppAccess } from '../../services/zlibrary.js'
import { Button } from '../base/Button.js'
import { DesktopProxyDisclosure } from '../settings/DesktopProxyField.js'
import styles from './AppLoginGate.module.css'

export function AppLoginGate({ onSuccess }: { onSuccess: () => void }) {
  const [accessKey, setAccessKey] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!accessKey.trim()) {
      return
    }
    setError('')
    setLoading(true)
    try {
      await loginAppAccess(accessKey.trim())
      onSuccess()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className={styles.backdrop}>
      <form className={styles.card} onSubmit={(e) => void handleSubmit(e)}>
        <h1 className={styles.title}>访问验证</h1>
        <p className={styles.subtitle}>请输入访问密码以进入应用并使用 Cloudflare 中转服务。</p>
        <input
          className={styles.input}
          type="password"
          autoFocus
          value={accessKey}
          onChange={(e) => setAccessKey(e.target.value)}
          placeholder="请输入访问密码"
        />
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
        <Button size="m" type="submit" disabled={loading || !accessKey.trim()}>
          {loading ? '验证中...' : '登录'}
        </Button>
        <DesktopProxyDisclosure />
      </form>
    </div>
  )
}
