import { saveDownload } from '../chat/history/saveArchive.js'
import { isMacDesktop } from '../desktopBridge.js'
import { saveMacExamFile } from '../tasks/workspace.js'

export function saveBankFile(name: string, content: string, extension: 'json' | 'csv') {
  const filename =
    (name
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
      .trim()
      .slice(0, 120) || 'question-bank') +
    '.' +
    extension
  if (isMacDesktop()) {
    return saveMacExamFile(filename, content)
  }
  const mime = extension === 'json' ? 'application/json' : 'text/csv'
  return saveDownload(filename, new Blob([content], { type: mime + ';charset=utf-8' }), mime)
}
