import type { OnnxModelConfig, OnnxModelLoadOptions, OnnxModelLoadProgress } from './types'
import { resolveAssetUrl } from '@/config/runtimeConfig'
import { abortable } from '@/core/utils/abortable'

// 只负责按版本加载字节，ONNX 和 MediaPipe 共用同一份不可变资源清单。
type ModelBytesConfig = Pick<OnnxModelConfig, 'modelId' | 'version' | 'sha256' | 'chunks' | 'cache'>

const MODEL_CACHE_NAME = 'lightcut-onnx-models-v1'
const MODEL_CACHE_PREFIX = '/__onnx_model_cache__'
const MODEL_CHUNK_RETRY_COUNT = 3

function getPublicUrl(path: string): string {
  return resolveAssetUrl(path)
}

function getCacheKey(config: Pick<OnnxModelConfig, 'modelId' | 'version'>): string {
  return `${MODEL_CACHE_PREFIX}/${config.modelId}/${config.version}`
}

function isModelCacheEnabled(config: ModelBytesConfig): boolean {
  return config.cache?.enabled !== false
}

function canUseCacheStorage(): boolean {
  return typeof caches !== 'undefined'
}

function getRuntimeOrigin(): string {
  return globalThis.location?.origin ?? 'http://localhost'
}

function reportProgress(
  options: OnnxModelLoadOptions | undefined,
  progress: OnnxModelLoadProgress,
): void {
  options?.signal?.throwIfAborted()
  options?.onProgress?.(progress)
  options?.signal?.throwIfAborted()
}

async function fetchChunkResponse(chunkPath: string, signal?: AbortSignal): Promise<Response> {
  signal?.throwIfAborted()
  const response = await fetch(getPublicUrl(chunkPath), { signal })
  if (!response.ok) {
    throw new Error(`模型分片下载失败: ${chunkPath} ${response.status}`)
  }
  return response
}

async function pruneOldModelVersions(
  cache: Cache,
  config: ModelBytesConfig,
  signal?: AbortSignal,
): Promise<void> {
  try {
    signal?.throwIfAborted()
    const keys = await abortable(cache.keys(), signal)
    signal?.throwIfAborted()

    await Promise.all(
      keys
        .filter((request) => request.url.includes(`${MODEL_CACHE_PREFIX}/${config.modelId}/`))
        .filter((request) => request.url !== new URL(getCacheKey(config), getRuntimeOrigin()).href)
        .map((request) => cache.delete(request)),
    )
  } catch {
    // Old cache cleanup is best-effort and should not block inference.
  }
}

async function readChunkResponseAsUint8Array(
  response: Response,
  chunkIndex: number,
  chunkProgress: number[],
  totalBytes: number,
  options?: OnnxModelLoadOptions,
): Promise<Uint8Array<ArrayBuffer>> {
  const signal = options?.signal
  signal?.throwIfAborted()
  const reader = response.body?.getReader()

  if (!reader) {
    const arrayBuffer = await abortable(response.arrayBuffer(), signal)
    chunkProgress[chunkIndex] = arrayBuffer.byteLength
    reportProgress(options, {
      stage: 'downloading-model',
      loadedBytes: chunkProgress.reduce((sum, value) => sum + value, 0),
      totalBytes,
      progress:
        totalBytes > 0
          ? chunkProgress.reduce((sum, value) => sum + value, 0) / totalBytes
          : undefined,
    })
    return new Uint8Array(arrayBuffer)
  }

  const chunks: Uint8Array[] = []
  let chunkLoadedBytes = 0

  try {
    while (true) {
      const { done, value } = await abortable(reader.read(), signal)
      signal?.throwIfAborted()

      if (done) {
        break
      }

      if (!value) {
        continue
      }

      chunks.push(value)
      chunkLoadedBytes += value.byteLength
      chunkProgress[chunkIndex] = chunkLoadedBytes
      const loadedBytes = chunkProgress.reduce((sum, current) => sum + current, 0)

      reportProgress(options, {
        stage: 'downloading-model',
        loadedBytes,
        totalBytes,
        progress: totalBytes > 0 ? loadedBytes / totalBytes : undefined,
      })
    }
  } finally {
    if (signal?.aborted) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }

  const merged = new Uint8Array(chunkLoadedBytes)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }

  return merged
}

function mergeChunkArrays(chunks: readonly Uint8Array[]): ArrayBuffer {
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const merged = new Uint8Array(totalLength)
  let offset = 0

  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }

  return merged.buffer
}

