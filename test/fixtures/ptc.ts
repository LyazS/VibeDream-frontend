import { capabilitySnapshot } from '@/core/agent/ptc/shared/capabilitySnapshot'
import type { Authorize } from '@/core/agent/ptc/shared/protocol'

export function capabilities(
  allow: Authorize = () => true,
  formats = { image: ['media.png', 'media.jpg', 'media.webp'], video: ['media.webm'] },
) {
  return capabilitySnapshot(allow, formats)
}
