// Match the tensor sizes and template refresh schedule of each TGTrack export.
export const trackingTiers = {
  'tgtrack-s224': { searchSize: 224, templateSize: 112, updateInterval: 70, updateThreshold: 0.8 },
  'tgtrack-b384': { searchSize: 384, templateSize: 192, updateInterval: 40, updateThreshold: 0.75 },
} as const

export type Tier = keyof typeof trackingTiers

export function isTrackingTier(id: string): id is Tier {
  return Object.hasOwn(trackingTiers, id)
}
