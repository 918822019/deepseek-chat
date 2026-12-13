import { create } from 'zustand'
import type { TranslationKey, TranslationMessage } from '../../i18n/index.js'
import { numberedReferences, sourceLabel, sourceReferences } from '../pluginResults.js'
import { ApiError } from '../api/client.js'
import { resolveProvider } from '../api/providers.js'
import { selectedChatModel } from '../api/types.js'
import { selectedReasoning, useSettings } from '../settings.js'
import { usePlugins, type PluginSource, type PluginResult } from '../plugins.js'
import { researchCatalog } from '../researchTools.js'
import { researchTask } from './research.js'
import { generateTaskMarkdown, type TaskSource } from './generate.js'
import {
  groupTaskRuns,
  loadMarkdown,
  loadPluginSource,
  savePluginSources,
  loadRun,
  loadRuns,
  saveRun,
  type PriorDocument,
  type TaskRun,
  type TaskThread,
} from './history.js'
import {
  readSource,
  restoreWorkspace,
  saveDocument,
  selectWorkspace,
  TaskWorkspaceError,
  type Workspace,
} from './workspace.js'

type Draft = {
  objective: string
  workspaceId?: string
  path?: string
  files: string[]
  pluginSources?: PluginSource[]
  includePluginLinks?: boolean
  research?: boolean
  citeSources?: boolean
  basedOn?: PriorDocument
}
type Page = 'compose' | 'history' | 'detail' | 'chat' | 'plugins'
export type LiveTask = {
  phase: 'reading' | 'research' | 'batch' | 'writing' | 'saving'
  message: TranslationMessage
  text?: string
}
type State = {
  page: Page
  selectedId: string | null
  runs: TaskRun[]
  live: Record<string, LiveTask>
  draft: Draft
  workspace: Workspace | null
  picking: boolean
  folderMessage: TranslationMessage | null
  historyError: boolean
  ready: boolean
}

const draftKey = 'desktop-workspace:draft'
const emptyDraft = (): Draft => ({ objective: '', files: [] })
export const researchEnabled = (draft: Draft, hasTools: boolean) =>
  draft.research ?? (hasTools && !draft.basedOn && !draft.pluginSources?.length)
export const useTaskStore = create<State>(() => ({
  page: 'compose',
  selectedId: null,
  runs: [],
  live: {},
  draft: emptyDraft(),
  workspace: null,
  picking: false,
  folderMessage: null,
  historyError: false,
  ready: false,
}))
const { getState: get, setState: set } = useTaskStore
const controllers = new Map<string, AbortController>()
const dirty = new Map<string, { run: TaskRun; markdown?: string; snapshots: PluginResult[] }>()
let channel: BroadcastChannel | undefined
let initialized: Promise<void> | undefined
let selectionVersion = 0

export const taskLabels: Record<TaskRun['status'], TranslationKey> = {
  running: 'taskInProgress',
  completed: 'taskDone',
  failed: 'taskFailed',
  stopped: 'taskWasStopped',
  interrupted: 'taskInterrupted',
  unsaved: 'taskAwaitingSave',
}

function mergeRun(run: TaskRun) {
  set((state) => {
    const index = state.runs.findIndex((other) => other.id === run.id)
    if (index < 0) {
      return { runs: [...state.runs, run].sort((a, b) => b.createdAt - a.createdAt) }
    }
    if (state.runs[index] === run || state.runs[index].updatedAt > run.updatedAt) {
      return state
    }
    const runs = state.runs.slice()
    runs[index] = run
    return { runs }
  })
}

async function commit(run: TaskRun, markdown?: string, snapshots: PluginResult[] = []) {
  mergeRun(run)
  const pending = dirty.get(run.id)
  const change = {
    run,
    markdown: markdown ?? pending?.markdown,
    snapshots: [...(pending?.snapshots ?? []), ...snapshots],
  }
  dirty.set(run.id, change)
  try {
    const stored = await saveRun(run, change.markdown, change.snapshots)
    if (stored !== run) {
      mergeRun(stored)
    }
    if (dirty.get(run.id) === change) {
      dirty.delete(run.id)
    }
    channel?.postMessage({ changed: run.id })
  } catch {
    set({ historyError: true })
  }
}

