import { fileURLToPath, URL } from 'node:url'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'

import {
  defaultClientConditions,
  defineConfig,
  normalizePath,
  type Plugin,
  type ViteDevServer,
  type PreviewServer,
} from 'vite'
import { modelManifest, wasmManifest } from './src/generated/model-manifest'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'
import removeConsole from 'vite-plugin-remove-console'

function getNodeModulePackageName(id: string): string | null {
  const normalizedId = id.replaceAll('\\', '/')
  const nodeModulesMarker = '/node_modules/'
  const markerIndex = normalizedId.lastIndexOf(nodeModulesMarker)
  if (markerIndex === -1) return null

  const packagePath = normalizedId.slice(markerIndex + nodeModulesMarker.length)
  const [firstSegment, secondSegment] = packagePath.split('/')
  if (!firstSegment) return null
  if (firstSegment.startsWith('@')) {
    return secondSegment ? `${firstSegment}/${secondSegment}` : null
  }
  return firstSegment
}

function isPackage(packageName: string, names: readonly string[]): boolean {
  return names.some((name) => packageName === name || packageName.startsWith(`${name}/`))
}

// 开发服务器默认会改写 .mjs 并追加 sourcemap，破坏运行库的内容摘要。
// 只透传清单指定的外置模块，保持本地和发布资源逐字节一致。
function serveLocalModules(): Plugin {
  const manifestId = normalizePath(
    fileURLToPath(new URL('./src/generated/model-manifest.ts', import.meta.url)),
  )
  const localManifest = new URL('./.model-assets/manifests/models/latest.json', import.meta.url)
  let localModule: string | undefined
  const paths = [wasmManifest.ortMjs, wasmManifest.mpJs].map(
    (entry) => '/.model-assets/' + entry.path,
  )
  return {
    name: 'serve-local-modules',
    apply: 'serve',
    async configResolved() {
      // 仅替换 resolveAssetUrl 从本地加载的主体模型和 ORT，保留线上资源版本。
      if (
        !existsSync(localManifest) ||
        !existsSync(new URL('./.model-assets/models/tgtrack-s224', import.meta.url))
      )
        return
      const { models, wasm, schemaVersion } = JSON.parse(await readFile(localManifest, 'utf8'))
      if (schemaVersion !== 1 || !models?.['tgtrack-s224'] || !wasm?.ort || !wasm.ortMjs) return
      const local = Object.fromEntries(
        Object.entries(models).filter(([id]) => /^(mask-|sam2\.|tgtrack-)/.test(id)),
      )
      paths.push('/.model-assets/' + wasm.ortMjs.path)
      const runtime = { ...wasmManifest, ort: wasm.ort, ortMjs: wasm.ortMjs }
      localModule = `export const modelManifest = ${JSON.stringify({ ...modelManifest, ...local })}
export const wasmManifest = ${JSON.stringify(runtime)}`
    },
    load(id) {
      if (id === manifestId) return localModule
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split('?')[0]
        if (!path || !paths.includes(path)) return next()
        readFile(new URL('.' + path, import.meta.url)).then((bytes) => {
          response.setHeader('Content-Type', 'text/javascript')
          response.end(bytes)
        }, next)
      })
    },
  }
}

// 生产环境由 Pages 的 public/_headers 设置相同策略。宿主验证下载内容后才传入 Worker。
function mediaPipeHeaders(): Plugin {
  function headers(server: ViteDevServer | PreviewServer) {
    server.middlewares.use((request, response, next) => {
      const path = request.url?.split('?')[0]
      if (
        path === '/src/core/agent/ptc/ai/mediapipe/mediapipe.worker.ts' ||
        path?.startsWith('/assets/mediapipe.worker-')
      )
        response.setHeader('Content-Security-Policy', "connect-src 'self' blob:")
      next()
    })
  }
  return { name: 'mediapipe-headers', configureServer: headers, configurePreviewServer: headers }
}

