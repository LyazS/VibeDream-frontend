import type { TrackSource } from '../tracking/track'
import type { MaskJob, Model } from './input'

export type Backend = MaskJob['backend']
export type StreamJob = {
  file: File
  source: TrackSource
  model: Model
  range: { start: number; stop: number; width: number; height: number }
  subject?: { anchor: number; alpha: Uint8Array }
}
export type StreamInput = StreamJob & { backend: Backend }
