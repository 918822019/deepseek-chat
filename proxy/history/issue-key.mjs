import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

let secret = process.env.HISTORY_SIGNING_KEY
if (process.argv.includes('--local')) {
  const file = new URL('.dev.vars', import.meta.url)
  try {
    writeFileSync(file, `HISTORY_SIGNING_KEY=${randomBytes(32).toString('hex')}\n`, {
      flag: 'wx',
      mode: 0o600,
    })
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error
    }
  }
  secret = parseEnv(readFileSync(file, 'utf8')).HISTORY_SIGNING_KEY
}
if (!secret || secret.length < 32) {
  throw new Error(
    'Set HISTORY_SIGNING_KEY to the same secret configured on the history Worker (at least 32 characters).'
  )
}
const id = randomBytes(16).toString('hex')
const signature = createHmac('sha256', secret).update(`deepseek-history/v1/${id}`).digest('hex')
process.stdout.write(`h1.${id}.${signature}\n`)