function excludeR2HostedModelChunks() {
  return {
    name: 'exclude-r2-hosted-model-chunks',
    apply: 'build' as const,
    async closeBundle() {
      // 模型分片由 VITE_ASSET_BASE_URL 指向的 R2 发布，不应重复进入 Pages 部署包。
      await rm(fileURLToPath(new URL('./dist/model-chunks', import.meta.url)), {
        recursive: true,
        force: true,
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  define: {
    'import.meta.env.LOCAL_MEDIAPIPE_MODELS': [
      wasmManifest.mpJs,
      wasmManifest.mpWasm,
      ...Object.entries(modelManifest).flatMap(([id, entry]) =>
        id.startsWith('mp-') ? [...entry.chunks] : [],
      ),
    ].every((entry) => existsSync(new URL('./.model-assets/' + entry.path, import.meta.url))),
    'import.meta.env.LOCAL_TRACKING_MODELS': existsSync(
      fileURLToPath(new URL('./.model-assets/models/tgtrack-s224', import.meta.url)),
    ),
    'import.meta.env.VITE_AGENT_LOG_BUILD': JSON.stringify(
      process.env.CF_PAGES_COMMIT_SHA || process.env.AGENT_LOG_BUILD || new Date().toISOString(),
    ),
  },
  plugins: [
    vue(),
    vueDevTools(),
    removeConsole(), // 移除所有console打印
    serveLocalModules(),
    mediaPipeHeaders(),
    excludeR2HostedModelChunks(),
  ],
  resolve: {
    // Use ONNX Runtime's external-Wasm build. The Wasm binary is published to R2 by
    // assets:prepare/assets:publish and must not be copied into the Pages artifact.
    // Preserve browser resolution for QuickJS's synchronous Wasm loader.
    conditions: ['onnxruntime-web-use-extern-wasm', ...defaultClientConditions],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  // QuickJS Asyncify 在 PTC Worker 内按需加载 FFI 和 Wasm。
  worker: { format: 'es' },
  build: {
    minify: 'terser', // 使用terser进行代码压缩
    terserOptions: {
      compress: {
        drop_console: true, // 移除console
        drop_debugger: true, // 移除debugger
      },
    },
    chunkSizeWarningLimit: 1000, // 提高chunk大小警告限制到1000KB
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          const packageName = getNodeModulePackageName(id)
          if (!packageName) return

          if (isPackage(packageName, ['vue', '@vue', 'pinia', 'vue-router'])) {
            return 'vue-vendor'
          }
          if (
            isPackage(packageName, [
              'naive-ui',
              '@css-render',
              'async-validator',
              'css-render',
              'evtd',
              'seemly',
              'treemate',
              'vdirs',
              'vooks',
              'vueuc',
            ])
          ) {
            return 'ui-vendor'
          }
          if (isPackage(packageName, ['mediabunny', '@mediabunny'])) {
            return 'media-vendor'
          }
          if (isPackage(packageName, ['markdown-it', 'github-markdown-css'])) {
            return 'markdown-vendor'
          }
          if (isPackage(packageName, ['lodash', 'lodash-es', 'axios', 'dexie'])) {
            return 'utils-vendor'
          }
          if (isPackage(packageName, ['vue-i18n'])) {
            return 'i18n-vendor'
          }
          if (isPackage(packageName, ['remixicon', '@remixicon'])) {
            return 'icon-vendor'
          }
          if (isPackage(packageName, ['@imengyu'])) {
            return 'context-vendor'
          }
          if (isPackage(packageName, ['nanoid', 'p-limit'])) {
            return 'misc-vendor'
          }
        },
      },
    },
  },
  optimizeDeps: {
    include: [
      '@mediapipe/tasks-vision',
      '@jitl/quickjs-wasmfile-release-asyncify',
      '@techstark/opencv-js',
      'numpy-ts/core',
    ],
    // 这些包用 import.meta.url 定位同目录 wasm，预打包会破坏相对路径。
    exclude: ['worker_threads', 'harfbuzzjs', '@playcanvas/msdfgen-wasm'],
  },
})
