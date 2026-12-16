import { uploadLightCutImage, validLightCutReference } from '../providers/lightcut/agentImages'
import { fetchClient } from '@/utils/fetchClient'
import type { ProviderUpload } from '../types'
import {
  uploadDashScopeAgentImage,
  validDashScopeAgentReference,
} from '../providers/dashscope/agentImages'
import {
  uploadDeepSeekAgentImage,
  validDeepSeekAgentReference,
} from '../providers/deepseek/agentImages'

export type OpenCodeBudget = { model: string; max_json_bytes: number }
export type LightCutImageUpload = { id: 'lightcut'; max_image_bytes: number }
export type AgentProviderSnapshot = {
  id: string
  route_hash: string
  image_upload?: LightCutImageUpload
  opencode?: OpenCodeBudget
}

/** 未指定独立上传器的供应商使用自己的文件服务。 */
export function imageUploaderId(provider: AgentProviderSnapshot) {
  return provider.image_upload?.id ?? provider.id
}

export type AgentImageUploadScope = {
  provider: AgentProviderSnapshot
  projectId: string
}
export type AgentImageUploadInput = {
  fileName: string
  mimeType: string
  byteSize: number
  width: number
  height: number
}

export function validAgentProviderSnapshot(value: unknown): value is AgentProviderSnapshot {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v.id === 'string' &&
    /^[A-Za-z0-9._:-]{1,128}$/.test(v.id) &&
    typeof v.route_hash === 'string' &&
    /^[a-f0-9]{64}$/.test(v.route_hash)
  )
}

export async function getAgentProvider(
  projectId: string,
  signal: AbortSignal,
): Promise<AgentProviderSnapshot> {
  const query = new URLSearchParams({ project_id: projectId })
  const { data } = await fetchClient.get<{
    provider: AgentProviderSnapshot
    image_upload?: LightCutImageUpload
    opencode?: OpenCodeBudget
  }>(`/api/agent/provider?${query}`, { signal })
  if (!validAgentProviderSnapshot(data.provider)) throw new Error('PROTOCOL_INVALID')
  const { provider, image_upload, opencode } = data
  if (
    image_upload !== undefined &&
    (image_upload?.id !== 'lightcut' ||
      !Number.isSafeInteger(image_upload.max_image_bytes) ||
      image_upload.max_image_bytes <= 0)
  )
    throw new Error('PROTOCOL_INVALID')
  if (provider.id !== 'opencode') return image_upload ? { ...provider, image_upload } : provider
  if (
    !image_upload ||
    !opencode ||
    typeof opencode.model !== 'string' ||
    !opencode.model.trim() ||
    !Number.isSafeInteger(opencode.max_json_bytes) ||
    opencode.max_json_bytes <= 0
  )
    throw new Error('PROTOCOL_INVALID')
  return { ...provider, image_upload, opencode }
}

export const agentImageAdapters: ReadonlyMap<
  string,
  {
    validReference(reference: string): boolean
    upload(
      blob: Blob,
      input: AgentImageUploadInput,
      scope: AgentImageUploadScope,
      signal: AbortSignal,
    ): Promise<ProviderUpload>
  }
> = new Map([
  ['lightcut', { validReference: validLightCutReference, upload: uploadLightCutImage }],
  ['deepseek', { validReference: validDeepSeekAgentReference, upload: uploadDeepSeekAgentImage }],
  [
    'dashscope',
    { validReference: validDashScopeAgentReference, upload: uploadDashScopeAgentImage },
  ],
])

export function validProviderUpload(
  upload: ProviderUpload | undefined,
  providerId: string,
): upload is ProviderUpload {
  return Boolean(
    upload &&
      upload.providerId === providerId &&
      typeof upload.reference === 'string' &&
      agentImageAdapters.get(providerId)?.validReference(upload.reference) &&
      typeof upload.expiresAt === 'string' &&
      Date.parse(upload.expiresAt) > Date.now() + 11 * 60_000,
  )
}

export async function uploadAgentImage(
  blob: Blob,
  input: AgentImageUploadInput,
  scope: AgentImageUploadScope,
  signal: AbortSignal,
): Promise<ProviderUpload> {
  const adapter = agentImageAdapters.get(imageUploaderId(scope.provider))
  if (!adapter)
    throw Object.assign(new Error('当前供应商不支持对话图片'), { code: 'AGENT_IMAGES_UNSUPPORTED' })
  return adapter.upload(blob, input, scope, signal)
}
