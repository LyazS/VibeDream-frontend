import type { MusicAnalysis } from '../../shared/sdk.generated'

export const MUSIC_ANALYSIS_MIN_DURATION_SECONDS = 76
export const MUSIC_ANALYSIS_MAX_DURATION_SECONDS = 660
export const MUSIC_ANALYSIS_SAMPLE_RATE = 44_100

export type MusicAnalysisStage =
  | 'checking-model-cache'
  | 'decoding-audio'
  | 'separating-stems'
  | 'extracting-features'
  | 'running-ensemble'
  | 'decoding-structure'
  | 'detecting-acoustics'
  | 'building-anchors'

export type AcousticSource = 'energy_change' | 'onset_change' | 'silence' | 'pitch_change'

export interface AcousticEvent {
  time: number
  source: AcousticSource
  eventLabel: string
  score: number
  signals: Record<string, number | string | boolean>
  detector: string
}

export interface MusicAnalysisProgressEvent {
  stage: MusicAnalysisStage
  progress: number
  detail: string
}

export type MusicAnalysisResult = MusicAnalysis
export type MusicAnalysisSegment = MusicAnalysis['segments'][number]
export type MusicAnalysisAnchor = MusicAnalysis['editingAnchors'][number]

export function supportsMusicDuration(seconds: number) {
  return (
    seconds >= MUSIC_ANALYSIS_MIN_DURATION_SECONDS && seconds <= MUSIC_ANALYSIS_MAX_DURATION_SECONDS
  )
}

export interface MusicAnalysisStartMessage {
  file: File
  expectedDurationSeconds: number
}
