import { localSignatures, type LocalMethod } from './computeManifest'
import { signatures, sdkVersion } from './sdk.generated'
import type { Authorize, HostMethod, CapabilitySnapshot } from './protocol'

export const hostMethods = Object.freeze(
  Object.keys(signatures).filter(
    (name) => name !== 'outputText' && name !== 'help',
  ) as HostMethod[],
)
export const localMethods = Object.freeze(Object.keys(localSignatures) as LocalMethod[])
const names = [...hostMethods, ...localMethods].sort()
const images = ['media.png', 'media.jpg', 'media.webp']
const videos = ['media.webm']

/** 只包含可以授权的操作。help 和 outputText 固定在 QuickJS 内运行。 */
export function capabilitySnapshot(
  allow: Authorize,
  codecs: Pick<CapabilitySnapshot, 'image' | 'video'>,
): CapabilitySnapshot {
  const methods = names.filter(
    (name) => allow(name) && (name !== 'fs.createVideo' || codecs.video.includes('media.webm')),
  )
  return {
    version: sdkVersion,
    methods,
    image: methods.includes('fs.write') ? images.filter((type) => codecs.image.includes(type)) : [],
    video: methods.includes('fs.createVideo') ? videos : [],
  }
}

function orderedSubset(values: readonly string[], all: readonly string[]) {
  if (!Array.isArray(values)) return false
  let index = -1
  for (const value of values) {
    index = all.indexOf(value, index + 1)
    if (index === -1) return false
  }
  return true
}

export function validCapabilities(value: CapabilitySnapshot) {
  return (
    value?.version === sdkVersion &&
    Object.keys(value).length === 4 &&
    orderedSubset(value.methods, names) &&
    orderedSubset(value.image, images) &&
    orderedSubset(value.video, videos) &&
    (value.methods.includes('fs.write') || !value.image.length) &&
    value.methods.includes('fs.createVideo') === !!value.video.length
  )
}
