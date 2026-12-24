const trimTrailingSlashes = (value: string): string => value.replace(/\/+$/, '')

function readEnv(name: keyof ImportMetaEnv): string {
  const value = import.meta.env[name]
  return typeof value === 'string' ? value.trim() : ''
}

export const API_BASE_URL = trimTrailingSlashes(readEnv('VITE_API_BASE_URL'))
export const ASSET_BASE_URL = trimTrailingSlashes(readEnv('VITE_ASSET_BASE_URL'))
export const MODEL_MANIFEST_URL = readEnv('VITE_MODEL_MANIFEST_URL')
export const ENABLE_ORT_CDN_FALLBACK = readEnv('VITE_ENABLE_ORT_CDN_FALLBACK') === 'true'
export const SHOW_MEDIA_SEARCH_TEST = readEnv('VITE_SHOW_MEDIA_SEARCH_TEST') === 'true'

function getAppBaseUrl(): string {
  const base = import.meta.env.BASE_URL || '/'
  return new URL(base, globalThis.location?.origin ?? 'http://localhost').toString()
}

/** Resolve an immutable public asset path against the configured R2 origin. */
export function resolveAssetUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path
  }

  const relativePath = path.replace(/^\/+/, '')
  if (
    import.meta.env.DEV &&
    import.meta.env.LOCAL_MEDIAPIPE_MODELS &&
    /^(models\/mp-|wasm\/mediapipe\/)/.test(relativePath)
  ) {
    return new URL('.model-assets/' + relativePath, getAppBaseUrl()).toString()
  }
  if (
    import.meta.env.DEV &&
    import.meta.env.LOCAL_TRACKING_MODELS &&
    /^(models\/(mask-|tgtrack-|sam2\.)|wasm\/onnxruntime\/)/.test(relativePath)
  ) {
    return new URL('.model-assets/' + relativePath, getAppBaseUrl()).toString()
  }
  const baseUrl = ASSET_BASE_URL ? `${ASSET_BASE_URL}/` : getAppBaseUrl()
  return new URL(relativePath, baseUrl).toString()
}

export function resolveModelManifestUrl(): string | undefined {
  return MODEL_MANIFEST_URL ? resolveAssetUrl(MODEL_MANIFEST_URL) : undefined
}
