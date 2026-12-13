import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { rspack, type Compilation, type Compiler, type Configuration } from '@rspack/core'
import { serveExamPapers } from './proxy/exam-papers.mjs'
import { serveExamQuestions } from './proxy/exam-questions.mjs'
import { serveLocalPublish } from './proxy/history/publish-local.mjs'
import { serveZlibrary } from './proxy/zlibrary.mjs'
import {
  createUpdateManifest,
  resolveUpdateEndpoints,
  UPDATE_MANIFEST_FILE,
} from './scripts/update-manifest.mjs'

const dev = process.env.NODE_ENV !== 'production'
const targets = ['chrome >= 105', 'edge >= 105', 'safari >= 16', 'firefox >= 110']
const DEFAULT_HISTORY_BASE_URL =
  'https://deepseek-history.cipherchat1.dpdns.org/deepseek-history/v1'
const root = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string
  minNativeVersion?: string
  releaseNotes?: Record<string, string>
}
const { version } = pkg
const minNativeVersion = pkg.minNativeVersion ?? version
const updateEndpoints = resolveUpdateEndpoints(process.env)

const cssLoader = {
  loader: 'builtin:lightningcss-loader',
  options: { targets },
}

type ConfigOptions = {
  /** 公开 API 的地址，注入为 __API_ORIGIN__ */
  apiOrigin?: string
  /** 当前构建提供的 NVIDIA 转发地址 */
  nvidiaRelayBaseUrl?: string
  /** 开发服务器配置，支持本地接口代理 */
  devServer?: Configuration['devServer']
}

