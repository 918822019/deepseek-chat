import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rspack } from '@rspack/core'
import { handleUpdateWorker, isUpdateWorkerPath } from '../../proxy/update-worker.mjs'
import { createUpdateManifest, sha256Hex } from '../../scripts/update-manifest.mjs'

const coreSource = readFileSync(new URL('../../src/services/appUpdateCore.ts', import.meta.url), 'utf8')
const transpiled = rspack.experiments.swc.transformSync(coreSource, {
  jsc: {
    parser: { syntax: 'typescript' },
    target: 'es2022',
  },
}).code
const coreModuleUrl = `data:text/javascript;base64,${Buffer.from(transpiled, 'utf8').toString('base64')}`
const {
  compareSemver,
  decideUpdateAction,
  isAllowedUpdateUrl,
  mergeRemoteManifests,
  parseGithubReleaseToManifest,
  parseUpdateManifest,
} = await import(coreModuleUrl)

const SAMPLE_SHA = 'a'.repeat(64)
const PKG_SHA = 'b'.repeat(64)

// 1. SemVer comparison
assert.equal(compareSemver('0.7.8', 'v0.7.8'), 0)
assert.equal(compareSemver('0.7.9', '0.7.8'), 1)
assert.equal(compareSemver('0.7.8', '0.8.0'), -1)
assert.equal(compareSemver('0.8.0', '0.8.0-beta.1'), 1)
assert.equal(compareSemver('0.8.0-beta.2', '0.8.0-beta.1'), 1)

// 2. URL allowlist checks
assert.equal(isAllowedUpdateUrl('https://deepseek-chat.cipherchat1.dpdns.org/update.json'), true)
assert.equal(isAllowedUpdateUrl('http://127.0.0.1:8080/update.json'), true)
assert.equal(isAllowedUpdateUrl('http://evil.example.com/update.json'), false)
assert.equal(isAllowedUpdateUrl('https://user:pass@example.com/update.json'), false)
assert.equal(isAllowedUpdateUrl('javascript:alert(1)'), false)

// 3. Manifest parsing & merging with GitHub Release
const cfManifest = parseUpdateManifest(
  {
    version: '0.7.9',
    minNativeVersion: '0.7.8',
    publishedAt: '2026-12-13T08:00:00Z',
    notes: { 'zh-CN': '新增远程热更新支持' },
    ota: {
      file: 'ota-bundle.zip',
      sha256: SAMPLE_SHA,
      size: 2048000,
      urls: [
        'https://deepseek-chat.cipherchat1.dpdns.org/ota-bundle.zip?v=0.7.9',
        'http://insecure.example.com/ota-bundle.zip',
      ],
    },
    packages: {
      windows: {
        file: 'Desktop-Workspace-0.7.9-x64-setup.exe',
        sha256: '',
        size: 0,
        urls: [
          'https://deepseek-chat.cipherchat1.dpdns.org/api/update/asset/v0.7.9/Desktop-Workspace-0.7.9-x64-setup.exe',
        ],
      },
    },
  },
  'cloudflare'
)

assert.ok(cfManifest)
assert.deepEqual(cfManifest.ota?.urls, [
  'https://deepseek-chat.cipherchat1.dpdns.org/ota-bundle.zip?v=0.7.9',
])

const ghRelease = parseGithubReleaseToManifest(
  {
    tag_name: 'v0.7.9',
    prerelease: false,
    html_url: 'https://github.com/918822019/deepseek-chat/releases/tag/v0.7.9',
    body: 'GitHub release notes',
    assets: [
      {
        name: 'Desktop-Workspace-0.7.9-x64-setup.exe',
        size: 6500000,
        digest: `sha256:${PKG_SHA}`,
        browser_download_url:
          'https://github.com/918822019/deepseek-chat/releases/download/v0.7.9/Desktop-Workspace-0.7.9-x64-setup.exe',
      },
    ],
  },
  {
    cloudflareOrigin: 'https://deepseek-chat.cipherchat1.dpdns.org',
    githubRepo: '918822019/deepseek-chat',
  }
)

assert.ok(ghRelease)
assert.equal(ghRelease.packages.windows?.sha256, PKG_SHA)
assert.equal(
  ghRelease.packages.windows?.urls[0],
  'https://deepseek-chat.cipherchat1.dpdns.org/api/update/asset/v0.7.9/Desktop-Workspace-0.7.9-x64-setup.exe'
)