export const taskMarkdown = async (id: string) =>
  dirty.get(id)?.markdown ?? (await loadMarkdown(id))
const withTaskLock = async (id: string, action: () => Promise<void>) =>
  navigator.locks.request('desktop-task:' + id, { ifAvailable: true }, async (lock) => {
    if (lock) {
      await action()
    }
  })
const threadLock = (id: string) => 'desktop-task-thread:' + id

function withLocalRuns(stored: TaskRun[]) {
  const byId = new Map(stored.map((run) => [run.id, run]))
  for (const run of get().runs) {
    if ((byId.get(run.id)?.updatedAt ?? 0) <= run.updatedAt) {
      byId.set(run.id, run)
    }
  }
  return [...byId.values()]
}

export function initTasks() {
  initialized ??= (async () => {
    if (!channel && typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel('desktop-workspace-tasks')
      } catch {
        // Some WebViews disable cross-window messaging.
      }
    }
    if (channel) {
      channel.onmessage = async ({ data }: MessageEvent<{ changed?: string; stop?: string }>) => {
        if (!data || typeof data !== 'object') {
          return
        }
        if (data.stop) {
          controllers.get(data.stop)?.abort()
        }
        if (data.changed && !dirty.has(data.changed)) {
          try {
            const run = await loadRun(data.changed)
            if (run && !dirty.has(run.id) && !controllers.has(run.id)) {
              mergeRun(run)
            }
          } catch {
            set({ historyError: true })
          }
        }
      }
    }
    try {
      const stored = await loadRuns()
      set({ runs: withLocalRuns(stored).sort((a, b) => b.createdAt - a.createdAt) })
      for (const run of stored) {
        if (run.status === 'running' && navigator.locks && !dirty.has(run.id) && !controllers.has(run.id)) {
          await withTaskLock(run.id, async () => {
            const latest = await loadRun(run.id)
            if (latest?.status === 'running') {
              const message = { key: 'taskInterruptedMessage' } as const
              await commit(
                event(latest, message, {
                  status: 'interrupted',
                  error: message,
                })
              )
            }
          })
        }
      }
    } catch {
      set({ historyError: true })
    }
    if (!get().ready) {
      let draft: Draft = emptyDraft()
      try {
        const saved = JSON.parse(localStorage.getItem(draftKey) ?? 'null') as
          | (Partial<Draft> & { version?: number })
          | null
        if (saved && typeof saved.objective === 'string' && Array.isArray(saved.files)) {
          draft = {
            objective: saved.objective,
            files: saved.files.filter((f) => typeof f === 'string'),
            workspaceId: typeof saved.workspaceId === 'string' ? saved.workspaceId : undefined,
            path: typeof saved.path === 'string' ? saved.path : undefined,
            basedOn:
              typeof saved.basedOn?.id === 'string' && typeof saved.basedOn.title === 'string'
                ? saved.basedOn
                : undefined,
            includePluginLinks: saved.includePluginLinks !== false,
            research:
              typeof saved.research === 'boolean'
                ? saved.research
                : saved.version !== 2 && (saved.objective || saved.workspaceId)
                  ? false
                  : undefined,
            citeSources: saved.citeSources === true,
            pluginSources: Array.isArray(saved.pluginSources)
              ? saved.pluginSources.filter(
                  (s) =>
                    s &&
                    typeof s.id === 'string' &&
                    typeof s.plugin === 'string' &&
                    typeof s.tool === 'string' &&
                    (s.title === undefined || typeof s.title === 'string') &&
                    (s.url === undefined || typeof s.url === 'string')
                )
              : undefined,
          }
        }
      } catch {
        /* An unavailable draft must not prevent opening task history. */
      }
      set({ draft, ready: true })
      if (draft.workspaceId) {
        await pickFolder(draft.workspaceId, draft.files)
      }
    }
  })()
  return initialized
}

