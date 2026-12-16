import { fetchClient } from '@/utils/fetchClient'
import type {
  AgentImageUploadInput,
  AgentImageUploadScope,
} from '../../services/agentProviderService'
import type { ProviderUpload } from '../../types'

export function validLightCutReference(ref: string) {
  return /^lcimg_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ref)
}

export async function uploadLightCutImage(
  blob: Blob,
  _input: AgentImageUploadInput,
  scope: AgentImageUploadScope,
  signal: AbortSignal,
): Promise<ProviderUpload> {
  const budget = scope.provider.image_upload
  if (
    budget?.id !== 'lightcut' ||
    blob.type !== 'image/webp' ||
    !blob.size ||
    blob.size > budget.max_image_bytes
  )
    throw new Error('AGENT_IMAGE_UPLOAD_FAILED')
  const query = new URLSearchParams({ project_id: scope.projectId })
  const { data } = await fetchClient.post<ProviderUpload>(
    `/api/providers/lightcut/agent/uploads?${query}`,
    blob,
    {
      signal,
      headers: {
        'Content-Type': 'image/webp',
        'X-Lightcut-Agent-Route-Hash': scope.provider.route_hash,
      },
    },
  )
  if (
    data.providerId !== 'lightcut' ||
    !validLightCutReference(data.reference) ||
    !(Date.parse(data.expiresAt) > Date.now() + 11 * 60000)
  )
    throw new Error('AGENT_IMAGE_UPLOAD_FAILED')
  return { providerId: 'lightcut', reference: data.reference, expiresAt: data.expiresAt }
}
