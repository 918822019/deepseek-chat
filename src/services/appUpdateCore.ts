export type UpdatePlatform = 'windows' | 'macos' | 'android' | 'web'

export type UpdateMode = 'none' | 'ota' | 'package' | 'web-reload'

export type RemoteOtaAsset = {
  file: string
  sha256: string
  size: number
  urls: string[]
}

export type RemotePackageAsset = {
  file: string
  sha256: string
  size: number
  urls: string[]
}

export type RemoteUpdateManifest = {
  version: string
  minNativeVersion: string
  publishedAt: string
  releaseUrl: string
  notes: {
    'zh-CN': string
    'en-US': string
  }
  ota: RemoteOtaAsset | null
  packages: Partial<Record<UpdatePlatform, RemotePackageAsset>>
  source: string
}

export type UpdateDecision = {
  hasUpdate: boolean
  mode: UpdateMode
  canAlsoDownloadPackage: boolean
}

const SEMVER_PATTERN = /^v?([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([0-9A-Za-z.-]+))?$/
const SHA256_PATTERN = /^[0-9a-fA-F]{64}$/

export function normalizeSemver(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('v') || trimmed.startsWith('V')) {
    return trimmed.slice(1)
  }
  return trimmed
}

export function isValidSemver(raw: string): boolean {
  return SEMVER_PATTERN.test(raw.trim())
}

export function compareSemver(left: string, right: string): number {
  const matchA = SEMVER_PATTERN.exec(left.trim())
  const matchB = SEMVER_PATTERN.exec(right.trim())
  if (!matchA && !matchB) {
    return 0
  }
  if (!matchA) {
    return -1
  }
  if (!matchB) {
    return 1
  }
  for (let i = 1; i <= 3; i += 1) {
    const numA = Number(matchA[i])
    const numB = Number(matchB[i])
    if (numA !== numB) {
      return numA > numB ? 1 : -1
    }
  }
  const preA = matchA[4] ?? ''
  const preB = matchB[4] ?? ''
  if (!preA && !preB) {
    return 0
  }
  if (!preA) {
    return 1
  }
  if (!preB) {
    return -1
  }
  if (preA === preB) {
    return 0
  }
  return preA > preB ? 1 : -1
}

export function isAllowedUpdateUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim())
    if (parsed.username || parsed.password) {
      return false
    }
    if (parsed.protocol === 'https:') {
      return true
    }
    if (parsed.protocol === 'http:') {
      return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
    }
    return false
  } catch {
    return false
  }
}

function sanitizeUrlList(value: unknown, baseUrl?: string): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      continue
    }
    let resolved = item.trim()
    if (baseUrl && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(resolved)) {
      try {
        resolved = new URL(resolved, baseUrl).toString()
      } catch {
        continue
      }
    }
    if (isAllowedUpdateUrl(resolved) && !seen.has(resolved)) {
      seen.add(resolved)
      result.push(resolved)
    }
  }
  return result
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePackageEntry(raw: unknown, baseUrl?: string): RemotePackageAsset | null {
  if (!isRecord(raw)) {
    return null
  }
  const file = typeof raw.file === 'string' ? raw.file.trim() : ''
  const urls = sanitizeUrlList(raw.urls, baseUrl)
  if (!file || urls.length === 0) {
    return null
  }
  const rawSha = typeof raw.sha256 === 'string' ? raw.sha256.trim().toLowerCase() : ''
  const sha256 = SHA256_PATTERN.test(rawSha) ? rawSha : ''
  const size = typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size > 0 ? raw.size : 0
  return { file, sha256, size, urls }
}

export function parseUpdateManifest(
  raw: unknown,
  source: string,
  baseUrl?: string
): RemoteUpdateManifest | null {
  if (!isRecord(raw)) {
    return null
  }
  const rawVersion = typeof raw.version === 'string' ? raw.version.trim() : ''
  if (!isValidSemver(rawVersion)) {
    return null
  }
  const version = normalizeSemver(rawVersion)
  const rawMinNative =
    typeof raw.minNativeVersion === 'string' && isValidSemver(raw.minNativeVersion)
      ? normalizeSemver(raw.minNativeVersion)
      : version

  const publishedAt = typeof raw.publishedAt === 'string' ? raw.publishedAt.trim() : ''
  const rawReleaseUrl = typeof raw.releaseUrl === 'string' ? raw.releaseUrl.trim() : ''
  const releaseUrl = isAllowedUpdateUrl(rawReleaseUrl) ? rawReleaseUrl : ''

  let notesZh = ''
  let notesEn = ''
  if (typeof raw.notes === 'string') {
    notesZh = raw.notes.trim()
    notesEn = raw.notes.trim()
  } else if (isRecord(raw.notes)) {
    notesZh = typeof raw.notes['zh-CN'] === 'string' ? raw.notes['zh-CN'].trim() : ''
    notesEn = typeof raw.notes['en-US'] === 'string' ? raw.notes['en-US'].trim() : ''
  }

  let ota: RemoteOtaAsset | null = null
  if (isRecord(raw.ota)) {
    const otaFile = typeof raw.ota.file === 'string' ? raw.ota.file.trim() : 'ota-bundle.zip'
    const otaSha = typeof raw.ota.sha256 === 'string' ? raw.ota.sha256.trim().toLowerCase() : ''
    const otaSize =
      typeof raw.ota.size === 'number' && Number.isFinite(raw.ota.size) && raw.ota.size > 0
        ? raw.ota.size
        : 0
    const otaUrls = sanitizeUrlList(raw.ota.urls, baseUrl)
    if (SHA256_PATTERN.test(otaSha) && otaUrls.length > 0) {
      ota = {
        file: otaFile || 'ota-bundle.zip',
        sha256: otaSha,
        size: otaSize,
        urls: otaUrls,
      }
    }
  }

  const packages: Partial<Record<UpdatePlatform, RemotePackageAsset>> = {}
  if (isRecord(raw.packages)) {
    const platforms: UpdatePlatform[] = ['windows', 'macos', 'android', 'web']
    for (const key of platforms) {
      const parsed = parsePackageEntry(raw.packages[key], baseUrl)
      if (parsed) {
        packages[key] = parsed
      }
    }
  }

  return {
    version,
    minNativeVersion: rawMinNative,
    publishedAt,
    releaseUrl,
    notes: {
      'zh-CN': notesZh,
      'en-US': notesEn || notesZh,
    },
    ota,
    packages,
    source,
  }
}