export async function retryHistory() {
  set({ historyError: false })
  for (const change of [...dirty.values()]) {
    if (dirty.get(change.run.id) === change) {
      await commit(change.run, change.markdown)
    }
  }
  initialized = undefined
  await initTasks()
}

export function setDraft(values: Partial<Draft>) {
  const draft = { ...get().draft, ...values }
  set({ draft })
  try {
    localStorage.setItem(draftKey, JSON.stringify({ ...draft, version: 2 }))
  } catch {
    /* The draft remains editable in memory. */
  }
}

export const goToChat = () => set({ page: 'chat' })
export const goToPlugins = () => set({ page: 'plugins' })
export async function attachPluginResults(results: PluginResult[]) {
  await savePluginSources(results)
  const list = get().draft.pluginSources ?? []
  const unique = new Map(list.map((source) => [source.id, source]))
  for (const { id, plugin, tool, at, title, url } of results) {
    unique.set(id, { id, plugin, tool, at, title, url })
  }
  setDraft({ pluginSources: [...unique.values()] })
}
export const goToTasks = () => set({ page: 'compose' })
export const goToHistory = () => set({ page: 'history' })
export const viewTask = (id: string) => set({ page: 'detail', selectedId: id })

export async function pickFolder(savedId?: string, previousFiles?: string[]) {
  const version = ++selectionVersion
  set({ picking: true, folderMessage: null })
  try {
    const workspace = savedId
      ? await restoreWorkspace(savedId)
      : await selectWorkspace(useSettings.getState().locale)
    if (!workspace || version !== selectionVersion) {
      return
    }
    const names = workspace.files.map((file) => file.name)
    const allowed = new Set(names)
    const previous =
      previousFiles ?? (get().draft.workspaceId === workspace.id ? get().draft.files : undefined)
    const files = previous
      ? previous.filter((name) => allowed.has(name))
      : !get().draft.pluginSources?.length && names.length <= 12
        ? names
        : researchEnabled(get().draft, researchCatalog(usePlugins.getState().configs).length > 0)
          ? names.filter((name) => /\.(docx|xlsx)$/i.test(name))
          : []
    set({
      workspace,
      folderMessage:
        previous && files.length !== previous.length
          ? { key: 'taskFilesMissing', params: { count: previous.length - files.length } }
          : null,
    })
    setDraft({ workspaceId: workspace.id, path: workspace.path, files })
  } catch {
    if (version === selectionVersion) {
      set({ folderMessage: { key: 'taskFolderFailed' } })
    }
  } finally {
    if (version === selectionVersion) {
      set({ picking: false })
    }
  }
}

export async function reuseTask(run: TaskRun) {
  set({ page: 'compose', workspace: null })
  setDraft({
    objective: run.objective,
    workspaceId: run.workspaceId,
    path: run.workspacePath,
    files: run.files,
    pluginSources: run.pluginSources,
    includePluginLinks: run.includePluginLinks !== false,
    research: false,
    citeSources: run.citeSources,
    basedOn: run.basedOn,
  })
  await pickFolder(run.workspaceId, run.files)
}

export const canRetryTask = (run: TaskRun) =>
  run.status === 'failed' || run.status === 'interrupted' || run.status === 'stopped'

type FollowUp = { objective: string; research: boolean }
type FollowUpResult = 'started' | 'busy' | 'unavailable'

