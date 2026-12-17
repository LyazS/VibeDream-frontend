import type { Sam2PromptPoint } from './segment'
import type { Tier } from './tiers'
import type { Box, Span, TrackFrame, TrackSource } from './track'

export interface TrackingInput {
  file: File
  times: Float64Array
  source: TrackSource
  clip: Span
}

export type TrackingJob =
  | { type: 'segment'; index: number; points: Sam2PromptPoint[] }
  | {
      type: 'track'
      pivot: number
      seed: TrackFrame
      tier: Tier
      span: Span
    }

export type TrackingRequest =
  | { type: 'init'; input: TrackingInput }
  | { type: 'start'; job: TrackingJob }
  | { type: 'cancel' }
  | { type: 'painted' }

export interface TrackingBatch {
  type: 'batch'
  results: { index: number; frame: TrackFrame }[]
  preview?: VideoFrame
}

export type Segmentation = { box: Box; mask: ImageData }
export type TrackingReply =
  | TrackingBatch
  | { type: 'loading'; percent?: number }
  | { type: 'segmenting' }
  | { type: 'done'; selection?: Segmentation }
  | { type: 'error'; index: number; message: string }