async function fetchChunkedModelBytes(
  config: ModelBytesConfig,
  options?: OnnxModelLoadOptions,
): Promise<ArrayBuffer> {
  const chunks = config.chunks
  if (!chunks || chunks.length === 0) {
    throw new Error(`${config.modelId} 缺少模型分片配置`)
  }

  const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.size, 0)
  const chunkProgress = chunks.map(() => 0)

  reportProgress(options, {
    stage: 'downloading-model',
    loadedBytes: 0,
    totalBytes,
    progress: 0,
  })

  const fetchChunkWithRetry = async (
    chunkPath: string,
    chunkIndex: number,
  ): Promise<Uint8Array> => {
    let lastError: unknown = null

    for (let attempt = 1; attempt <= MODEL_CHUNK_RETRY_COUNT; attempt += 1) {
      options?.signal?.throwIfAborted()
      chunkProgress[chunkIndex] = 0

      try {
        const response = await fetchChunkResponse(chunkPath, options?.signal)
        const bytes = await readChunkResponseAsUint8Array(
          response,
          chunkIndex,
          chunkProgress,
          totalBytes,
          options,
        )
        const chunk = chunks[chunkIndex]!
        if (bytes.byteLength !== chunk.size) throw new Error('模型分片大小不匹配')
        if (chunk.sha256 && (chunks.length > 1 || config.sha256 !== chunk.sha256))
          await verifyOnnxBytes(
            { modelId: chunkPath, sha256: chunk.sha256 },
            bytes.buffer,
            options?.signal,
          )
        return bytes
      } catch (error) {
        options?.signal?.throwIfAborted()
        if (error instanceof Error && error.name === 'AbortError') {
          throw error
        }

        lastError = error
      }
    }

    throw new Error(
      `${config.modelId} 模型分片下载失败，已重试 ${MODEL_CHUNK_RETRY_COUNT} 次: ${chunkPath}. ${String(lastError)}`,
    )
  }

  const chunkBuffers = await Promise.all(
    chunks.map((chunk, index) => fetchChunkWithRetry(chunk.path, index)),
  )

  options?.signal?.throwIfAborted()
  return mergeChunkArrays(chunkBuffers)
}

export async function verifyOnnxBytes(
  config: { modelId: string; sha256?: string },
  bytes: ArrayBuffer,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  if (config.sha256) {
    const digest = await abortable(crypto.subtle.digest('SHA-256', bytes), signal)
    signal?.throwIfAborted()
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
    if (hex !== config.sha256) throw Error(config.modelId + ' 模型校验失败')
  }
  return bytes
}

async function loadModelBytesWithoutPersistentCache(
  config: ModelBytesConfig,
  options?: OnnxModelLoadOptions,
): Promise<ArrayBuffer> {
  if (!config.chunks || config.chunks.length === 0) {
    throw new Error(`${config.modelId} 未配置模型分片，前端不会回退到单文件下载`)
  }

  return verifyOnnxBytes(config, await fetchChunkedModelBytes(config, options), options?.signal)
}

export async function loadCachedModelBytes(
  config: ModelBytesConfig,
  options?: OnnxModelLoadOptions,
): Promise<ArrayBuffer> {
  const signal = options?.signal
  signal?.throwIfAborted()
  if (!isModelCacheEnabled(config) || !canUseCacheStorage()) {
    return loadModelBytesWithoutPersistentCache(config, options)
  }

  reportProgress(options, {
    stage: 'checking-cache',
  })
  const cache = await abortable(
    caches.open(MODEL_CACHE_NAME).catch(() => undefined),
    signal,
  )
  signal?.throwIfAborted()
  if (!cache) return loadModelBytesWithoutPersistentCache(config, options)
  const cacheKey = getCacheKey(config)

  try {
    const cachedResponse = await abortable(cache.match(cacheKey), signal)
    if (cachedResponse) {
      reportProgress(options, {
        stage: 'loading-from-cache',
        loadedBytes: 0,
      })
      try {
        const bytes = await abortable(cachedResponse.arrayBuffer(), signal)
        return await verifyOnnxBytes(config, bytes, signal)
      } catch {
        // 取消并不表示缓存损坏，不能删除其他请求可能仍在使用的模型。
        signal?.throwIfAborted()
        await cache.delete(cacheKey)
      }
    }
  } catch {
    signal?.throwIfAborted()
    return loadModelBytesWithoutPersistentCache(config, options)
  }

  signal?.throwIfAborted()
  const modelBytes = await loadModelBytesWithoutPersistentCache(config, options)
  signal?.throwIfAborted()

  try {
    await cache.put(
      cacheKey,
      new Response(modelBytes, {
        headers: {
          'content-type': 'application/octet-stream',
        },
      }),
    )
    void pruneOldModelVersions(cache, config, signal)
  } catch {
    // Cache writes are optional. Fall back to using the fetched bytes directly.
  }

  signal?.throwIfAborted()
  return modelBytes
}

export const loadCachedOnnxModelBytes = loadCachedModelBytes

export async function clearOnnxModelStorageCache(modelId?: string): Promise<void> {
  if (!canUseCacheStorage()) {
    return
  }

  const cache = await caches.open(MODEL_CACHE_NAME)

  if (!modelId) {
    const keys = await cache.keys()
    await Promise.all(keys.map((request) => cache.delete(request)))
    return
  }

  const keys = await cache.keys()
  await Promise.all(
    keys
      .filter((request) => request.url.includes(`${MODEL_CACHE_PREFIX}/${modelId}/`))
      .map((request) => cache.delete(request)),
  )
}