export function followUpTask(threadId: string, followUp?: FollowUp): Promise<FollowUpResult> {
  return new Promise((resolve) => {
    if (!navigator.locks) {
      resolve('unavailable')
      return
    }
    void navigator.locks
      .request(threadLock(threadId), { ifAvailable: true }, async (lock) => {
        if (!lock) {
          resolve('busy')
          return
        }
        const thread = groupTaskRuns(withLocalRuns(await loadRuns())).find(
          (item) => item.id === threadId
        )
        const settings = useSettings.getState()
        if (
          !thread ||
          !settings.apiKey ||
          settings.modelKeyLoading ||
          (!followUp && !canRetryTask(thread.latest))
        ) {
          resolve('unavailable')
          return
        }
        if (
          thread.turns.some(
            (run) => run.status === 'running' || get().live[run.id]?.phase === 'saving'
          )
        ) {
          resolve('busy')
          return
        }
        const objective = (followUp?.objective ?? thread.latest.objective).trim()
        if (!objective || objective.length > 4000) {
          resolve('unavailable')
          return
        }
        const previous = thread.turns.findLast((run) => run.hasMarkdown)
        const seed = followUp ? (previous ?? thread.first) : thread.latest
        const pluginSources = new Map(
          [...(thread.first.pluginSources ?? []), ...(seed.pluginSources ?? [])].map((source) => [
            source.id,
            source,
          ])
        )
        const { done } = launchTask(
          {
            objective,
            workspaceId: seed.workspaceId,
            path: seed.workspacePath,
            files: [...new Set([...thread.first.files, ...seed.files])],
            pluginSources: [...pluginSources.values()],
            includePluginLinks: seed.includePluginLinks,
            research: followUp?.research ?? Boolean(seed.research && !seed.researchDone),
            citeSources: seed.citeSources ?? thread.first.citeSources,
            basedOn:
              followUp && previous ? { id: previous.id, title: previous.title } : seed.basedOn,
          },
          { ...settings, apiKey: settings.apiKey },
          { thread }
        )
        resolve('started')
        await done
      })
      .catch(() => resolve('unavailable'))
  })
}

function setLive(id: string, live?: LiveTask) {
  set((state) => {
    if (live) {
      return { live: { ...state.live, [id]: live } }
    }
    const { [id]: previous, ...remaining } = state.live
    return previous ? { live: remaining } : state
  })
}

function event(run: TaskRun, message: TranslationMessage, values: Partial<TaskRun> = {}): TaskRun {
  const now = Math.max(Date.now(), run.updatedAt + 1)
  return { ...run, ...values, updatedAt: now, events: [...run.events, { at: now, message }] }
}

function errorMessage(cause: unknown, fallback: TranslationMessage): TranslationMessage {
  if (cause instanceof ApiError) {
    if (cause.localMessage) {
      return cause.localMessage
    }
    if (cause.status) {
      return { key: 'taskModelStatus', params: { status: cause.status } }
    }
  }
  if (cause instanceof TaskWorkspaceError) {
    const keys: Partial<Record<typeof cause.code, TranslationKey>> = {
      missing: 'taskReadMissing',
      tooLarge: 'taskReadTooLarge',
      encoding: 'taskReadEncoding',
      format: 'taskReadFormat',
      empty: 'taskReadEmpty',
      outputChanged: 'taskOutputChanged',
    }
    const key = keys[cause.code]
    if (key) {
      return { key, params: fallback.params }
    }
  }
  return fallback
}

async function writeDocument(run: TaskRun, markdown: string) {
  setLive(run.id, { phase: 'saving', message: { key: 'taskSaving' } })
  try {
    const document = await saveDocument(run, markdown)
    await commit(
      event(run, { key: 'taskCompleted' }, { document, error: undefined, status: 'completed' })
    )
  } catch (cause) {
    const error = errorMessage(cause, { key: 'taskSaveFailed' })
    await commit(event(run, error, { status: 'unsaved', error }))
  } finally {
    setLive(run.id)
  }
}

export async function retrySave(id: string) {
  await withTaskLock(id, async () => {
    const run = dirty.get(id)?.run ?? (await loadRun(id))
    if (run?.status !== 'unsaved') {
      if (run) {
        mergeRun(run)
      }
      return
    }
    const markdown = await taskMarkdown(id)
    if (!markdown) {
      throw new Error('Missing saved Markdown')
    }
    await writeDocument(run, markdown)
  }).catch(() => set({ historyError: true }))
}

