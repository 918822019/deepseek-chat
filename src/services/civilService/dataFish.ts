import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { getDesktopBridge, isMacDesktop } from '../desktopBridge.js'
import { readNativeExamBatch } from '../tasks/workspace.js'
import { parseBankQuestion } from './bankFiles.js'
import { BankFileError } from './bankTransfer.js'
import type { ExamQuestion } from './questions.js'

export const fishSubjects = {
  zhice: { name: '职业能力测验', label: 'examFishAptitude' },
  gongji: { name: '公共基础知识', label: 'examFishKnowledge' },
} as const
export type FishSubject = keyof typeof fishSubjects
export const fishCredit = {
  author: '数据鱼',
  source: 'https://www.shujuyu.cn/api/detail/218',
  license: '数据鱼服务条款',
  licenseUrl: 'https://www.shujuyu.cn/terms',
}
const gateway = 'api/civil-service/shiye'
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export async function canRequestFish(signal: AbortSignal) {
  if (getDesktopBridge() || Capacitor.getPlatform() === 'android') {
    return true
  }
  if (!window.isSecureContext) {
    return false
  }
  // A static host can serve index.html for an unknown URL. Only the real relay sets this header.
  const response = await fetch(new URL(gateway, document.baseURI), {
    method: 'HEAD',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal,
  })
  return response.ok && response.headers.get('X-Exam-Bank-Api') === '1'
}

export function parseFishBatch(status: number, result: unknown): ExamQuestion[] {
  const data = object(result) && object(result.data) ? result.data : undefined
  const inner = data && object(data.data) ? data.data : undefined
  const codes = [status, object(result) ? Number(result.code) : 0]
  if (inner && data && 'code' in data) {
    codes.push(Number(data.code))
  }
  if (codes.some((code) => /^(401|403)/.test(String(code)))) {
    throw new BankFileError('examFishUnauthorized')
  }
  if (codes.some((code) => /^(402|429)/.test(String(code)))) {
    throw new BankFileError('examFishQuota')
  }
  if (codes.some((code) => code !== 200) || !data) {
    throw new BankFileError('examFishFailed')
  }
  const list = data.list ?? inner?.list
  if (!Array.isArray(list) || list.length > 10) {
    throw new BankFileError('examFishFailed')
  }
  const questions = new Map<string, ExamQuestion>()
  for (const row of list) {
    if (
      !object(row) ||
      (!Number.isSafeInteger(row.id) && (typeof row.id !== 'string' || !row.id.trim())) ||
      typeof row.question !== 'string' ||
      !row.question.trim() ||
      ['true', '1'].includes(String(row.has_image))
    ) {
      continue
    }
    const stem = [typeof row.passage === 'string' ? row.passage.trim() : '', row.question.trim()]
      .filter(Boolean)
      .join('\n\n')
    try {
      const q = parseBankQuestion(
        { id: row.id, stem, options: row.options, answer: row.answer, explanation: row.analysis },
        0
      )
      questions.set(q.id, q)
    } catch (error) {
      if (!(error instanceof BankFileError)) {
        throw error
      }
    }
  }
  if (!questions.size) {
    throw new BankFileError('examFishEmpty')
  }
  return [...questions.values()]
}

export async function requestFishBatch(subject: FishSubject, key: string, signal: AbortSignal) {
  if (!key || key.length > 512 || /[^\x21-\x7e]/.test(key)) {
    throw new BankFileError('examFishUnauthorized')
  }
  signal.throwIfAborted()
  const headers = { Authorization: 'Bearer ' + key }
  let status: number, data: unknown
  if (getDesktopBridge() && !isMacDesktop()) {
    const reply = await readNativeExamBatch(subject, key, signal)
    status = reply.status
    data = decodeJson(reply.body)
  } else if (Capacitor.getPlatform() === 'android') {
    const reply = await CapacitorHttp.get({
      url: 'https://www.shujuyu.cn/v1/api/shiye/random',
      params: {
        category: subject,
        count: '10',
        with_answer: 'true',
        has_image: 'false',
        lang: 'zh',
      },
      headers,
      responseType: 'json',
      disableRedirects: true,
      connectTimeout: 8000,
      readTimeout: 15000,
    })
    status = reply.status
    data = typeof reply.data === 'string' ? decodeJson(reply.data) : reply.data
  } else {
    const url = new URL(gateway, document.baseURI)
    url.searchParams.set('category', subject)
    const reply = await fetch(url, {
      headers: { ...headers, 'X-Workspace-Relay': '1' },
      signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
    })
    status = reply.status
    data = await reply.json().catch(() => null)
  }
  signal.throwIfAborted()
  return parseFishBatch(status, data)
}

function decodeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
