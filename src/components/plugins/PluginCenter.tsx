import { useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { getDraft, setDraftText } from '../../services/chat/drafts.js'
import { newChat } from '../../services/chat/store.js'
import {
  callPlugin,
  cancelPlugin,
  connectPlugin,
  disconnectPlugin,
  offline,
  removePlugin,
  savePlugin,
  selectPlugin,
  usePlugins,
  type PluginConfig,
} from '../../services/plugins.js'
import { attachPluginResult, goToChat } from '../../services/tasks/store.js'
import { Button } from '../base/Button.js'
import { TaskIcon } from '../tasks/TaskIcon.js'
import { PluginEditor } from './PluginEditor.js'
import { PluginImport } from './PluginImport.js'
import { PluginOutput } from './PluginOutput.js'
import { ToolArguments } from './ToolArguments.js'
import styles from './Plugins.module.css'

const errors: Record<string, TranslationKey> = {
  invalid: 'pluginInvalid',
  offline: 'pluginOfflineError',
  connection: 'pluginConnectError',
  busy: 'pluginBusy',
  cancelled: 'pluginCancelled',
  noText: 'pluginNoText',
  tooLarge: 'pluginTooLarge',
  tool: 'pluginToolError',
  environment: 'pluginMissingEnv',
}
const statuses = {
  offline: 'pluginOffline',
  online: 'pluginOnline',
  calling: 'pluginRunning',
  connecting: 'pluginConnecting',
  closing: 'pluginClosing',
} as const

export function PluginCenter() {
  const t = useTranslate()
  const configs = usePlugins((s) => s.configs)
  const live = usePlugins((s) => s.live)
  const storageError = usePlugins((s) => s.storageError)
  const selected = usePlugins((s) => s.selected)
  const [editor, setEditor] = useState<'new' | 'edit' | 'import' | null>(null)
  const current = configs.find((p) => p.id === selected) ?? configs[0]
  return (
    <>
      <div className={styles.heading}>
        <h1>{t('plugins')}</h1>
        <div className={styles.inline}>
          <Button size="m" variant="outlined" onClick={() => setEditor('import')}>
            {t('pluginImport')}
          </Button>
          <Button size="m" onClick={() => setEditor('new')}>
            <TaskIcon name="add" size={16} /> {t('pluginAdd')}
          </Button>
        </div>
      </div>
      {storageError && (
        <p role="alert" className={styles.error}>
          {t('pluginStorageError')}
        </p>
      )}
      <div className={styles.layout}>
        <section className={styles.panel}>
          <h2>{t('pluginConnections')}</h2>
          {configs.map((p) => (
            <button
              key={p.id}
              className={styles.item}
              type="button"
              aria-pressed={current?.id === p.id && (!editor || editor === 'edit')}
              onClick={() => {
                selectPlugin(p.id)
                setEditor(null)
              }}
            >
              <TaskIcon name="plugin" size={19} />
              <span>
                <strong>{p.name}</strong>
                <small>
                  {t(statuses[live[p.id]?.status ?? 'offline'])} ·{' '}
                  {p.kind === 'http' ? 'HTTP' : 'stdio'}
                </small>
              </span>
            </button>
          ))}
          {!configs.length && <p className={styles.description}>{t('pluginEmpty')}</p>}
        </section>
        {editor === 'import' ? (
          <PluginImport
            cancel={() => setEditor(null)}
            done={(id) => {
              selectPlugin(id)
              setEditor(null)
            }}
          />
        ) : editor || !current ? (
          <PluginEditor
            key={editor === 'edit' ? current?.id : 'new'}
            config={editor === 'edit' ? current : undefined}
            cancel={() => setEditor(null)}
            save={(config, token, environment) => {
              savePlugin(config, token, environment)
              setEditor(null)
              selectPlugin(config.id)
              void connectPlugin(config)
            }}
          />
        ) : (
          <Connection key={current.id} config={current} edit={() => setEditor('edit')} />
        )}
      </div>
    </>
  )
}

function Connection({ config, edit }: { config: PluginConfig; edit: () => void }) {
  const t = useTranslate()
  const live = usePlugins((s) => s.live[config.id] ?? offline)
  const [chosen, setChosen] = useState(live.result?.tool ?? '')
  const [adding, setAdding] = useState(false)
  const [sourceError, setSourceError] = useState(false)
  const tool = live.tools.find((item) => item.name === chosen) ?? live.tools[0]
  const result = live.result
  const busy = live.status === 'calling'
  return (
    <div className={styles.column}>
      <section className={styles.panel}>
        <div className={styles.row}>
          <h2>{config.name}</h2>
          <span className={styles.state} data-online={live.status === 'online' || busy}>
            {t(statuses[live.status])}
          </span>
        </div>
        <p className={styles.address}>
          {config.kind === 'http' ? config.endpoint : [config.command, ...config.args].join(' ')}
        </p>
        <div className={styles.inline}>
          {live.status === 'offline' ? (
            <>
              <Button size="m" onClick={() => void connectPlugin(config)}>
                {t(config.kind === 'stdio' ? 'pluginLaunch' : 'pluginConnect')}
              </Button>
              <Button size="m" variant="outlined" onClick={edit}>
                {t('pluginEdit')}
              </Button>
              <button className={styles.link} onClick={() => removePlugin(config.id)}>
                {t('pluginRemove')}
              </button>
            </>
          ) : live.status === 'connecting' ? (
            <Button size="m" variant="outlined" onClick={() => cancelPlugin(config.id)}>
              {t('cancel')}
            </Button>
          ) : (
            <Button
              size="m"
              variant="outlined"
              disabled={live.status === 'closing'}
              onClick={() => void disconnectPlugin(config.id)}
            >
              {t('pluginDisconnect')}
            </Button>
          )}
        </div>
        {live.issue && (
          <p className={styles.error} role="alert">
            {t(errors[live.issue.code] ?? 'pluginFailed')}
            {live.issue.detail && <small>{live.issue.detail}</small>}
          </p>
        )}
      </section>
      {(live.status === 'online' || busy) && (
        <section className={styles.panel}>
          {tool ? (
            <>
              <label className={styles.field}>
                {t('pluginTools', { count: live.tools.length })}
                <select
                  value={tool.name}
                  disabled={busy}
                  onChange={(e) => setChosen(e.target.value)}
                >
                  {live.tools.map((item) => (
                    <option value={item.name} key={item.name}>
                      {item.title ? item.title + ' · ' : ''}
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <ToolArguments
                key={tool.name}
                tool={tool}
                busy={busy}
                run={(args) => void callPlugin(config, tool, args)}
                cancel={() => cancelPlugin(config.id)}
              />
            </>
          ) : (
            <p className={styles.description}>{t('pluginNoTools')}</p>
          )}
        </section>
      )}
      {result && (
        <section className={styles.panel}>
          <h2>{t('pluginResult')}</h2>
          <p className={styles.address}>
            {result.plugin} / {result.tool}
          </p>
          <PluginOutput key={result.id} text={result.text} />
          <div className={styles.inline}>
            <Button
              size="m"
              disabled={adding}
              onClick={async () => {
                setAdding(true)
                setSourceError(false)
                try {
                  await attachPluginResult(result)
                } catch {
                  setSourceError(true)
                } finally {
                  setAdding(false)
                }
              }}
            >
              {t('pluginUseTask')}
            </Button>
            <Button
              size="m"
              variant="outlined"
              onClick={() => {
                newChat()
                const prior = getDraft(null).text
                const source = result.plugin + ' / ' + result.tool + '\n' + result.text
                setDraftText(null, [prior, source].filter(Boolean).join('\n\n'))
                goToChat()
              }}
            >
              {t('pluginUseChat')}
            </Button>
          </div>
          {sourceError && (
            <p className={styles.error} role="alert">
              {t('pluginStorageError')}
            </p>
          )}
        </section>
      )}
    </div>
  )
}
