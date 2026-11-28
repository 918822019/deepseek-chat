import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { pluginArguments, pluginEndpoint, pluginEnvironment } from '../../services/pluginConfig.js'
import { getPluginEnvironment, getPluginToken, type PluginConfig } from '../../services/plugins.js'
import { Button } from '../base/Button.js'
import styles from './Plugins.module.css'

export function PluginEditor({
  config,
  save,
  cancel,
}: {
  config?: PluginConfig
  save: (value: PluginConfig, token: string, environment?: Record<string, string>) => void
  cancel: () => void
}) {
  const t = useTranslate()
  const [kind, setKind] = useState<PluginConfig['kind']>(config?.kind ?? 'http')
  const [name, setName] = useState(config?.name ?? '')
  const [endpoint, setEndpoint] = useState(config?.kind === 'http' ? config.endpoint : '')
  const [command, setCommand] = useState(config?.kind === 'stdio' ? config.command : '')
  const [args, setArgs] = useState(
    config?.kind === 'stdio' ? JSON.stringify(config.args, null, 2) : '[]'
  )
  const [token, setToken] = useState(config ? getPluginToken(config.id) : '')
  const [env, setEnv] = useState(() =>
    config?.kind === 'stdio'
      ? JSON.stringify(
          getPluginEnvironment(config.id) ??
            Object.fromEntries((config.envKeys ?? []).map((key) => [key, null])),
          null,
          2
        )
      : '{}'
  )
  const [error, setError] = useState<'pluginBadUrl' | 'pluginBadArgs' | 'pluginBadEnv' | null>(null)
  return (
    <form
      className={styles.panel}
      onSubmit={(e) => {
        e.preventDefault()
        if (!name.trim()) {
          return
        }
        const base = { id: config?.id ?? crypto.randomUUID(), name: name.trim() }
        try {
          if (kind === 'http') {
            save({ ...base, kind, endpoint: pluginEndpoint(endpoint) }, token.trim())
          } else {
            if (!command.trim()) {
              throw new Error()
            }
            const parsed = pluginArguments(JSON.parse(args))
            let values: Record<string, string>
            try {
              values = pluginEnvironment(JSON.parse(env))
            } catch {
              setError('pluginBadEnv')
              return
            }
            save(
              {
                ...base,
                kind,
                command: command.trim(),
                args: parsed,
                envKeys: Object.keys(values),
              },
              '',
              values
            )
          }
        } catch {
          setError(kind === 'http' ? 'pluginBadUrl' : 'pluginBadArgs')
        }
      }}
    >
      <h2>{t(config ? 'pluginEdit' : 'pluginAdd')}</h2>
      <label className={styles.field}>
        {t('pluginName')}
        <input
          autoFocus
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className={styles.field}>
        {t('pluginTransport')}
        <select
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as PluginConfig['kind'])
            setError(null)
          }}
        >
          <option value="http">{t('pluginHttp')}</option>
          <option value="stdio">{t('pluginStdio')}</option>
        </select>
      </label>
      {kind === 'http' ? (
        <>
          <label className={styles.field}>
            {t('pluginEndpoint')}
            <input
              type="url"
              required
              value={endpoint}
              placeholder="https://example.com/mcp"
              onChange={(e) => {
                if (token) {
                  setToken('')
                }
                setEndpoint(e.target.value)
                setError(null)
              }}
            />
          </label>
          <label className={styles.field}>
            {t('pluginToken')}
            <input
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
        </>
      ) : (
        <>
          <label className={styles.field}>
            {t('pluginCommand')}
            <input
              required
              value={command}
              placeholder="node"
              onChange={(e) => setCommand(e.target.value)}
            />
            <small>{t('pluginCommandHint')}</small>
          </label>
          <label className={styles.field}>
            {t('pluginLaunchArgs')}
            <textarea
              spellCheck={false}
              value={args}
              onChange={(e) => {
                setArgs(e.target.value)
                setError(null)
              }}
            />
          </label>
          <details open={config?.kind === 'stdio' && !!config.envKeys?.length ? true : undefined}>
            <summary>{t('pluginEnv')}</summary>
            <label className={styles.field}>
              {t('pluginEnvHint')}
              <textarea
                aria-label={t('pluginEnv')}
                spellCheck={false}
                autoComplete="off"
                value={env}
                onChange={(e) => {
                  setEnv(e.target.value)
                  setError(null)
                }}
              />
            </label>
          </details>
        </>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {t(error)}
        </p>
      )}
      <div className={styles.inline}>
        <Button type="submit" size="m">
          {t(kind === 'stdio' ? 'pluginSaveLaunch' : 'pluginSaveConnect')}
        </Button>
        <Button size="m" variant="outlined" onClick={cancel}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  )
}
