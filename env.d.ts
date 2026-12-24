/// <reference types="vite/client" />

declare module '*.vert?raw' {
  const source: string
  export default source
}

declare module '*.frag?raw' {
  const source: string
  export default source
}

interface ImportMetaEnv {
  readonly VITE_FILE_SYSTEM_ADAPTER: string
  readonly VITE_OPFS_WORKSPACE_ID?: string
  readonly VITE_API_BASE_URL?: string
  readonly VITE_API_CAPABILITIES?: string
  readonly VITE_SHOW_MEDIA_SEARCH_TEST?: string
  readonly VITE_SHOW_TRANSITION_TEST?: string
  readonly VITE_MEDIAPIPE_DELEGATE?: 'CPU' | 'GPU'
  readonly VITE_ASSET_BASE_URL?: string
  readonly VITE_TRANSITION_ASSET_BASE_URL?: string
  readonly VITE_MODEL_MANIFEST_URL?: string
  readonly VITE_ENABLE_ORT_CDN_FALLBACK?: string
  readonly VITE_AGENT_EVAL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