function extractDigestSha256(digest: unknown): string {
  if (typeof digest !== 'string') {
    return ''
  }
  const trimmed = digest.trim()
  const prefix = 'sha256:'
  const hex = trimmed.toLowerCase().startsWith(prefix)
    ? trimmed.slice(prefix.length).toLowerCase()
    : trimmed.toLowerCase()
  return SHA256_PATTERN.test(hex) ? hex : ''
}

export function parseGithubReleaseToManifest(
  raw: unknown,
  endpoints: { cloudflareOrigin?: string; githubRepo?: string },
  source = 'github-release'
): RemoteUpdateManifest | null {
  if (!isRecord(raw) || raw.prerelease === true) {
    return null
  }
  const tagName = typeof raw.tag_name === 'string' ? raw.tag_name.trim() : ''
  if (!isValidSemver(tagName)) {
    return null
  }
  const version = normalizeSemver(tagName)
  const body = typeof raw.body === 'string' ? raw.body.trim() : ''
  const htmlUrl = typeof raw.html_url === 'string' && isAllowedUpdateUrl(raw.html_url) ? raw.html_url : ''
  const publishedAt = typeof raw.published_at === 'string' ? raw.published_at : ''
  const cfOrigin = (endpoints.cloudflareOrigin ?? '').trim().replace(/\/+$/, '')

  let ota: RemoteOtaAsset | null = null
  const packages: Partial<Record<UpdatePlatform, RemotePackageAsset>> = {}

  if (Array.isArray(raw.assets)) {
    for (const item of raw.assets) {
      if (!isRecord(item)) {
        continue
      }
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      const downloadUrl =
        typeof item.browser_download_url === 'string' ? item.browser_download_url.trim() : ''
      if (!name || !isAllowedUpdateUrl(downloadUrl)) {
        continue
      }
      const size = typeof item.size === 'number' && item.size > 0 ? item.size : 0
      const sha256 = extractDigestSha256(item.digest)
      const urls: string[] = []
      if (cfOrigin) {
        const proxyUrl = `${cfOrigin}/api/update/asset/${encodeURIComponent(tagName)}/${encodeURIComponent(name)}`
        if (isAllowedUpdateUrl(proxyUrl)) {
          urls.push(proxyUrl)
        }
      }
      if (!urls.includes(downloadUrl)) {
        urls.push(downloadUrl)
      }

      const lower = name.toLowerCase()
      if (lower === 'ota-bundle.zip') {
        if (sha256) {
          ota = { file: name, sha256, size, urls }
        }
      } else if (lower.endsWith('.exe')) {
        packages.windows = { file: name, sha256, size, urls }
      } else if (lower.endsWith('.apk')) {
        if (!packages.android || !lower.includes('debug')) {
          packages.android = { file: name, sha256, size, urls }
        }
      } else if (lower.endsWith('.dmg')) {
        packages.macos = { file: name, sha256, size, urls }
      } else if (lower.endsWith('-web.zip')) {
        packages.web = { file: name, sha256, size, urls }
      }
    }
  }

  // Note: A GitHub Release without update.json might include native shell changes,
  // so default its minNativeVersion to `version` unless merged with an update.json of the same version.
  return {
    version,
    minNativeVersion: version,
    publishedAt,
    releaseUrl: htmlUrl,
    notes: {
      'zh-CN': body,
      'en-US': body,
    },
    ota,
    packages,
    source,
  }
}

function mergeUrlLists(primary: string[], secondary: string[]): string[] {
  const merged = [...primary]
  for (const url of secondary) {
    if (!merged.includes(url)) {
      merged.push(url)
    }
  }
  return merged
}