/** 创建构建配置，支持自定义 API 地址和开发服务器选项 */
export const createConfig = ({
  apiOrigin = 'https://api.deepseek.com',
  nvidiaRelayBaseUrl = '/proxy/nvidia/v1',
  devServer,
}: ConfigOptions = {}): Configuration => ({
  mode: dev ? 'development' : 'production',
  entry: './src/main.tsx',
  output: {
    path: path.resolve(root, 'dist'),
    // 运行时按当前脚本地址推导资源路径，file:// 下异步 chunk、字体都按相对位置加载
    publicPath: 'auto',
    filename: 'static/js/[name].[contenthash:8].js',
    chunkFilename: 'static/js/async/[name].[contenthash:8].js',
    cssFilename: 'static/css/[name].[contenthash:8].css',
    cssChunkFilename: 'static/css/async/[name].[contenthash:8].css',
    assetModuleFilename: 'static/media/[name].[contenthash:8][ext]',
    clean: true,
  },
  devtool: dev ? 'cheap-module-source-map' : false,
  // 开发模式预编译异步模块，保持首次加载代码高亮和公式时的页面状态
  lazyCompilation: false,
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    // 将 .js 导入路径解析到同名 .ts、.tsx 或 .js 文件
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  },
  module: {
    // CSS Modules 使用默认导出：`import styles from './x.module.css'`
    parser: { 'css/module': { namedExports: false } },
    generator: { 'css/module': { localIdentName: '[local]-[hash:6]' } },
    rules: [
      { test: /\.module\.css$/, type: 'css/module', use: [cssLoader] },
      { test: /\.css$/, exclude: /\.module\.css$/, type: 'css', use: [cssLoader] },
      {
        test: /\.(j|t)sx?$/,
        exclude: /[\\/]node_modules[\\/]/,
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic', development: dev } },
            externalHelpers: true,
          },
          env: { targets },
        },
        type: 'javascript/auto',
      },
      { test: /\.(woff2?|ttf)$/, type: 'asset/resource' },
      {
        test: /ort-wasm-simd-threaded\.asyncify\.wasm$/,
        type: 'asset/resource',
        generator: { emit: false },
      },
    ],
  },
  plugins: [
    // 经典 defer 脚本支持 file:// 页面的资源加载
    new rspack.HtmlRspackPlugin({
      template: './src/index.html',
      scriptLoading: 'defer',
      meta: {
        'application-version': version,
        'min-native-version': minNativeVersion,
      },
    }),
    new rspack.DefinePlugin({
      __API_ORIGIN__: JSON.stringify(apiOrigin),
      __NVIDIA_RELAY_BASE_URL__: JSON.stringify(nvidiaRelayBaseUrl),
      __HISTORY_BASE_URL__: JSON.stringify(
        process.env.CHAT_HISTORY_BASE_URL?.trim().replace(/\/+$/, '') || DEFAULT_HISTORY_BASE_URL
      ),
      __UPDATE_PRIMARY_ORIGIN__: JSON.stringify(updateEndpoints.cloudflareOrigin),
      __UPDATE_SECONDARY_BASE__: JSON.stringify(updateEndpoints.pagesBase),
      __UPDATE_GITHUB_REPO__: JSON.stringify(updateEndpoints.githubRepo),
    }),
    {
      name: 'emit-update-manifest',
      apply(compiler: Compiler) {
        compiler.hooks.thisCompilation.tap('emit-update-manifest', (compilation: Compilation) => {
          compilation.hooks.processAssets.tap(
            {
              name: 'emit-update-manifest',
              stage: rspack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
            },
            () => {
              const { manifest } = createUpdateManifest({
                pkg,
                releaseRoot: path.resolve(root, 'release'),
                ota: null,
              })
              compilation.emitAsset(
                UPDATE_MANIFEST_FILE,
                new rspack.sources.RawSource(JSON.stringify(manifest, null, 2) + '\n')
              )
            }
          )
        })
      },
    },
    new rspack.CopyRspackPlugin({
      patterns: [
        { from: path.resolve(root, 'LICENSE'), to: 'LICENSE', toType: 'file' },
        { from: path.resolve(root, 'resources/civil-service'), to: 'civil-service' },
        {
          from: path.resolve(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs'),
          to: 'pdfjs/pdf.worker.js',
          toType: 'file',
        },
        ...[
          'jbig2_nowasm_fallback.js',
          'openjpeg_nowasm_fallback.js',
          'LICENSE_JBIG2',
          'LICENSE_OPENJPEG',
          'LICENSE_PDFJS_JBIG2',
          'LICENSE_PDFJS_OPENJPEG',
        ].map((name) => ({
          from: path.resolve(root, 'node_modules/pdfjs-dist/wasm', name),
          to: 'pdfjs/wasm/' + name,
        })),
        ...['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'].map((name) => ({
          from: path.resolve(root, 'node_modules/onnxruntime-web/dist', name),
          to: 'ort/' + name,
          toType: 'file' as const,
        })),
        ...['cmaps', 'standard_fonts', 'LICENSE'].map((name) => ({
          from: path.resolve(root, 'node_modules/pdfjs-dist', name),
          to: 'pdfjs/' + name,
        })),
      ],
    }),
  ],
  performance: { hints: false },
  devServer: {
    port: 8090,
    headers: { 'X-Exam-Paper-Api': '1', 'X-Chat-Demo-Web': '1' },
    setupMiddlewares(middlewares) {
      middlewares.unshift({
        name: 'exam-paper-directory',
        middleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
          const url = new URL(req.url ?? '/', 'http://localhost')
          if (url.pathname === '/update.json') {
            const { manifest } = createUpdateManifest({
              pkg,
              releaseRoot: path.resolve(root, 'release'),
              ota: null,
            })
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            })
            res.end(JSON.stringify(manifest, null, 2))
          } else if (url.pathname === '/api/civil-service/shiye') {
            void serveExamQuestions(req, res, url)
          } else if (url.pathname === '/api/civil-service/papers') {
            serveExamPapers(req, res, url)
          } else if (url.pathname.startsWith('/api/zlibrary/')) {
            void serveZlibrary(req, res, url)
          } else if (
            url.pathname === '/api/publish' ||
            url.pathname.startsWith('/api/publish/') ||
            url.pathname.startsWith('/p/')
          ) {
            void serveLocalPublish(req, res, url)
          } else {
            next()
          }
        },
      })
      return middlewares
    },
    // 选择 NVIDIA NIM 的转发方式时，开发服务器可提供本地转发。
    proxy: [
      {
        context: ['/proxy/nvidia/v1/document/parse'],
        target: 'https://ai.api.nvidia.com',
        changeOrigin: true,
        pathRewrite: {
          '^/proxy/nvidia/v1/document/parse': '/v1/retrieval/nvidia/nemotron-3.5-parse/parse',
        },
      },
      {
        context: ['/proxy/nvidia'],
        target: 'https://integrate.api.nvidia.com',
        changeOrigin: true,
        pathRewrite: { '^/proxy/nvidia': '' },
      },
    ],
    ...devServer,
  },
})

// eslint-disable-next-line import/no-default-export
export default defineConfig((env) =>
  createConfig({
    nvidiaRelayBaseUrl:
      process.env.CHAT_NVIDIA_BASE_URL?.trim() ||
      (env.platform === 'android' ? 'https://deepseek-nim.cipherchat1.dpdns.org/v1' : undefined),
  })
)
