import type { Tier } from './tiers'
import type { Box, Span, TrackSource } from './track'

export type TrackingJob = {
  file: File
  source: TrackSource
  tier: Tier
  pivot: number
  box: Box
  span: Span
  stopBelow?: number
}
