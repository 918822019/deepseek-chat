import { openDB, unwrap, type DBSchema, type IDBPDatabase } from 'idb'
import { readBankResponse, type BankProgress } from './bankTransfer.js'
import type { ExamAttempt, SavedCoachReport } from './practiceHistory.js'

const cevalSource = 'https://huggingface.co/datasets/ceval/ceval-exam/viewer/'
const cevalAuthor = 'C-Eval · Huang et al.'
export const banks = {
  ceval: {
    name: 'C-Eval',
    author: cevalAuthor,
    source: cevalSource + 'civil_servant',
    label: 'examCeval',
    description: 'examCevalDescription',
    subject: 'civil_servant',
  },
  cmmlu: {
    name: 'CMMLU · 公务员考试',
    author: 'CMMLU · Li et al.',
    source: 'https://www.modelscope.cn/datasets/modelscope/cmmlu',
    label: 'examCmmlu',
    description: 'examCmmluDescription',
  },
  logiqa: {
    name: 'LogiQA 2.0',
    author: 'LogiQA 2.0 · Liu et al.',
    source: 'https://github.com/csitfun/LogiQA2.0',
    label: 'examLogiqa',
    description: 'examLogicDescription',
  },
  'ceval-law': {
    name: 'C-Eval · 法学',
    author: cevalAuthor,
    source: cevalSource + 'law',
    label: 'examLawBank',
    description: 'examLawDescription',
    subject: 'law',
  },
  'ceval-logic': {
    name: 'C-Eval · 逻辑学',
    author: cevalAuthor,
    source: cevalSource + 'logic',
    label: 'examLogicBank',
    description: 'examLogicTheoryDescription',
    subject: 'logic',
  },
} as const
export type Bank = keyof typeof banks
export const isBank = (id: string): id is Bank => Object.hasOwn(banks, id)
export const warmupId = 'warmup'
export const dataLicense = 'https://creativecommons.org/licenses/by-nc-sa/4.0/'
export const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const
const logiqaFile =
  'https://raw.githubusercontent.com/csitfun/LogiQA2.0/955e1d3df6c59d9bfb44d9913da1e1a27ec14e18/logiqa/DATA/LOGIQA/dev_zh.txt'

export type ExamQuestion = {
  id: string
  stem: string
  options: string[]
  answer: number
  answers?: number[]
  explanation?: string
}

export type BankCredit = { author?: string; source?: string; license?: string; licenseUrl?: string }
export type ImportedBank = {
  id: string
  name: string
  count: number
  revision: string
  credit: BankCredit
}
interface BankCache extends DBSchema {
  banks: { key: string; value: ExamQuestion[] }
  imports: { key: string; value: ImportedBank }
  attempts: { key: [string, string]; value: ExamAttempt }
  attemptHistory: {
    key: [string, string, number, number[]]
    value: ExamAttempt
    indexes: { time: number }
  }
  coaching: { key: [string, string]; value: SavedCoachReport }
}
let db: Promise<IDBPDatabase<BankCache>> | undefined
let waitingForOlderWindow = false
export const isBankUpgradeBlocked = () => waitingForOlderWindow
const upgradeEvents = new EventTarget()
export function watchBankUpgrade(listener: () => void) {
  upgradeEvents.addEventListener('change', listener)
  return () => upgradeEvents.removeEventListener('change', listener)
}
function setUpgradeBlocked(value: boolean) {
  if (value !== waitingForOlderWindow) {
    waitingForOlderWindow = value
    upgradeEvents.dispatchEvent(new Event('change'))
  }
}
export function bankDatabase() {
  return (db ??= openDB<BankCache>('chat-demo-civil-question-banks', 4, {
    blocked() {
      setUpgradeBlocked(true)
    },
    upgrade(database, previous, _next, transaction) {
      setUpgradeBlocked(false)
      if (previous < 1) {
        database.createObjectStore('banks')
      }
      if (previous < 2) {
        database.createObjectStore('imports', { keyPath: 'id' })
      }
      if (previous < 3) {
        database.createObjectStore('attempts', { keyPath: ['bank', 'id'] })
        database.createObjectStore('coaching', { keyPath: ['bank', 'id'] })
      }
      if (previous < 4) {
        const history = database.createObjectStore('attemptHistory', {
          keyPath: ['bank', 'id', 'time', 'choice'],
        })
        history.createIndex('time', 'time')
        if (previous === 3) {
          // Version 3 retained the latest submission for each question. Copy those in this upgrade transaction.
          const old = unwrap(transaction.objectStore('attempts')).openCursor()
          old.onsuccess = () => {
            const cursor = old.result
            if (cursor) {
              unwrap(history).put(cursor.value)
              cursor.continue()
            }
          }
        }
      }
    },
    blocking(_current, _requested, event) {
      const connection = event.target as IDBDatabase
      connection.close()
      db = undefined
    },
    terminated() {
      db = undefined
    },
  }).catch((error: unknown) => {
    db = undefined
    setUpgradeBlocked(false)
    throw error
  }))
}

export async function cachedQuestions(bank: string) {
  return (await bankDatabase()).get('banks', bank)
}

// A failed refresh must leave the previously downloaded bank available.
export async function cacheQuestions(bank: Bank, questions: ExamQuestion[]) {
  try {
    await (await bankDatabase()).put('banks', questions, bank)
    return true
  } catch {
    return false
  }
}

