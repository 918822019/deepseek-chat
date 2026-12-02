import { BankFileError, maxBankBytes } from './bankTransfer.js'
import { delimitedRows, excelRows, type TableRow } from './bankTable.js'
import { letters, type BankCredit, type ExamQuestion } from './questions.js'

export type BankFile = { name: string; credit: BankCredit; questions: ExamQuestion[] }
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
export const bankId = (name: string) => 'local:' + name.trim().normalize('NFKC').toLowerCase()
export const validBankName = (name: string) => Boolean(name.trim()) && name.trim().length <= 120
export const correctAnswers = (q: ExamQuestion) => q.answers ?? [q.answer]
export const answerLetters = (indices: number[]) => indices.map((i) => letters[i]).join('、')
export function compareAnswer(q: ExamQuestion, selected: number[]) {
  const key = correctAnswers(q)
  return {
    key,
    missed: key.filter((i) => !selected.includes(i)),
    extra: selected.filter((i) => !key.includes(i)),
  }
}

function creditOf(value: unknown): BankCredit {
  if (!object(value)) {
    return {}
  }
  const address = (v: unknown) => {
    if (!text(v)) {
      return undefined
    }
    try {
      const url = new URL(text(v))
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
        return url.href
      }
    } catch {
      /* Source text is displayed only as a validated web link. */
    }
    throw new BankFileError('examFileCredit')
  }
  return {
    author: text(value.author) || undefined,
    source: address(value.source),
    license: text(value.license) || undefined,
    licenseUrl: address(value.licenseUrl),
  }
}
function header(value: string) {
  const key = value.trim().normalize('NFKC').toLowerCase().replace(/\s/g, '')
  if (['题干', '题目', '问题', 'stem', 'question'].includes(key)) {
    return 'stem'
  }
  if (['答案', '正确答案', '参考答案', 'answer', 'answers'].includes(key)) {
    return 'answer'
  }
  if (['解析', '答案解析', 'explanation', 'analysis'].includes(key)) {
    return 'explanation'
  }
  if (['id', '题号', '编号'].includes(key)) {
    return 'id'
  }
  return /^(?:选项|option)?([a-z])$/.exec(key)?.[1].toUpperCase() ?? ''
}
function tableRecords(rows: TableRow[]) {
  const first = rows[0]
  if (!first) {
    throw new BankFileError('examFileEmpty')
  }
  const headers = first.cells.map(header)
  const keys = headers.filter(Boolean)
  if (
    !['stem', 'A', 'B', 'answer'].every((key) => keys.includes(key)) ||
    new Set(keys).size !== keys.length
  ) {
    throw new BankFileError('examFileHeaders', first.number)
  }
  return rows.slice(1).map((row) => ({
    row: row.number,
    value: Object.fromEntries(
      headers.flatMap((key, i) => (key ? [[key, row.cells[i] ?? '']] : []))
    ),
  }))
}
function parseAnswers(value: unknown, length: number, row: number) {
  const fromLetter = (token: string) => letters.indexOf(token as (typeof letters)[number])
  const parts = Array.isArray(value)
    ? value
    : typeof value === 'number'
      ? [value]
      : [
          ...text(value)
            .normalize('NFKC')
            .toUpperCase()
            .replace(/[\s,、;；，/]+/g, ''),
        ]
  const indices = parts.map((v) =>
    typeof v === 'number' ? v : fromLetter(text(v).normalize('NFKC').toUpperCase())
  )
  if (
    !indices.length ||
    new Set(indices).size !== indices.length ||
    indices.some((i) => !Number.isInteger(i) || i < 0 || i >= length)
  ) {
    throw new BankFileError('examFileAnswer', row)
  }
  return indices.sort((a, b) => a - b)
}
export function parseBankQuestion(value: unknown, row: number): ExamQuestion {
  if (!object(value)) {
    throw new BankFileError('examFileStem', row)
  }
  const stem = text(value.stem ?? value.question ?? value['题干'] ?? value['题目'])
  if (!stem) {
    throw new BankFileError('examFileStem', row)
  }
  const supplied = value.options ?? value['选项']
  const option = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : text(v))
  let options: string[]
  if (Array.isArray(supplied)) {
    options = supplied.map(option)
  } else {
    const fields = supplied ?? value
    if (
      !object(fields) ||
      Object.entries(fields).some(([key, v]) => /^(?:选项|option)?[I-Z]$/i.test(key) && option(v))
    ) {
      throw new BankFileError('examFileOptions', row)
    }
    options = letters.map((key) =>
      option(fields[key] ?? fields[key.toLowerCase()] ?? fields['选项' + key])
    )
    while (options.length && !options.at(-1)) {
      options.pop()
    }
  }
  if (options.length < 2 || options.length > letters.length || options.some((v) => !v)) {
    throw new BankFileError('examFileOptions', row)
  }
  const answers = parseAnswers(
    value.answers ?? value.answer ?? value['答案'] ?? value['正确答案'] ?? value['参考答案'],
    options.length,
    row
  )
  const id = value.id ?? value['题号'] ?? value['编号']
  if (id != null && typeof id !== 'string' && !Number.isSafeInteger(id)) {
    throw new BankFileError('examFileId', row)
  }
  const explanation = text(
    value.explanation ?? value.analysis ?? value['解析'] ?? value['答案解析']
  )
  return {
    id: String(id ?? '').trim(),
    stem,
    options,
    answer: answers[0],
    ...(answers.length > 1 ? { answers } : {}),
    ...(explanation ? { explanation } : {}),
  }
}
function decoded(bytes: ArrayBuffer, tabular: boolean) {
  const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 2))
  const encoding =
    head[0] === 0xff && head[1] === 0xfe
      ? 'utf-16le'
      : head[0] === 0xfe && head[1] === 0xff
        ? 'utf-16be'
        : 'utf-8'
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    if (tabular) {
      try {
        return new TextDecoder('gb18030', { fatal: true }).decode(bytes)
      } catch {
        /* Report invalid text below. */
      }
    }
    throw new BankFileError('examFileEncoding')
  }
}
export async function parseBankFile(file: File): Promise<BankFile> {
  if (file.size > maxBankBytes) {
    throw new BankFileError('examFileSize')
  }
  if (!file.size) {
    throw new BankFileError('examFileEmpty')
  }
  const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()
  let name = file.name.replace(/\.[^.]+$/, ''),
    credit: BankCredit = {}
  let records: { row: number; value: unknown }[]
  if (ext === 'xlsx') {
    records = tableRecords(await excelRows(file))
  } else if (ext === 'csv' || ext === 'tsv') {
    records = tableRecords(
      delimitedRows(decoded(await file.arrayBuffer(), true), ext === 'tsv' ? '\t' : ',')
    )
  } else if (ext === 'json' || ext === 'jsonl') {
    const contents = decoded(await file.arrayBuffer(), false)
    if (ext === 'jsonl') {
      records = contents.split(/\r\n|\r|\n/).flatMap((line, i) => {
        if (!line.trim()) {
          return []
        }
        try {
          return [{ row: i + 1, value: JSON.parse(line) }]
        } catch {
          throw new BankFileError('examFileJsonLine', i + 1)
        }
      })
    } else {
      let data: unknown
      try {
        data = JSON.parse(contents)
      } catch {
        throw new BankFileError('examFileJson')
      }
      if (object(data)) {
        name = text(data.name) || name
        credit = creditOf(data.credit)
        data = data.questions
      }
      if (!Array.isArray(data)) {
        throw new BankFileError('examFileJson')
      }
      records = data.map((value, i) => ({ value, row: i + 1 }))
    }
  } else {
    throw new BankFileError('examFileFormat')
  }
  if (!records.length) {
    throw new BankFileError('examFileEmpty')
  }
  const seen = new Set<string>()
  const questions = records.map(({ value, row }) => {
    const question = parseBankQuestion(value, row)
    const key = question.id
      ? 'id:' + question.id
      : 'text:' + JSON.stringify([question.stem, question.options])
    if (seen.has(key)) {
      throw new BankFileError('examFileDuplicate', row)
    }
    seen.add(key)
    return question
  })
  return { name, credit, questions }
}
export function serializeBank(name: string, credit: BankCredit, questions: ExamQuestion[]) {
  return JSON.stringify(
    {
      name,
      credit,
      questions: questions.map((q) => ({
        id: q.id,
        stem: q.stem,
        options: q.options,
        answer: correctAnswers(q)
          .map((i) => letters[i])
          .join(''),
        ...(q.explanation ? { explanation: q.explanation } : {}),
      })),
    },
    null,
    2
  )
}
export const bankTemplate =
  '\uFEFF题号,题干,A,B,C,D,答案,解析\r\n1,某单位去年办理80件事项，今年办理100件。同比增长率是多少？,20%,25%,80%,125%,B,增长量20件除以上年80件得25%。\r\n2,下列哪些数据可以用来计算同比增长率？,本期值,上年同期值,目标值,行业排名,AB,需要本期值和上年同期值。\r\n'
