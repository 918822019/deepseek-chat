export const domains = [
  'zlib.bz', 'z-lib.gd', 'z-library.sk', 'z-lib.gs',
  'z-lib.fm', 'z-library.rs', 'singlelogin.re', '1lib.sk',
]

export const maxBodyBytes = 256 * 1024

export function libraryDomain(raw) {
  if (raw == null || raw === '') return domains[0]
  if (typeof raw !== 'string') return null
  const name = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '')
  return domains.includes(name) ? name : null
}

// Credentials stay on the configured API hosts. Downloads can use their HTTPS subdomains.
export function checkDestination(url, download = false) {
  const allowed = domains.some((d) =>
    url.hostname === d || (download && url.hostname.endsWith('.' + d)))
  if (!allowed || url.protocol !== 'https:' || url.port || url.username || url.password) {
    throw new Error('Untrusted Z-Library destination')
  }
}

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const segment = (value) =>
  (typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)) ||
  (Number.isSafeInteger(value) && value > 0)

export function validPayload(body) {
  if (!record(body) || (body.credentials != null && !record(body.credentials))) return false
  for (const source of [body, body.credentials]) {
    if (!source) continue
    if (!libraryDomain(source.domain)) return false
    for (const key of ['remix_userid', 'remix_userkey']) {
      const value = source[key]
      if (value != null && value !== '' && !segment(value)) return false
    }
    for (const key of ['email', 'password', 'access_key', 'cf_url', 'cf_token']) {
      if (source[key] != null && typeof source[key] !== 'string') return false
    }
  }
  return ['book_id', 'id', 'hash_id', 'hash'].every((key) =>
    body[key] == null || segment(body[key]))
}