export function stopTask(id: string) {
  controllers.get(id)?.abort()
  channel?.postMessage({ stop: id })
}

export function startTask() {
  const { draft, workspace, picking } = get()
  const settings = useSettings.getState()
  const catalog = researchCatalog(usePlugins.getState().configs)
  const research = researchEnabled(draft, catalog.length > 0)
  const attached = draft.pluginSources?.filter((source) => !research || !source.automatic)
  if (!navigator.locks) {
    set({ historyError: true })
    return
  }
  if (
    !settings.apiKey ||
    settings.modelKeyLoading ||
    picking ||
    !workspace ||
    draft.workspaceId !== workspace.id ||
    (!draft.basedOn && !draft.files.length && !attached?.length && !(research && catalog.length)) ||
    !draft.objective.trim()
  ) {
    return
  }
  const selected = new Set(draft.files)
  const files = workspace.files.filter((file) => selected.has(file.name)).map((file) => file.name)
  if (files.length !== selected.size) {
    return
  }
  const { id } = launchTask(
    {
      ...draft,
      objective: draft.objective.trim(),
      files,
      workspaceId: workspace.id,
      path: workspace.path,
    },
    { ...settings, apiKey: settings.apiKey },
    { workspace }
  )
  viewTask(id)
  setDraft({
    objective: '',
    basedOn: undefined,
    pluginSources: undefined,
    includePluginLinks: undefined,
    research: undefined,
    citeSources: undefined,
  })
}

