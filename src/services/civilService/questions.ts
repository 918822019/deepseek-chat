import { openDB, type DBSchema, type IDBPDatabase } from 'idb'

export const banks = {
  ceval: {
    name: 'C-Eval',
    author: 'C-Eval · Huang et al.',
    source: 'https://huggingface.co/datasets/ceval/ceval-exam/viewer/civil_servant',
    label: 'examCeval',
  },
  logiqa: {
    name: 'LogiQA 2.0',
    author: 'LogiQA 2.0 · Liu et al.',
    source: 'https://github.com/csitfun/LogiQA2.0',
    label: 'examLogiqa',
  },
} as const
export type Bank = keyof typeof banks
export const dataLicense = 'https://creativecommons.org/licenses/by-nc-sa/4.0/'
export const letters = ['A', 'B', 'C', 'D'] as const
const logiqaFile =
  'https://raw.githubusercontent.com/csitfun/LogiQA2.0/955e1d3df6c59d9bfb44d9913da1e1a27ec14e18/logiqa/DATA/LOGIQA/dev_zh.txt'

export type ExamQuestion = {
  id: string
  stem: string
  options: string[]
  answer: number
  explanation?: string
}

interface BankCache extends DBSchema {
  banks: { key: Bank; value: ExamQuestion[] }
}
let db: Promise<IDBPDatabase<BankCache>> | undefined
function cache() {
  return (db ??= openDB<BankCache>('chat-demo-civil-question-banks', 1, {
    upgrade(database) {
      database.createObjectStore('banks')
    },
  }).catch((error: unknown) => {
    db = undefined
    throw error
  }))
}

export async function cachedQuestions(bank: Bank) {
  try {
    return await (await cache()).get('banks', bank)
  } catch {
    return undefined
  }
}

// A failed refresh must leave the previously downloaded bank available.
export async function cacheQuestions(bank: Bank, questions: ExamQuestion[]) {
  try {
    await (await cache()).put('banks', questions, bank)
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

async function cevalSplit(split: string, signal: AbortSignal) {
  const questions: ExamQuestion[] = []
  let offset = 0
  let total: number
  do {
    const params = new URLSearchParams({
      dataset: 'ceval/ceval-exam',
      config: 'civil_servant',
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
        letters.map((key) => row[key]),
        letters.findIndex((letter) => letter === row.answer),
        row.explanation
      )
      if (item) {
        questions.push(item)
      }
    }
    offset += page.rows.length
  } while (offset < total)
  return questions
}

export async function downloadQuestions(bank: Bank, signal: AbortSignal): Promise<ExamQuestion[]> {
  let rows: ExamQuestion[]
  if (bank === 'ceval') {
    rows = (
      await Promise.all(['dev', 'val', 'test'].map((split) => cevalSplit(split, signal)))
    ).flat()
  } else {
    const response = await fetchSource(logiqaFile, signal)
    rows = []
    for (const line of (await response.text()).trim().split(/\r?\n/)) {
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
