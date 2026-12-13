const text = new TextEncoder()
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
const unhex = (value) => Uint8Array.from(value.match(/../g), (byte) => Number.parseInt(byte, 16))

export const sha256 = async (value) =>
  hex(await crypto.subtle.digest('SHA-256', text.encode(value)))

export async function hmac(secret, value) {
  const key = await crypto.subtle.importKey(
    'raw',
    text.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  return hex(await crypto.subtle.sign('HMAC', key, text.encode(value)))
}

export function equalCode(left, right) {
  if (left.length !== right.length) return false
  let differences = 0
  for (let index = 0; index < left.length; index += 1) {
    differences |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return differences === 0
}

function base32(bytes) {
  let bits = 0
  let buffer = 0
  let encoded = ''
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      encoded += alphabet[(buffer >> bits) & 31]
    }
  }
  if (bits) encoded += alphabet[(buffer << (5 - bits)) & 31]
  return encoded
}

async function encryptionKey(secret) {
  const key = unhex(await hmac(secret, 'deepseek-chat/authenticator-encryption/v1'))
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function createAuthenticator(secret, emailId) {
  const seed = crypto.getRandomValues(new Uint8Array(20))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: text.encode(emailId) },
    await encryptionKey(secret),
    seed
  )
  return { setupKey: base32(seed), sealed: `${hex(iv)}.${hex(encrypted)}` }
}

export async function openAuthenticator(secret, emailId, sealed) {
  const [iv, ciphertext] = sealed.split('.').map(unhex)
  const seed = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: text.encode(emailId) },
    await encryptionKey(secret),
    ciphertext
  )
  return new Uint8Array(seed)
}

export async function matchTotp(seed, code, timestamp) {
  const key = await crypto.subtle.importKey('raw', seed, { name: 'HMAC', hash: 'SHA-1' }, false, [
    'sign',
  ])
  const step = Math.floor(timestamp / 30)
  const counters = [step + 1, step, step - 1].filter((counter) => counter >= 0)
  const matches = await Promise.all(
    counters.map(async (counter) => {
      const message = new DataView(new ArrayBuffer(8))
      message.setBigUint64(0, BigInt(counter))
      const mac = new DataView(await crypto.subtle.sign('HMAC', key, message))
      const offset = mac.getUint8(mac.byteLength - 1) & 15
      const value = (mac.getUint32(offset) & 0x7fffffff) % 1_000_000
      return equalCode(code, String(value).padStart(6, '0'))
    })
  )
  return counters[matches.indexOf(true)] ?? null
}

export function createRecoveryCodes() {
  return Array.from({ length: 8 }, () =>
    base32(crypto.getRandomValues(new Uint8Array(10)))
      .match(/.{4}/g)
      .join('-')
  )
}

export function normalizeRecoveryCode(code) {
  if (typeof code !== 'string') return null
  const normalized = code.toUpperCase().replace(/[\s-]/g, '')
  return /^[A-Z2-7]{16}$/.test(normalized) ? normalized : null
}
