import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

export const DEFAULT_CLOUDFLARE_ORIGIN = 'https://deepseek-chat.cipherchat1.dpdns.org'
export const DEFAULT_PAGES_BASE = 'https://918822019.github.io/deepseek-chat'
export const DEFAULT_GITHUB_REPO = '918822019/deepseek-chat'
export const OTA_BUNDLE_FILE = 'ota-bundle.zip'
export const UPDATE_MANIFEST_FILE = 'update.json'

const trimSlash = (url) => url.trim().replace(/\/+$/, '')

export function resolveUpdateEndpoints(env = process.env) {
  const cloudflareOrigin = trimSlash(env.CHAT_UPDATE_PRIMARY_URL || DEFAULT_CLOUDFLARE_ORIGIN)
  const pagesBase = trimSlash(env.CHAT_UPDATE_SECONDARY_URL || DEFAULT_PAGES_BASE)
  const githubRepo = (env.CHAT_UPDATE_REPO || DEFAULT_GITHUB_REPO).trim().replace(/^\/+|\/+$/g, '')
  return { cloudflareOrigin, pagesBase, githubRepo }
}

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function findReleasePackage(releaseRoot, candidates) {
  if (!releaseRoot || !existsSync(releaseRoot)) return null
  for (const rel of candidates) {
    const full = path.join(releaseRoot, rel)
    if (existsSync(full) && statSync(full).isFile()) {
      const data = readFileSync(full)
      return {
        file: path.basename(full),
        fullPath: full,
        sha256: sha256Hex(data),
        size: data.byteLength,
      }
    }
  }
  return null
}

function makeAssetUrls({ cloudflareOrigin, githubRepo, tag, file }) {
  const encodedTag = encodeURIComponent(tag)
  const encodedFile = encodeURIComponent(file)
  const urls = []
  if (cloudflareOrigin) {
    urls.push(`${cloudflareOrigin}/api/update/asset/${encodedTag}/${encodedFile}`)
  }
  if (githubRepo) {
    urls.push(`https://github.com/${githubRepo}/releases/download/${encodedTag}/${encodedFile}`)
  }
  return urls
}

export function createUpdateManifest({
  pkg,
  releaseRoot,
  ota,
  publishedAt = new Date().toISOString(),
  env = process.env,
}) {
  const version = String(pkg.version || '0.0.0').trim()
  const minNativeVersion = String(pkg.minNativeVersion || version).trim()
  const tag = `v${version}`
  // 仅前端热更新时原生安装包不变：安装包沿用 packageVersion 对应的发布，避免下载链接指向不存在的文件
  const packageVersion = String(pkg.packageVersion || version).trim()
  const packageTag = `v${packageVersion}`
  const { cloudflareOrigin, pagesBase, githubRepo } = resolveUpdateEndpoints(env)

  const notesZh = (
    env.CHAT_UPDATE_NOTES_ZH ||
    pkg.releaseNotes?.['zh-CN'] ||
    pkg.releaseNotes?.zh ||
    ''
  ).trim()
  const notesEn = (
    env.CHAT_UPDATE_NOTES_EN ||
    pkg.releaseNotes?.['en-US'] ||
    pkg.releaseNotes?.en ||
    ''
  ).trim()

  const defaults = {
    windows: {
      defaultFile: `Desktop-Workspace-${packageVersion}-x64-setup.exe`,
      candidates: [`windows/Desktop-Workspace-${packageVersion}-x64-setup.exe`],
    },
    android: {
      defaultFile: `DeepSeek-Chat-${packageVersion}-debug.apk`,
      candidates: [
        `android/DeepSeek-Chat-${packageVersion}.apk`,
        `android/DeepSeek-Chat-${packageVersion}-release.apk`,
        `android/DeepSeek-Chat-${packageVersion}-debug.apk`,
      ],
    },
    macos: {
      defaultFile: `Desktop-Workspace-${packageVersion}-macos-arm64.dmg`,
      candidates: [`macos/Desktop-Workspace-${packageVersion}-macos-arm64.dmg`],
    },
    web: {
      defaultFile: `DeepSeek-Chat-${packageVersion}-web.zip`,
      candidates: [`DeepSeek-Chat-${packageVersion}-web.zip`],
    },
  }

  const packages = {}
  const checksumEntries = []

  for (const [platform, spec] of Object.entries(defaults)) {
    const found = findReleasePackage(releaseRoot, spec.candidates)
    const file = found ? found.file : spec.defaultFile
    if (found) {
      checksumEntries.push({ file: found.file, sha256: found.sha256, size: found.size })
    }
    packages[platform] = {
      file,
      sha256: found ? found.sha256 : '',
      size: found ? found.size : 0,
      urls: makeAssetUrls({ cloudflareOrigin, githubRepo, tag: packageTag, file }),
    }
  }

  const otaUrls = []
  const query = `?v=${encodeURIComponent(version)}`
  if (cloudflareOrigin) otaUrls.push(`${cloudflareOrigin}/${OTA_BUNDLE_FILE}${query}`)
  if (pagesBase) otaUrls.push(`${pagesBase}/${OTA_BUNDLE_FILE}${query}`)

  const manifest = {
    schemaVersion: 1,
    version,
    minNativeVersion,
    publishedAt,
    releaseUrl: githubRepo ? `https://github.com/${githubRepo}/releases/tag/${tag}` : '',
    notes: {
      'zh-CN': notesZh,
      'en-US': notesEn,
    },
    ota: ota
      ? {
          file: OTA_BUNDLE_FILE,
          sha256: ota.sha256,
          size: ota.size,
          urls: otaUrls,
        }
      : null,
    packages,
  }

  return { manifest, checksumEntries }
}
