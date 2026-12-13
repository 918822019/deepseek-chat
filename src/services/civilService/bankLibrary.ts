import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { bankId, validBankName, type BankFile } from './bankFiles.js'
import { BankFileError, type BankProgress } from './bankTransfer.js'
import { fishCredit, fishSubjects, type FishSubject } from './dataFish.js'
import { storeTimedPractice } from './timedPractice.js'
import { recordsForBank } from './practiceHistory.js'
import {
  bankDatabase,
  cacheQuestions,
  downloadQuestions,
  type Bank,
  type ExamQuestion,
  type ImportedBank,
} from './questions.js'

const libraryKey = 'study:exam:library-changed'
export const selectionKey = 'study:exam:selected-bank'
function changed() {
  window.dispatchEvent(new Event(libraryKey))
  try {
    localStorage.setItem(libraryKey, createId())
  } catch {
    /* The current tab still updates. */
  }
}
export function watchBankLibrary(listener: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key === libraryKey) {
      listener()
    }
  }
  window.addEventListener(libraryKey, listener)
  window.addEventListener('storage', storage)
  return () => {
    window.removeEventListener(libraryKey, listener)
    window.removeEventListener('storage', storage)
  }
}
export async function readBankLibrary() {
  const tx = (await bankDatabase()).transaction(['banks', 'imports'])
  const [ids, imports] = await Promise.all([
    tx.objectStore('banks').getAllKeys(),
    tx.objectStore('imports').getAll(),
    tx.done,
  ])
  return { ids, imports: imports.sort((a, b) => a.name.localeCompare(b.name)) }
}

// Keep a platform's bank separate from user-named file imports. One transaction also merges simultaneous draws.
export async function appendFishBatch(subject: FishSubject, batch: ExamQuestion[]) {
  if (!batch.length) {
    throw new BankFileError('examFishEmpty')
  }
  const id = 'online:shujuyu:' + subject
  const tx = (await bankDatabase()).transaction(['imports', 'banks'], 'readwrite')
  try {
    const store = tx.objectStore('banks')
    const previous = (await store.get(id)) ?? []
    const merged = new Map(previous.map((q) => [q.id, q]))
    const firstNew = batch.find((q) => !merged.has(q.id))
    for (const q of batch) {
      merged.set(q.id, q)
    }
    const bank: ImportedBank = {
      id,
      name: '数据鱼 · ' + fishSubjects[subject].name,
      revision: createId(),
      count: merged.size,
      credit: fishCredit,
    }
    await store.put([...merged.values()], id)
    await tx.objectStore('imports').put(bank)
    await tx.done
    changed()
    return { bank, added: merged.size - previous.length, first: (firstNew ?? batch[0]).id }
  } catch (error) {
    try {
      tx.abort()
    } catch {
      /* It may have already aborted. */
    }
    await tx.done.catch(() => {})
    throw error
  }
}
export async function importBank(
  file: BankFile,
  name: string,
  expected?: string
): Promise<ImportedBank> {
  if (!validBankName(name)) {
    throw new BankFileError('examFileName')
  }
  const id = bankId(name)
  const tx = (await bankDatabase()).transaction(['banks', 'imports'], 'readwrite')
  try {
    const meta = tx.objectStore('imports')
    const rows = tx.objectStore('banks')
    const previous = await meta.get(id)
    if (previous?.revision !== expected) {
      throw new BankFileError('examBankChanged')
    }
    const old = previous ? await rows.get(id) : undefined
    // Files without IDs can be reordered without breaking the notebook or practice cursor.
    const identity = (q: ExamQuestion) => JSON.stringify([q.stem, q.options])
    const oldIds = new Map(old?.map((q) => [identity(q), q.id]))
    const questions = file.questions.map((q) => ({
      ...q,
      id: q.id || oldIds.get(identity(q)) || createId(),
    }))
    const occupied = new Set<string>()
    for (const [index, q] of questions.entries()) {
      if (occupied.has(q.id)) {
        throw new BankFileError('examFileDuplicate', index + 1)
      }
      occupied.add(q.id)
    }
    const bank: ImportedBank = {
      id,
      name: name.trim(),
      count: questions.length,
      revision: createId(),
      credit: file.credit,
    }
    await rows.put(questions, id)
    await meta.put(bank)
    await tx.done
    changed()
    return bank
  } catch (error) {
    try {
      tx.abort()
    } catch {
      /* The transaction may have already failed. */
    }
    await tx.done.catch(() => {})
    throw error
  }
}
export async function removeImportedBank(bank: ImportedBank) {
  const tx = (await bankDatabase()).transaction(
    ['banks', 'imports', 'attempts', 'attemptHistory', 'coaching'],
    'readwrite'
  )
  const meta = tx.objectStore('imports')
  const stored = await meta.get(bank.id).catch(async (error: unknown) => {
    await tx.done.catch(() => {})
    throw error
  })
  if (stored?.revision !== bank.revision) {
    await tx.done
    throw new BankFileError('examBankChanged')
  }
  await Promise.all([
    meta.delete(bank.id),
    tx.objectStore('banks').delete(bank.id),
    tx.objectStore('attempts').delete(recordsForBank(bank.id)),
    tx.objectStore('attemptHistory').delete(recordsForBank(bank.id)),
    tx.objectStore('coaching').delete(recordsForBank(bank.id)),
    tx.done,
  ])
  storeTimedPractice(bank.id, undefined)
  try {
    localStorage.removeItem('study:exam:cursor:' + bank.id)
  } catch {
    /* Local progress is optional. */
  }
  changed()
}