function launchTask(
  draft: Draft & { workspaceId: string; path: string },
  {
    apiKey,
    provider,
    providerModel,
    providerBaseUrl,
    reasoningByModel,
    locale,
  }: ReturnType<typeof useSettings.getState> & { apiKey: string },
  { thread, workspace }: { workspace?: Workspace; thread?: TaskThread }
) {
  const { objective, files } = draft
  const catalog = researchCatalog(usePlugins.getState().configs)
  const research = researchEnabled(draft, catalog.length > 0)
  const citeSources =
    research || draft.citeSources === true || Boolean(thread && draft.pluginSources?.length)
  const attached = draft.pluginSources?.filter((source) => thread || !research || !source.automatic)
  const endpoint = resolveProvider(provider, { model: providerModel, baseUrl: providerBaseUrl })
  const chatModel = selectedChatModel(providerModel)
  const reasoning = selectedReasoning(
    { provider, providerBaseUrl, reasoningByModel },
    endpoint?.model ?? chatModel
  )
  const id = crypto.randomUUID()
  const now = Math.max(Date.now(), (thread?.latest.createdAt ?? 0) + 1)
  const taskContext = thread && [
    thread.first.objective.slice(0, 4000),
    ...thread.turns
      .slice(1)
      .filter((turn) => turn.hasMarkdown)
      .slice(-3)
      .map((turn) => turn.objective.slice(0, 1500)),
  ]
  let run: TaskRun = {
    id,
    threadId: thread?.id ?? id,
    objective,
    title: objective.split(/\r?\n/)[0].slice(0, 80),
    workspaceId: draft.workspaceId,
    workspacePath: draft.path,
    files,
    pluginSources: attached?.length ? attached : undefined,
    includePluginLinks: draft.includePluginLinks,
    research,
    citeSources,
    basedOn: draft.basedOn,
    model: endpoint?.model ?? chatModel,
    createdAt: now,
    updatedAt: now,
    status: 'running',
    events: [{ at: now, message: { key: thread ? 'taskFollowUpStarted' : 'taskStarted' } }],
  }
  const controller = new AbortController()
  const { signal } = controller
  controllers.set(id, controller)
  mergeRun(run)
  const execute = () =>
    withTaskLock(id, async () => {
      let failure: TranslationMessage = { key: 'taskGenerateFailed' }
      try {
        await commit(run)
        signal.throwIfAborted()
        const sources: TaskSource[] = []
        const retainedResearch: TaskSource[] = []
        let bytes = 0
        failure = { key: 'taskFolderFailed' }
        const activeWorkspace = workspace ?? (await restoreWorkspace(run.workspaceId, signal))
        if (run.basedOn) {
          failure = { key: 'taskBaseMissing' }
          setLive(id, { phase: 'reading', message: { key: 'taskOpeningPriorDraft' } })
          const content = await taskMarkdown(run.basedOn.id)
          if (!content) {
            throw new Error('The prior version is unavailable')
          }
          sources.push({ name: run.basedOn.title, content, priorDraft: Boolean(thread) })
          bytes = new TextEncoder().encode(content).byteLength
          if (bytes > activeWorkspace.inputLimit) {
            throw new ApiError('protocol', {
              key: 'taskInputLimit',
              params: { limit: activeWorkspace.inputLimit / 1024 },
            })
          }
          run = event(run, { key: 'taskBaseRead', params: { name: run.basedOn.title } })
          await commit(run)
        }
        let read = 0
        for (const source of run.pluginSources ?? []) {
          signal.throwIfAborted()
          const name = sourceLabel(source)
          failure = { key: 'pluginSourceMissing', params: { name } }
          const pendingSource = thread?.turns
            .flatMap((turn) => dirty.get(turn.id)?.snapshots ?? [])
            .find((snapshot) => snapshot.id === source.id)
          const content = pendingSource?.text ?? (await loadPluginSource(source.id))
          if (!content) {
            if (!thread || !run.basedOn) {
              throw new Error('Plugin result unavailable')
            }
            run = event(run, failure)
            await commit(run)
            continue
          }
          bytes += new TextEncoder().encode(content).byteLength
          if (bytes > activeWorkspace.inputLimit) {
            throw new ApiError('protocol', {
              key: 'taskInputLimit',
              params: { limit: activeWorkspace.inputLimit / 1024 },
            })
          }
          const target = source.automatic ? retainedResearch : sources
          target.push({
            name,
            content,
            ...(citeSources
              ? { origin: source.plugin + ' / ' + source.tool, url: source.url }
              : {}),
          })
          run = event(run, { key: 'pluginSourceRead', params: { name } })
          await commit(run)
        }
        for (const name of files) {
          failure = { key: 'taskReadFailed', params: { name } }
          const message: TranslationMessage = {
            key: 'taskReading',
            params: { name, index: ++read, total: files.length },
          }
          setLive(id, { phase: 'reading', message })
          const source = await readSource(activeWorkspace.id, name, signal).catch(
            (cause: unknown) => {
              if (
                !thread ||
                !run.basedOn ||
                signal.aborted ||
                !(cause instanceof TaskWorkspaceError)
              ) {
                throw cause
              }
              return null
            }
          )
          signal.throwIfAborted()
          if (!source) {
            run = event(run, { key: 'taskFollowUpSkippedFile', params: { name } })
            await commit(run)
            continue
          }
          bytes += source.bytes
          if (bytes > activeWorkspace.inputLimit) {
            throw new ApiError('protocol', {
              key: 'taskInputLimit',
              params: { limit: activeWorkspace.inputLimit / 1024 },
            })
          }
          sources.push({ name, content: source.content })
          run = event(run, { key: 'taskFileRead', params: { name } })
          await commit(run)
        }
        sources.push(...retainedResearch)
        failure = { key: 'taskGenerateFailed' }
        if (research) {
          const beforeResearch = sources.length
          const warnings = await researchTask({
            apiKey,
            provider: endpoint,
            chatModel,
            ...reasoning,
            signal,
            objective: taskContext ? [...taskContext, objective].join('\n\n') : objective,
            catalog,
            room: activeWorkspace.inputLimit - bytes,
            async progress(message) {
              signal.throwIfAborted()
              setLive(id, { phase: 'research', message })
              run = event(run, message)
              await commit(run)
            },
            async collect(results, message) {
              signal.throwIfAborted()
              const metadata = results.map(({ id, plugin, tool, at, title, url }) => ({
                id,
                plugin,
                tool,
                at,
                title,
                url,
                automatic: true,
              }))
              for (const result of results) {
                sources.push({
                  name: sourceLabel(result),
                  content: result.text,
                  origin: result.plugin + ' / ' + result.tool,
                  url: result.url,
                })
              }
              run = event(run, message, {
                pluginSources: [...(run.pluginSources ?? []), ...metadata],
              })
              setLive(id, { phase: 'research', message })
              await commit(run, undefined, results)
            },
          })
          signal.throwIfAborted()
          run = { ...run, researchDone: sources.length > beforeResearch, researchWarnings: warnings }
          await commit(run)
        }
        if (!sources.length) {
          throw new ApiError('protocol', { key: 'researchNoEvidence' })
        }
        const evidence = sources.filter((source) => !source.priorDraft)
        if (citeSources) {
          evidence.forEach((source, i) => {
            source.id = 'S' + (i + 1)
          })
        }
        let lastRender = 0
        let previewTimer: number | undefined
        const generating = { key: 'taskGenerating' } as const
        setLive(id, { phase: 'writing', message: generating })
        const renderPreview = (text: string) => {
          lastRender = text ? Date.now() : 0
          setLive(id, { phase: 'writing', message: generating, text })
        }
        const markdown = await generateTaskMarkdown({
          apiKey,
          provider: endpoint,
          chatModel,
          ...reasoning,
          locale,
          objective,
          taskContext,
          externalLookupFailed: Boolean(run.researchWarnings && !sources.some((s) => s.origin)),
          sources,
          signal,
          priorTitle: run.basedOn?.title,
          references: citeSources
            ? evidence.length
              ? numberedReferences(evidence, locale === 'zh-CN' ? '资料来源' : 'Sources')
              : ''
            : run.includePluginLinks === false
              ? ''
              : sourceReferences(
                  run.pluginSources ?? [],
                  locale === 'zh-CN' ? '插件资料来源' : 'Plugin sources'
                ),
          async onCitationRetry() {
            const message = { key: 'researchCheckingCitations' } as const
            run = event(run, message)
            setLive(id, { phase: 'writing', message })
            await commit(run)
          },
          async onBatch(index, total, round) {
            const message: TranslationMessage = {
              key: 'taskBatch',
              params: { index, total, round },
            }
            run = event(run, message)
            setLive(id, { phase: 'batch', message })
            await commit(run)
          },
          onText(text) {
            window.clearTimeout(previewTimer)
            const delay = lastRender + 100 - Date.now()
            if (!text || delay <= 0) {
              renderPreview(text)
            } else {
              previewTimer = window.setTimeout(() => renderPreview(text), delay)
            }
          },
        }).finally(() => window.clearTimeout(previewTimer))
        signal.throwIfAborted()
        const title =
          markdown
            .match(/^#\s+(.+)$/m)?.[1]
            ?.trim()
            .slice(0, 80) || run.title
        run = event(run, { key: 'taskDraftReady' }, { status: 'unsaved', title, hasMarkdown: true })
        await commit(run, markdown)
        if (!signal.aborted) {
          await writeDocument(run, markdown)
        }
      } catch (cause) {
        const error: TranslationMessage = signal.aborted
          ? { key: 'taskStopped' }
          : errorMessage(cause, failure)
        await commit(event(run, error, { status: signal.aborted ? 'stopped' : 'failed', error }))
      }
    })
  const done = (thread ? execute() : navigator.locks.request(threadLock(id), execute))
    .catch(async () => {
      const error = { key: 'taskGenerateFailed' } as const
      await commit(event(run, error, { status: 'failed', error }))
    })
    .finally(() => {
      controllers.delete(id)
      setLive(id)
    })
  return { id, done }
}
