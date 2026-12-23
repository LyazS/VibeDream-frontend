import type { Pixels } from '@/core/asset/files/pixels'
import type { Sam2PromptPoint } from './segment'
import type { Tier } from './tiers'
import type { Box, Span, SubjectSample, TrackSource } from './track'

export type TrackingJob =
  | { type: 'segment'; image: Pixels; points: Sam2PromptPoint[] }
  | {
      type: 'track'
      file: File
      source: TrackSource
      tier: Tier
      pivot: number
      box: Box
      span: Span
      stopBelow?: number
    }

export type TrackingReply =
  | { type: 'progress'; percent: number }
  | { type: 'done'; result: Box | null | SubjectSample[] }
  | { type: 'error'; message: string }
