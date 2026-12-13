import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { TranslationMessage } from '../../i18n/index.js'
import type { TaskDocument } from './workspace.js'
import type { PluginResult, PluginSource } from '../plugins.js'

export type TaskStatus = 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted' | 'unsaved'
export type TaskEvent = { at: number; message: TranslationMessage }
export type PriorDocument = { id: string; title: string }
export type TaskRun = {
  id: string
  threadId?: string
  title: string
  objective: string
  workspaceId: string
  workspacePath: string
  files: string[]
  pluginSources?: PluginSource[]
  includePluginLinks?: boolean
  research?: boolean
  citeSources?: boolean
  researchDone?: boolean
  researchWarnings?: number
  model: string
  createdAt: number
  updatedAt: number
  status: TaskStatus
  events: TaskEvent[]
  error?: TranslationMessage
  hasMarkdown?: boolean
  document?: TaskDocument
  basedOn?: PriorDocument
}

export type TaskThread = {
  id: string
  first: TaskRun
  latest: TaskRun
  turns: TaskRun[]
}

export function groupTaskRuns(runs: TaskRun[]): TaskThread[] {
  const byId = new Map(runs.map((run) => [run.id, run]))
  const grouped = new Map<string, TaskThread>()
  for (const run of [...runs].sort((a, b) => a.createdAt - b.createdAt)) {
    let root = run
    const visited = new Set([run.id])
    // Before threads were saved explicitly, revisions pointed to their prior document.
    for (;;) {
      const parent = byId.get(root.threadId ?? root.basedOn?.id ?? '')
      if (
        !parent ||
        parent.workspaceId !== run.workspaceId ||
        parent.createdAt > root.createdAt ||
        visited.has(parent.id)
      ) {
        break
      }
      visited.add(parent.id)
      root = parent
    }
    const thread = grouped.get(root.id)
    if (thread) {
      thread.turns.push(run)
      thread.latest = run
    } else {
      grouped.set(root.id, { id: root.id, first: root, latest: run, turns: [run] })
    }
  }
  return [...grouped.values()].sort((a, b) => b.latest.createdAt - a.latest.createdAt)
}

interface TasksDB extends DBSchema {
  runs: { key: string; value: TaskRun }
  markdown: { key: string; value: string }
  pluginSources: { key: string; value: string }
}

let connection: Promise<IDBPDatabase<TasksDB>> | undefined
const database = () =>
  (connection ??= openDB<TasksDB>('desktop-workspace-tasks', 2, {
    blocking(_current, _requested, event) {
      const database = event.target as IDBDatabase
      database.close()
      connection = undefined
    },
    terminated() {
      connection = undefined
    },
    upgrade(db, version) {
      if (version < 1) {
        db.createObjectStore('runs', { keyPath: 'id' })
        db.createObjectStore('markdown')
      }
      db.createObjectStore('pluginSources')
    },
  }).catch((error: unknown) => {
    connection = undefined
    throw error
  }))

export const loadRuns = async () => (await database()).getAll('runs')
export const loadRun = async (id: string) => (await database()).get('runs', id)
export const loadMarkdown = async (id: string) => (await database()).get('markdown', id)
export const loadPluginSource = async (id: string) => (await database()).get('pluginSources', id)

/** Snapshot committed runs, their output and referenced source text in one read transaction. */
export async function taskHistorySnapshot() {
  const tx = (await database()).transaction(['runs', 'markdown', 'pluginSources'])
  const runs = await tx.objectStore('runs').getAll().catch(async (error: unknown) => {
    await tx.done.catch(() => {})
    throw error
  })
  const sourceIds = new Set(
    runs.flatMap((run) => (run.pluginSources ?? []).map((source) => source.id))
  )
  const [markdown, sources] = await Promise.all([
    Promise.all(
      runs.map(async (run) => [run.id, await tx.objectStore('markdown').get(run.id)] as const)
    ),
    Promise.all(
      [...sourceIds].map(async (id) => [id, await tx.objectStore('pluginSources').get(id)] as const)
    ),
    tx.done,
  ])
  return { runs, markdown, sources }
}

export async function savePluginSources(results: PluginResult[]) {
  const tx = (await database()).transaction('pluginSources', 'readwrite')
  await Promise.all([...results.map((result) => tx.store.put(result.text, result.id)), tx.done])
}

export async function saveRun(run: TaskRun, markdown?: string, snapshots: PluginResult[] = []) {
  const db = await database()
  const tx = db.transaction(['runs', 'markdown', 'pluginSources'], 'readwrite')
  const runs = tx.objectStore('runs')
  try {
    const current = await runs.get(run.id)
    if (current && current.updatedAt > run.updatedAt) {
      await tx.done
      return current
    }
    await Promise.all([
      ...snapshots.map((s) => tx.objectStore('pluginSources').put(s.text, s.id)),
      runs.put(run),
      markdown !== undefined && tx.objectStore('markdown').put(markdown, run.id),
      tx.done,
    ])
    return run
  } catch (error) {
    try {
      tx.abort()
    } catch {
      // An IndexedDB request may already have aborted the transaction.
    }
    await tx.done.catch(() => {})
    throw error
  }
}
