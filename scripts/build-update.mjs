import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import {
  createUpdateManifest,
  OTA_BUNDLE_FILE,
  sha256Hex,
  UPDATE_MANIFEST_FILE,
} from './update-manifest.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const distDir = path.join(root, 'dist')
const releaseDir = path.join(root, 'release')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const manifestOnly = process.argv.includes('--manifest-only')

if (!existsSync(path.join(distDir, 'index.html'))) {
  throw new Error('Missing dist/index.html. Build the frontend first with pnpm build.')
}

let ota = null
if (!manifestOnly) {
  const entries = readdirSync(distDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const fullPath = path.join(entry.parentPath, entry.name)
      const rel = path.relative(distDir, fullPath).split(path.sep).join('/')
      return { rel, fullPath }
    })
    .filter(({ rel }) => rel !== OTA_BUNDLE_FILE && rel !== UPDATE_MANIFEST_FILE)
    .sort((a, b) => a.rel.localeCompare(b.rel))

  const zipInput = Object.fromEntries(
    entries.map(({ rel, fullPath }) => [rel, readFileSync(fullPath)])
  )
  const zipped = Buffer.from(zipSync(zipInput, { level: 6 }))
  const otaPath = path.join(distDir, OTA_BUNDLE_FILE)
  writeFileSync(otaPath, zipped)
  ota = {
    sha256: sha256Hex(zipped),
    size: zipped.byteLength,
  }
}

const { manifest, checksumEntries } = createUpdateManifest({
  pkg,
  releaseRoot: releaseDir,
  ota,
})

const manifestPath = path.join(distDir, UPDATE_MANIFEST_FILE)
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')

if (ota || checksumEntries.length > 0) {
  mkdirSync(releaseDir, { recursive: true })
  const lines = []
  if (ota) {
    lines.push(`${ota.sha256}  ${OTA_BUNDLE_FILE}`)
  }
  for (const item of checksumEntries) {
    lines.push(`${item.sha256}  ${item.file}`)
  }
  writeFileSync(path.join(releaseDir, 'SHA256SUMS.txt'), lines.join('\n') + '\n', 'utf8')
}

console.log(
  `Generated ${manifestPath}` +
    (ota ? ` and ${OTA_BUNDLE_FILE} (${(ota.size / 1024).toFixed(1)} KB, sha256=${ota.sha256.slice(0, 12)}…)` : '')
)
