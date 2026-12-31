import { modelManifest, wasmManifest } from '@/generated/model-manifest'
import { loadCachedModelBytes } from '../onnx/modelCache'
import { models, type VisionMethod } from './catalog'
import type { Resources } from './protocol'

const { mpJs, mpWasm } = wasmManifest

export function versionOf(name: VisionMethod) {
  return ['1.5.0', mpJs.version, mpWasm.version, modelManifest[models[name]].version]
}

// 下载、校验都在宿主完成，Worker 不接收外部 URL。Blob 可在 GPU 降级时再次使用。
export async function loadResources(
  name: VisionMethod,
  signal: AbortSignal,
  progress: (ratio: number) => void,
): Promise<Resources> {
  const modelId = models[name]
  const entry = modelManifest[modelId]
  const total = entry.size + mpJs.size + mpWasm.size
  const loaded = new Map<string, number>()
  const controller = new AbortController()
  const active = AbortSignal.any([signal, controller.signal])
  async function read(id: string, asset: typeof entry | typeof mpJs | typeof mpWasm, type: string) {
    const update = (bytes: number) => {
      loaded.set(id, bytes)
      progress([...loaded.values()].reduce((a, b) => a + b, 0) / total)
    }
    const bytes = await loadCachedModelBytes(
      {
        modelId: id,
        version: asset.version,
        sha256: asset.sha256,
        chunks: 'chunks' in asset ? asset.chunks : [asset],
      },
      { signal: active, onProgress: (info) => update(info.loadedBytes ?? 0) },
    )
    active.throwIfAborted()
    update(bytes.byteLength)
    return new Blob([bytes], { type })
  }
  try {
    const [model, loader, wasm] = await Promise.all([
      read(modelId, entry, 'application/octet-stream'),
      read('mp-js', mpJs, 'text/javascript'),
      read('mp-wasm', mpWasm, 'application/wasm'),
    ])
    return { model, loader, wasm }
  } catch (error) {
    // 一项下载失败就停止另外两项。成功时保留正常的后台旧版本清理。
    controller.abort(error)
    throw error
  }
}
