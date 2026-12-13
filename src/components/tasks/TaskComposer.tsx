import { useMemo, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { PROVIDER_PRESETS } from '../../services/api/providers.js'
import {
  pickFolder,
  researchEnabled,
  setDraft,
  startTask,
  useTaskStore,
} from '../../services/tasks/store.js'
import { usePlugins } from '../../services/plugins.js'
import { researchCatalog } from '../../services/researchTools.js'
import { ensureApiKey, openSettings } from '../settings/settingsDialogState.js'
import { PluginCenter } from '../plugins/PluginCenter.js'
import { PluginSourceList } from './PluginSourceList.js'
import { TaskFiles, folderName } from './TaskFiles.js'
import { TaskSourceDialog } from './TaskSourceDialog.js'
import { TaskIcon } from './TaskIcon.js'
import { ModelPicker } from '../settings/ModelPicker.js'
import styles from './TaskEntry.module.css'
import shared from './Workbench.module.css'

const templates: [TranslationKey, TranslationKey, 'file' | 'calendar' | 'compare'][] = [
  ['taskMeeting', 'taskMeetingGoal', 'file'],
  ['taskWeekly', 'taskWeeklyGoal', 'calendar'],
  ['taskCompare', 'taskCompareGoal', 'compare'],
]

export function TaskComposer() {
  const t = useTranslate()
  const draft = useTaskStore((s) => s.draft)
  const workspace = useTaskStore((s) => s.workspace)
  const picking = useTaskStore((s) => s.picking)
  const ready = useTaskStore((s) => s.ready)
  const message = useTaskStore((s) => s.folderMessage)
  const provider = useSettings((s) => s.provider)
  const loadingKey = useSettings((s) => s.modelKeyLoading)
  const configs = usePlugins((s) => s.configs)
  const catalog = useMemo(() => researchCatalog(configs), [configs])
  const research = researchEnabled(draft, catalog.length > 0)
  const [panel, setPanel] = useState<'files' | 'plugins' | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const canStart =
    ready &&
    !loadingKey &&
    !picking &&
    workspace &&
    draft.objective.trim() &&
    (draft.basedOn ||
      draft.files.length ||
      draft.pluginSources?.some((s) => !research || !s.automatic) ||
      (research && catalog.length))
  const researchHint = catalog.length
    ? t('researchCandidates', {
        names: [...new Set(catalog.map((c) => c.config.name))].join(' · '),
      })
    : t('researchNoTools')
  const submit = () => {
    if (!canStart) {
      return
    }
    const { provider, providerBaseUrl, providerModel } = useSettings.getState()
    if (provider === 'custom' && (!providerBaseUrl.trim() || !providerModel.trim())) {
      openSettings('connection')
      return
    }
    if (ensureApiKey()) {
      startTask()
    }
  }
  return (
    <div className={styles.entry}>
      <div className={styles.entryHead}>
        <h1>{t(draft.basedOn ? 'taskRevise' : 'taskWelcome')}</h1>
        <span className={styles.charCounter}>
          {t('taskCharLimit', { count: draft.objective.length })}
        </span>
      </div>
      <form
        className={styles.shell}
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <div className={styles.surface}>
          {draft.basedOn && (
            <div className={shared.basedOn}>
              <TaskIcon name="file" size={16} />
              <span>{t('taskBasedOn', { name: draft.basedOn.title })}</span>
              <button
                type="button"
                className={shared.textButton}
                onClick={() => setDraft({ basedOn: undefined })}
              >
                {t('taskRemoveReference')}
              </button>
            </div>
          )}
          <label htmlFor="task-objective" className={styles.srOnly}>
            {t(draft.basedOn ? 'taskRevisionGoal' : 'taskObjective')}
          </label>
          <textarea
            ref={input}
            id="task-objective"
            rows={3}
            disabled={!ready}
            maxLength={4000}
            value={draft.objective}
            placeholder={t(draft.basedOn ? 'taskRevisionExample' : 'taskComposePrompt')}
            onChange={(event) => setDraft({ objective: event.target.value })}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                submit()
              }
            }}
          />
          {draft.files.length > 0 && (
            <div className={styles.chips}>
              {draft.files.slice(0, 3).map((name) => (
                <button
                  key={name}
                  type="button"
                  data-kind={
                    /\.xlsx?$/i.test(name) ? 'sheet' : /\.docx?$/i.test(name) ? 'word' : undefined
                  }
                  onClick={() => setPanel('files')}
                  title={name}
                >
                  <TaskIcon name="file" size={14} />
                  <span>{name}</span>
                </button>
              ))}
              {draft.files.length > 3 && (
                <button
                  type="button"
                  onClick={() => setPanel('files')}
                  aria-label={t('taskManageFiles')}
                >
                  +{draft.files.length - 3}
                </button>
              )}
            </div>
          )}
          {!!draft.pluginSources?.length && (
            <div className={styles.attached}>
              <PluginSourceList
                sources={draft.pluginSources}
                onRemove={(id) =>
                  setDraft({ pluginSources: draft.pluginSources?.filter((p) => p.id !== id) })
                }
              />
              {!research && !draft.citeSources && draft.pluginSources.some((s) => s.url) && (
                <label className={shared.includeLinks}>
                  <input
                    type="checkbox"
                    checked={draft.includePluginLinks !== false}
                    onChange={(e) => setDraft({ includePluginLinks: e.target.checked })}
                  />
                  {t('pluginIncludeLinks')}
                </label>
              )}
            </div>
          )}
          <div className={styles.tools}>
            <button
              type="button"
              className={styles.addPlugin}
              disabled={!ready}
              onClick={() => setPanel('plugins')}
              aria-label={t('pluginAddSource')}
              title={t('pluginAddSource')}
            >
              <TaskIcon name="add" size={18} />
              <span>{t('pluginAddSource')}</span>
            </button>
            <ModelPicker className={styles.modelChoice} />
            <button
              type="submit"
              className={styles.send}
              aria-label={t('taskStartAction')}
              title={t('taskStartAction')}
              disabled={!canStart}
            >
              <TaskIcon name="send" size={19} />
              <span className={styles.srOnly}>{t('taskStartAction')}</span>
            </button>
          </div>
        </div>
        <div className={styles.workspaceBar}>
          <button
            className={styles.spaceChoice}
            type="button"
            disabled={picking || !ready}
            aria-label={t(workspace ? 'taskChangeFolder' : 'taskChooseFolder')}
            title={workspace?.path ?? t('taskChooseFolder')}
            onClick={() => void pickFolder()}
          >
            <TaskIcon name="folder" size={15} />
            <span>
              {picking
                ? t('taskPickingFolder')
                : workspace
                  ? folderName(workspace.path)
                  : t('taskChooseFolder')}
            </span>
            <TaskIcon name="down" size={11} />
          </button>
          <button
            className={styles.fileChoice}
            type="button"
            aria-label={t('taskManageFiles')}
            onClick={() => setPanel('files')}
          >
            <TaskIcon name="files" size={15} />
            <span>{t('taskFileCount', { count: draft.files.length })}</span>
          </button>
          <label className={styles.researchToggle} title={researchHint}>
            <input
              type="checkbox"
              role="switch"
              checked={research}
              disabled={!ready || (!research && !catalog.length)}
              aria-describedby="task-research-hint"
              onChange={(e) => setDraft({ research: e.target.checked })}
            />
            {t('researchEnable')}
          </label>
          <span id="task-research-hint" className={styles.srOnly}>
            {researchHint}
          </span>
        </div>
      </form>
      {message && (
        <p className={shared.notice} role="status">
          {t(message.key, message.params)}
        </p>
      )}
      {!workspace && draft.objective.trim() && (
        <p className={styles.usage}>{t('pluginOutputFolder')}</p>
      )}
      {workspace && (
        <details className={styles.usage}>
          <summary>{t('taskProcessingInfo')}</summary>
          <p>
            {t(draft.basedOn ? 'taskRevisionNotice' : 'taskDataNotice', {
              provider: PROVIDER_PRESETS[provider].label,
            })}
          </p>
          {research && <p>{researchHint}</p>}
        </details>
      )}
      {!draft.basedOn && (
        <section className={styles.templates} aria-labelledby="task-shortcuts">
          <h2 id="task-shortcuts">{t('taskTemplates')}</h2>
          {templates.map(([label, prompt, icon]) => (
            <button
              key={label}
              type="button"
              disabled={!ready || draft.objective.trimEnd().length + t(prompt).length + 1 > 4000}
              onClick={() => {
                const text = t(prompt)
                setDraft({
                  objective: draft.objective.trim()
                    ? draft.objective.trimEnd() + '\n' + text
                    : text,
                })
                input.current?.focus()
              }}
            >
              <span className={styles.templateTitleRow}>
                <TaskIcon name={icon} size={16} />
                <span>{t(label)}</span>
              </span>
              <span className={styles.templateDesc}>{t(prompt)}</span>
            </button>
          ))}
        </section>
      )}
      {panel === 'files' && (
        <TaskSourceDialog title={t('taskManageFiles')} onClose={() => setPanel(null)}>
          <TaskFiles />
        </TaskSourceDialog>
      )}
      {panel === 'plugins' && (
        <TaskSourceDialog title={t('pluginAddSource')} onClose={() => setPanel(null)}>
          <PluginCenter onAttached={() => setPanel(null)} />
        </TaskSourceDialog>
      )}
    </div>
  )
}