export function mergeRemoteManifests(
  manifests: RemoteUpdateManifest[]
): RemoteUpdateManifest | null {
  if (manifests.length === 0) {
    return null
  }
  const sorted = [...manifests].sort((a, b) => {
    const cmp = compareSemver(b.version, a.version)
    if (cmp !== 0) {
      return cmp
    }
    // Prefer update.json sources over raw github-release so explicit minNativeVersion & OTA metadata win.
    const aIsRelease = a.source === 'github-release' ? 1 : 0
    const bIsRelease = b.source === 'github-release' ? 1 : 0
    return aIsRelease - bIsRelease
  })

  const top = sorted[0]
  const sameVersion = sorted.filter((item) => compareSemver(item.version, top.version) === 0)

  let minNativeVersion = top.minNativeVersion
  let publishedAt = top.publishedAt
  let releaseUrl = top.releaseUrl
  let notesZh = top.notes['zh-CN']
  let notesEn = top.notes['en-US']
  let ota = top.ota ? { ...top.ota, urls: [...top.ota.urls] } : null
  const packages: Partial<Record<UpdatePlatform, RemotePackageAsset>> = {}

  for (const key of ['windows', 'macos', 'android', 'web'] as const) {
    const basePkg = top.packages[key]
    if (basePkg) {
      packages[key] = { ...basePkg, urls: [...basePkg.urls] }
    }
  }

  for (let i = 1; i < sameVersion.length; i += 1) {
    const next = sameVersion[i]
    if (next.source !== 'github-release' && compareSemver(next.minNativeVersion, minNativeVersion) < 0) {
      minNativeVersion = next.minNativeVersion
    }
    if (!publishedAt && next.publishedAt) {
      publishedAt = next.publishedAt
    }
    if (!releaseUrl && next.releaseUrl) {
      releaseUrl = next.releaseUrl
    }
    if (!notesZh && next.notes['zh-CN']) {
      notesZh = next.notes['zh-CN']
    }
    if (!notesEn && next.notes['en-US']) {
      notesEn = next.notes['en-US']
    }
    if (!ota && next.ota) {
      ota = { ...next.ota, urls: [...next.ota.urls] }
    } else if (ota && next.ota && ota.sha256 === next.ota.sha256) {
      ota.urls = mergeUrlLists(ota.urls, next.ota.urls)
      if (!ota.size && next.ota.size) {
        ota.size = next.ota.size
      }
    }
    for (const key of ['windows', 'macos', 'android', 'web'] as const) {
      const candidate = next.packages[key]
      if (!candidate) {
        continue
      }
      const current = packages[key]
      if (!current) {
        packages[key] = { ...candidate, urls: [...candidate.urls] }
      } else {
        // If GitHub Release has exact asset filename/sha256/size, enrich the placeholder entry.
        if (!current.sha256 && candidate.sha256) {
          current.file = candidate.file
          current.sha256 = candidate.sha256
          current.urls = mergeUrlLists(candidate.urls, current.urls)
        } else {
          current.urls = mergeUrlLists(current.urls, candidate.urls)
        }
        if (!current.size && candidate.size) {
          current.size = candidate.size
        }
      }
    }
  }

  return {
    version: top.version,
    minNativeVersion,
    publishedAt,
    releaseUrl,
    notes: {
      'zh-CN': notesZh,
      'en-US': notesEn || notesZh,
    },
    ota,
    packages,
    source: top.source,
  }
}

export function decideUpdateAction(params: {
  platform: UpdatePlatform
  isHostedWeb: boolean
  bundleVersion: string
  nativeVersion: string
  manifest: RemoteUpdateManifest
}): UpdateDecision {
  const { platform, isHostedWeb, bundleVersion, nativeVersion, manifest } = params

  if (platform === 'web') {
    const newer = compareSemver(manifest.version, bundleVersion) > 0
    if (!newer) {
      return { hasUpdate: false, mode: 'none', canAlsoDownloadPackage: false }
    }
    if (isHostedWeb) {
      return { hasUpdate: true, mode: 'web-reload', canAlsoDownloadPackage: false }
    }
    return {
      hasUpdate: true,
      mode: 'package',
      canAlsoDownloadPackage: Boolean(manifest.packages.web),
    }
  }

  const needsFrontendUpdate = compareSemver(manifest.version, bundleVersion) > 0
  const needsNativeUpgrade = compareSemver(manifest.minNativeVersion, nativeVersion) > 0
  const hasNativePkg = Boolean(manifest.packages[platform])

  if (!needsFrontendUpdate && !needsNativeUpgrade) {
    return {
      hasUpdate: false,
      mode: 'none',
      canAlsoDownloadPackage:
        compareSemver(manifest.version, nativeVersion) > 0 && hasNativePkg,
    }
  }

  if (needsNativeUpgrade) {
    return {
      hasUpdate: true,
      mode: 'package',
      canAlsoDownloadPackage: hasNativePkg,
    }
  }

  if (manifest.ota && manifest.ota.sha256 && manifest.ota.urls.length > 0) {
    return {
      hasUpdate: true,
      mode: 'ota',
      canAlsoDownloadPackage: hasNativePkg,
    }
  }

  return {
    hasUpdate: true,
    mode: 'package',
    canAlsoDownloadPackage: hasNativePkg,
  }
}