type Transfer = {
  state: 'loading' | 'saving' | 'saved' | 'memory' | 'failed' | 'cancelled'
  progress?: BankProgress
  rows?: ExamQuestion[]
}
export const useDownloads = create<Partial<Record<Bank, Transfer>>>(() => ({}))
const active = new Map<Bank, AbortController>()
export function cancelBankDownload(bank: Bank) {
  active.get(bank)?.abort()
}
export async function removeDownloadedBank(bank: Bank) {
  if (active.has(bank)) {
    throw new BankFileError('examBusyDownload')
  }
  const tx = (await bankDatabase()).transaction(['banks', 'attempts', 'attemptHistory', 'coaching'], 'readwrite')
  await Promise.all([
    tx.objectStore('banks').delete(bank),
    tx.objectStore('attempts').delete(recordsForBank(bank)),
    tx.objectStore('attemptHistory').delete(recordsForBank(bank)),
    tx.objectStore('coaching').delete(recordsForBank(bank)),
    tx.done,
  ])
  storeTimedPractice(bank, undefined)
  useDownloads.setState({ [bank]: undefined })
  try {
    localStorage.removeItem('study:exam:cursor:' + bank)
  } catch {
    /* Optional progress. */
  }
  changed()
}
export async function startBankDownload(bank: Bank) {
  if (active.has(bank)) {
    return
  }
  const controller = new AbortController()
  active.set(bank, controller)
  const previous = useDownloads.getState()[bank]?.rows
  const update = (value: Transfer) =>
    useDownloads.setState({ [bank]: { rows: previous, ...value } })
  let timeout = false
  const deadline = setTimeout(() => {
    timeout = true
    controller.abort()
  }, 90000)
  update({ state: 'loading' })
  try {
    const rows = await downloadQuestions(bank, controller.signal, (progress) => {
      if (!controller.signal.aborted) {
        update({ state: 'loading', progress })
      }
    })
    controller.signal.throwIfAborted()
    clearTimeout(deadline)
    update({ state: 'saving' })
    const persisted = await cacheQuestions(bank, rows)
    update({ state: persisted ? 'saved' : 'memory', rows: persisted ? undefined : rows })
    if (persisted) {
      changed()
    }
  } catch {
    update({ state: controller.signal.aborted && !timeout ? 'cancelled' : 'failed' })
    controller.abort()
  } finally {
    clearTimeout(deadline)
    active.delete(bank)
  }
}
