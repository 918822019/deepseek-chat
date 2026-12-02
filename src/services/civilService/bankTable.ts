import { readArchive, readEntry, skipEntry } from '../chat/history/zipReader.js'
import { BankFileError } from './bankTransfer.js'

export type TableRow = { number: number; cells: string[] }

export function delimitedRows(text: string, delimiter: string): TableRow[] {
  const rows: TableRow[] = []
  let cells: string[] = [],
    field = '',
    quoted = false,
    closed = false,
    line = 1,
    start = 1
  const endRow = () => {
    cells.push(field)
    if (cells.some((cell) => cell.trim())) {
      rows.push({ number: start, cells })
    }
    cells = []
    field = ''
    closed = false
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (char === '"') {
        quoted = false
        closed = true
      } else if (char === '\r' || char === '\n') {
        if (char === '\r' && text[i + 1] === '\n') {
          i++
        }
        field += '\n'
        line++
      } else {
        field += char
      }
    } else if (char === delimiter) {
      cells.push(field)
      field = ''
      closed = false
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[i + 1] === '\n') {
        i++
      }
      endRow()
      start = ++line
    } else if (char === '"' && !field && !closed) {
      quoted = true
    } else if (closed || char === '"') {
      throw new BankFileError('examFileCsv', start)
    } else {
      field += char
    }
  }
  if (quoted) {
    throw new BankFileError('examFileCsv', start)
  }
  endRow()
  return rows
}

function xml(text: string) {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.querySelector('parsererror') || doc.doctype) {
    throw new BankFileError('examFileExcel')
  }
  return doc
}
const tags = (node: Document | Element, tag: string) =>
  Array.from(node.getElementsByTagNameNS('*', tag))
const stringValue = (node: Element) =>
  tags(node, 't')
    .filter((el) => el.parentElement?.localName !== 'rPh')
    .map((el) => el.textContent)
    .join('')

// Read displayed cells in the first worksheet in workbook order. Formulas use their saved value.
export async function excelRows(file: File): Promise<TableRow[]> {
  try {
    const parts = new Map<string, Blob>()
    let expanded = 0
    for await (const entry of readArchive(file)) {
      expanded += entry.size
      if (expanded > 64 * 1024 * 1024) {
        throw new BankFileError('examFileSize')
      }
      if (
        /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(
          entry.path
        )
      ) {
        parts.set(entry.path, await readEntry(entry))
      } else {
        await skipEntry(entry)
      }
    }
    const part = async (path: string) => {
      const blob = parts.get(path)
      if (!blob) {
        throw new BankFileError('examFileExcel')
      }
      return xml(await blob.text())
    }
    const book = await part('xl/workbook.xml')
    const rels = tags(await part('xl/_rels/workbook.xml.rels'), 'Relationship')
    const sheetId =
      tags(book, 'sheet')[0]?.getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'id'
      ) ?? tags(book, 'sheet')[0]?.getAttribute('r:id')
    const target = rels
      .find(
        (rel) => rel.getAttribute('Id') === sheetId && rel.getAttribute('TargetMode') !== 'External'
      )
      ?.getAttribute('Target')
    if (!target) {
      throw new BankFileError('examFileExcel')
    }
    const path = new URL(target, 'https://workbook.local/xl/workbook.xml')
    if (path.origin !== 'https://workbook.local') {
      throw new BankFileError('examFileExcel')
    }
    const sheet = await part(decodeURIComponent(path.pathname).slice(1))
    const shared = parts.has('xl/sharedStrings.xml')
      ? tags(await part('xl/sharedStrings.xml'), 'si').map(stringValue)
      : []
    const rows: TableRow[] = []
    for (const row of tags(sheet, 'row')) {
      const cells: string[] = []
      for (const cell of tags(row, 'c')) {
        const ref = cell.getAttribute('r')?.match(/^([A-Z]{1,3})\d+$/)?.[1]
        const col = ref
          ? [...ref].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
          : cells.length
        const value = tags(cell, 'v')[0]?.textContent ?? ''
        const type = cell.getAttribute('t')
        cells[col] =
          type === 's'
            ? (shared[Number(value)] ?? '')
            : type === 'inlineStr'
              ? stringValue(cell)
              : value
      }
      if (cells.some((cell) => cell.trim())) {
        rows.push({ number: Number(row.getAttribute('r')) || rows.length + 1, cells })
      }
    }
    return rows
  } catch (error) {
    if (error instanceof BankFileError) {
      throw error
    }
    throw new BankFileError('examFileExcel')
  }
}
