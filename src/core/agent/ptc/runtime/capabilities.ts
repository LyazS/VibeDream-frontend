import { assetRegistry } from '@/core/asset/registryInstance'
import { supportsImage } from '@/core/asset/files/pixels'
import { supportsVideoWriting } from '@/core/asset/files/video'
import type { ExecutionContext } from './execution'
import { capabilitySnapshot } from '../shared/capabilitySnapshot'

/** 设备探测独立于工程和目录。只对已授权的格式查询浏览器。 */
export async function resolveCapabilities(execution: ExecutionContext) {
  const { authorized, signal, assertActive } = execution
  const image: string[] = [],
    video: string[] = []
  assertActive()
  if (
    authorized('fs.createVideo') &&
    assetRegistry.getFormat('media.webm') &&
    (await supportsVideoWriting(signal))
  )
    video.push('media.webm')
  for (const id of ['media.png', 'media.jpg', 'media.webp']) {
    assertActive()
    if (!authorized('fs.write')) break
    const mime = assetRegistry.getFormat(id)?.format.mimeTypes?.[0]
    if (mime && (await supportsImage(mime, signal))) image.push(id)
  }
  assertActive()
  const snapshot = capabilitySnapshot(authorized, {
    image,
    video,
  })
  execution.restrict(snapshot)
  return snapshot
}
