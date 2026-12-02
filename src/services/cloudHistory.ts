import type { TranslationKey } from '../i18n/index.js'

export const isHistoryKey = (value: string) => /^h1\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(value)

export class CloudHistoryError extends Error {
  constructor(readonly key: TranslationKey) {
    super(key)
    this.name = 'CloudHistoryError'
  }
}
