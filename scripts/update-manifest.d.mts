export const DEFAULT_CLOUDFLARE_ORIGIN: string
export const DEFAULT_PAGES_BASE: string
export const DEFAULT_GITHUB_REPO: string
export const OTA_BUNDLE_FILE: string
export const UPDATE_MANIFEST_FILE: string

export function resolveUpdateEndpoints(env?: NodeJS.ProcessEnv): {
  cloudflareOrigin: string
  pagesBase: string
  githubRepo: string
}

export function sha256Hex(buffer: Uint8Array): string

export function createUpdateManifest(options: {
  pkg: {
    version: string
    minNativeVersion?: string
    releaseNotes?: Record<string, string>
  }
  releaseRoot?: string
  ota: { sha256: string; size: number } | null
  publishedAt?: string
  env?: NodeJS.ProcessEnv
}): {
  manifest: Record<string, unknown>
  checksumEntries: { file: string; sha256: string; size: number }[]
}