function question(
  id: unknown,
  stem: unknown,
  options: unknown,
  answer: number,
  explanation?: unknown
): ExamQuestion | undefined {
  if (
    typeof id !== 'string' ||
    typeof stem !== 'string' ||
    !stem.trim() ||
    !Array.isArray(options) ||
    options.length !== 4 ||
    !options.every((v): v is string => typeof v === 'string' && Boolean(v.trim())) ||
    !Number.isInteger(answer) ||
    answer < 0 ||
    answer >= options.length
  ) {
    return
  }
  return {
    id,
    stem: stem.trim(),
    options: options.map((s) => s.trim()),
    answer,
    ...(typeof explanation === 'string' && explanation.trim()
      ? { explanation: explanation.trim() }
      : {}),
  }
}

async function fetchSource(url: string | URL, signal: AbortSignal) {
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!response.ok) {
    throw new Error('Exam source returned HTTP ' + response.status)
  }
  return response
}

async function cevalSplit(
  subject: string,
  split: string,
  signal: AbortSignal,
  report: (read: number, total: number) => void
) {
  const questions: ExamQuestion[] = []
  let offset = 0
  let total: number
  do {
    const params = new URLSearchParams({
      dataset: 'ceval/ceval-exam',
      config: subject,
      split,
      offset: String(offset),
      length: '100',
    })
    const response = await fetchSource(
      'https://datasets-server.huggingface.co/rows?' + params,
      signal
    )
    const page = await response.json()
    total = page.num_rows_total
    if (
      !Number.isSafeInteger(total) ||
      total < 0 ||
      total > 10000 ||
      !Array.isArray(page.rows) ||
      page.rows.length > 100 ||
      offset + page.rows.length > total ||
      (!page.rows.length && offset < total)
    ) {
      throw new Error('Invalid C-Eval page')
    }
    for (const entry of page.rows) {
      const row = entry?.row
      if (!row || !Number.isSafeInteger(row.id) || entry.truncated_cells?.length) {
        continue
      }
      const item = question(
        split + '/' + row.id,
        row.question,
        letters.slice(0, 4).map((key) => row[key]),
        letters.findIndex((letter) => letter === row.answer),
        row.explanation
      )
      if (item) {
        questions.push(item)
      }
    }
    offset += page.rows.length
    report(offset, total)
  } while (offset < total)
  return questions
}

async function cmmluQuestions(signal: AbortSignal, progress?: (value: BankProgress) => void) {
  const response = await fetchSource(
    'https://www.modelscope.cn/api/v1/datasets/modelscope/cmmlu/repo?Revision=master&FilePath=cmmlu_v1_0_1.zip',
    signal
  )
  const zip = await readBankResponse(response, progress)
  const [{ unzipSync }, { delimitedRows }] = await Promise.all([
    import('fflate'),
    import('./bankTable.js'),
  ])
  const files = ['dev', 'test'].map((split) => split + '/chinese_civil_service_exam.csv')
  const data = unzipSync(new Uint8Array(await zip.arrayBuffer()), {
    filter: (entry) => files.includes(entry.name) && entry.originalSize <= 2 * 1024 * 1024,
  })
  signal.throwIfAborted()
  return files.flatMap((path) => {
    if (!data[path]) {
      throw new Error('Missing CMMLU civil service split')
    }
    const rows = delimitedRows(new TextDecoder('utf-8', { fatal: true }).decode(data[path]), ',')
    if (rows.shift()?.cells.join(',') !== ',Question,A,B,C,D,Answer') {
      throw new Error('Invalid CMMLU columns')
    }
    const split = path.split('/')[0]
    return rows.flatMap(({ cells }) => {
      const [id, stem, a, b, c, d, key] = cells
      if (!/^\d+$/.test(id)) {
        return []
      }
      const item = question(
        split + '/' + id,
        stem,
        [a, b, c, d],
        letters.findIndex((v) => v === key)
      )
      return item ? [item] : []
    })
  })
}

export async function downloadQuestions(
  bank: Bank,
  signal: AbortSignal,
  progress?: (value: BankProgress) => void
): Promise<ExamQuestion[]> {
  let rows: ExamQuestion[]
  const source = banks[bank]
  if ('subject' in source) {
    const parts = new Map<string, { read: number; total: number }>()
    rows = (
      await Promise.all(
        ['dev', 'val', 'test'].map((split) =>
          cevalSplit(source.subject, split, signal, (read, total) => {
            parts.set(split, { read, total })
            const pages = [...parts.values()]
            progress?.({
              unit: 'questions',
              read: pages.reduce((n, p) => n + p.read, 0),
              total: pages.length === 3 ? pages.reduce((n, p) => n + p.total, 0) : undefined,
            })
          })
        )
      )
    ).flat()
  } else if (bank === 'cmmlu') {
    rows = await cmmluQuestions(signal, progress)
  } else {
    const response = await fetchSource(logiqaFile, signal)
    rows = []
    const content = await (await readBankResponse(response, progress)).text()
    for (const line of content.trim().split(/\r?\n/)) {
      if (!line.trim()) {
        continue
      }
      const row = JSON.parse(line)
      if (
        !Number.isSafeInteger(row?.example_id) ||
        typeof row.text !== 'string' ||
        typeof row.question !== 'string' ||
        !row.question.trim()
      ) {
        continue
      }
      const item = question(
        'dev/' + row.example_id,
        row.text + '\n\n' + row.question,
        row.options,
        row.answer
      )
      if (item) {
        rows.push(item)
      }
    }
  }
  if (!rows.length || new Set(rows.map((row) => row.id)).size !== rows.length) {
    throw new Error('Invalid question bank')
  }
  return rows
}

export function optionText(question: ExamQuestion, index: number) {
  // Some LogiQA rows already include the option marker.
  return question.options[index].replace(new RegExp('^' + letters[index] + '[.．、]\\s*'), '')
}
