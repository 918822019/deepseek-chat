const encoder = new TextEncoder()
const algorithm = { name: 'HMAC', hash: 'SHA-256' }
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')

async function verify(secret, message, signature) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), algorithm, false, [
    'verify',
  ])
  const bytes = Uint8Array.from(signature.match(/../g), (pair) => parseInt(pair, 16))
  return crypto.subtle.verify('HMAC', key, bytes, encoder.encode(message))
}

export async function personalId(token, secret) {
  const match = /^h1\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(token ?? '')
  return match && (await verify(secret, 'deepseek-history/v1/' + match[1], match[2]))
    ? match[1]
    : null
}

function bearerToken(request) {
  return /^Bearer +([^\s,]+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1]
}

export function owner(request, secret) {
  return personalId(bearerToken(request), secret)
}

export async function signHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), algorithm, false, [
    'sign',
  ])
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)))
}

export const loginLifetime = 8 * 60 * 60
export const cookieName = '__Secure-civil-report'
const readerScope = 'deepseek-report/reader-session/v1/'
const appScope = 'deepseek-report/app-session/v1/'

export async function reportAppSession(id, secret) {
  const data = id + '.' + (Math.floor(Date.now() / 1000) + loginLifetime)
  return 'r1.' + data + '.' + (await signHex(secret, appScope + data))
}

export async function reportAppOwner(request, secret) {
  const match = /^r1\.([a-f0-9]{32})\.(\d{10})\.([a-f0-9]{64})$/.exec(
    bearerToken(request) ?? ''
  )
  if (!match || Number(match[2]) <= Math.floor(Date.now() / 1000)) return null
  const valid = await verify(secret, appScope + match[1] + '.' + match[2], match[3])
  return valid ? match[1] : null
}

export async function readerSession(id, secret) {
  const data = id + '.' + (Math.floor(Date.now() / 1000) + loginLifetime)
  return data + '.' + (await signHex(secret, readerScope + data))
}

export async function signedInReader(request, secret) {
  const cookies = (request.headers.get('Cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(cookieName + '='))
  if (cookies.length !== 1) return null
  const [cookie] = cookies
  const match = /^([a-f0-9]{32})\.(\d{10})\.([a-f0-9]{64})$/.exec(
    cookie?.slice(cookieName.length + 1) ?? ''
  )
  if (!match || Number(match[2]) <= Math.floor(Date.now() / 1000)) {
    return null
  }
  return (await verify(secret, readerScope + match[1] + '.' + match[2], match[3])) ? match[1] : null
}