const merged = mergeRemoteManifests([ghRelease, cfManifest])
assert.ok(merged)
assert.equal(merged.version, '0.7.9')
assert.equal(merged.minNativeVersion, '0.7.8')
assert.equal(merged.notes['zh-CN'], '新增远程热更新支持')
assert.equal(merged.ota?.sha256, SAMPLE_SHA)
assert.equal(merged.packages.windows?.sha256, PKG_SHA)
assert.equal(merged.packages.windows?.size, 6500000)

// 4. Platform update decisions (OTA vs full package vs web reload)
const otaDecision = decideUpdateAction({
  platform: 'windows',
  isHostedWeb: false,
  bundleVersion: '0.7.8',
  nativeVersion: '0.7.8',
  manifest: merged,
})
assert.deepEqual(otaDecision, {
  hasUpdate: true,
  mode: 'ota',
  canAlsoDownloadPackage: true,
})

const nativeRequiredDecision = decideUpdateAction({
  platform: 'android',
  isHostedWeb: false,
  bundleVersion: '0.7.8',
  nativeVersion: '0.7.7',
  manifest: merged,
})
assert.equal(nativeRequiredDecision.hasUpdate, true)
assert.equal(nativeRequiredDecision.mode, 'package')

const webReloadDecision = decideUpdateAction({
  platform: 'web',
  isHostedWeb: true,
  bundleVersion: '0.7.8',
  nativeVersion: '0.7.8',
  manifest: merged,
})
assert.deepEqual(webReloadDecision, {
  hasUpdate: true,
  mode: 'web-reload',
  canAlsoDownloadPackage: false,
})

const upToDateDecision = decideUpdateAction({
  platform: 'macos',
  isHostedWeb: false,
  bundleVersion: '0.7.9',
  nativeVersion: '0.7.8',
  manifest: merged,
})
assert.equal(upToDateDecision.hasUpdate, false)
assert.equal(upToDateDecision.mode, 'none')

// 5. Cloudflare Worker update routes & security checks
assert.equal(isUpdateWorkerPath('/update.json'), true)
assert.equal(isUpdateWorkerPath('/ota-bundle.zip'), true)
assert.equal(isUpdateWorkerPath('/api/update/asset/v0.7.9/app.apk'), true)
assert.equal(isUpdateWorkerPath('/api/publish'), false)

const mockAssets = {
  async fetch(req) {
    const u = new URL(req.url)
    assert.equal(u.search, '')
    if (u.pathname === '/update.json') {
      return new Response('{"version":"0.7.9"}', { status: 200 })
    }
    return new Response('PK\x03\x04', { status: 200 })
  },
}

const manifestRes = await handleUpdateWorker(
  new Request('https://deepseek-chat.cipherchat1.dpdns.org/update.json?_t=123'),
  { ASSETS: mockAssets }
)
assert.equal(manifestRes.status, 200)
assert.equal(manifestRes.headers.get('Access-Control-Allow-Origin'), '*')
assert.equal(manifestRes.headers.get('Cache-Control'), 'no-store, max-age=0')

const blockedTraversal = await handleUpdateWorker(
  new Request('https://deepseek-chat.cipherchat1.dpdns.org/api/update/asset/v0.7.9/..%2Fsecret.exe'),
  { ASSETS: mockAssets }
)
assert.equal(blockedTraversal.status, 400)

const blockedExt = await handleUpdateWorker(
  new Request('https://deepseek-chat.cipherchat1.dpdns.org/api/update/asset/v0.7.9/index.html'),
  { ASSETS: mockAssets }
)
assert.equal(blockedExt.status, 400)

// 6. Build manifest generator
const generated = createUpdateManifest({
  pkg: { version: '0.7.9', minNativeVersion: '0.7.8' },
  releaseRoot: '',
  ota: { sha256: sha256Hex(Buffer.from('test-ota')), size: 8 },
})
assert.equal(generated.manifest.version, '0.7.9')
assert.equal(generated.manifest.minNativeVersion, '0.7.8')
assert.equal(generated.manifest.ota.urls.length, 2)

console.log('PASS remote update core, dual-source merge, decisions, and worker security tests')
