import { markRaw, ref } from 'vue'
import type { UnifiedMediaItemData as Media } from '@/core/mediaitem/types'
import { intersects, type TimeSpan } from './time'
import type { SubjectTrack, Box } from './track'
import { SMOOTHING_VERSION, strengths, type SmoothingSettings } from './smoothingConfig'
import { mixBox } from './smoothing'
import { runSmoothing } from './smoothingClient'
import { readSubjectTrackIndex } from './storage'

export type TrackIndex = Awaited<ReturnType<typeof readSubjectTrackIndex>>
export const trackingRevision = ref(0)

interface SmoothingTask {
  version: number
  ready: Promise<void>
  candidates?: Float32Array
  error?: Error
}

export interface TrackingCacheEntry {
  lastUsed: number
  ready: Promise<void>
  index?: TrackIndex
  smoothing?: SmoothingTask
  error?: Error
}

export function trackingCache(media: Media) {
  return (media.runtime.trackingCache ??= markRaw(new Map<string, TrackingCacheEntry>()))
}

function getEntry(media: Media, track: SubjectTrack) {
  const cache = trackingCache(media)
  const now = performance.now()
  const key = track.dataHash
  const cached = cache.get(key)
  if (cached) {
    cached.lastUsed = now
    return cached
  }

  // Only update this entry. A late read cannot reinsert itself after release or replace a new version.
  const entry: TrackingCacheEntry = {
    lastUsed: now,
    ready: readSubjectTrackIndex(media.id, { ...track }).then(
      (index) => {
        entry.index = index
      },
      (cause) => {
        entry.error = new Error('无法读取跟踪轨迹 ' + track.name, { cause })
      },
    ),
  }
  void entry.ready.then(() => trackingRevision.value++)
  cache.set(key, entry)
  return entry
}

/** The raw index can also be needed to repair a deleted size reference while paused in a gap. */
export function peekTrackingIndex(media: Media, track: SubjectTrack) {
  const entry = getEntry(media, track)
  if (!entry.index) void trackingRevision.value
  return entry.index
}

/** Preview never waits for track I/O. */
export function peekTrackingBox(media: Media, track: SubjectTrack, sourceTimeUs: number) {
  if (sourceTimeUs < track.startUs || sourceTimeUs >= track.endUs) return 'gap'
  const entry = getEntry(media, track)
  if (!entry.index) return entry.error ? 'unavailable' : 'loadingTrack'
  return entry.index.sampleAt(sourceTimeUs) ?? 'gap'
}

/** A single read makes all frames available to an exact render or the trimmed-track selector. */
export async function waitTrackingIndex(media: Media, track: SubjectTrack) {
  const entry = getEntry(media, track)
  await entry.ready
  if (!entry.index) throw entry.error
  return entry.index
}

type Bounds = { width: number; height: number }

function smoothing(entry: TrackingCacheEntry, index: TrackIndex, settings: SmoothingSettings) {
  const { positionSmoothing, sizeSmoothing } = settings
  if (!(positionSmoothing || sizeSmoothing)) return
  if (entry.smoothing?.version === SMOOTHING_VERSION) return entry.smoothing
  if (!index.hasLongRun) return
  const task: SmoothingTask = {
    version: SMOOTHING_VERSION,
    ready: runSmoothing(index.copySamples).then(
      (result) => {
        task.candidates = result
      },
      (cause) => {
        task.error = new Error('轨迹平滑失败，请重试', { cause })
      },
    ),
  }
  entry.smoothing = task
  trackingRevision.value++
  void task.ready.then(() => trackingRevision.value++)
  return task
}

export function smoothingStatus(
  media: Media,
  track: SubjectTrack,
): 'smoothing' | 'smoothingFailed' | undefined {
  // The cache itself is intentionally markRaw.
  void trackingRevision.value
  const task = media.runtime.trackingCache?.get(track.dataHash)?.smoothing
  if (task?.error) return 'smoothingFailed'
  if (task && !task.candidates) return 'smoothing'
}

function sampler(
  index: TrackIndex,
  settings: SmoothingSettings,
  bounds?: Bounds,
  candidates?: Float32Array,
) {
  if (!candidates) return index.sampleAt
  const adjust = (box: Box, i: number) => mixBox(box, candidates, i, settings, bounds)
  return (us: number) => index.sampleAt(us, adjust)
}

export function peekTrackSample(
  media: Media,
  track: SubjectTrack,
  sourceTimeUs: number,
  settings: SmoothingSettings,
  bounds?: Bounds,
) {
  if (sourceTimeUs < track.startUs || sourceTimeUs >= track.endUs) return 'gap'
  const entry = getEntry(media, track)
  const index = entry.index
  if (!index) return entry.error ? 'unavailable' : 'loadingTrack'
  // Do not start a worker for a seek into a hole in a sparse track.
  if (!entry.smoothing && index.hasLongRun && !index.sampleIndex(sourceTimeUs)) return 'gap'
  const task = smoothing(entry, index, settings)
  const sampleAt = sampler(index, settings, bounds, task?.candidates)
  const box = sampleAt(sourceTimeUs)
  if (!box) return 'gap'
  return {
    box,
    index,
    sampleAt,
    status: task && smoothingStatus(media, track),
  }
}

export async function waitTrackSampler(
  media: Media,
  track: SubjectTrack,
  settings: SmoothingSettings,
  bounds?: Bounds,
) {
  const frozen = strengths(settings)
  const entry = getEntry(media, track)
  await entry.ready
  if (!entry.index) throw entry.error
  const index = entry.index
  const task = smoothing(entry, index, frozen)
  if (task) {
    await task.ready
    if (task.error) throw task.error
  }
  return { index, sampleAt: sampler(index, frozen, bounds, task?.candidates) }
}

export async function visibleTrackStats(media: Media, track: SubjectTrack, range: TimeSpan) {
  if (!intersects(range, track)) return
  if (range.startUs <= track.startUs && range.endUs >= track.endUs) return track
  const { stats } = (await waitTrackingIndex(media, track)).read(range)
  if (stats.count) return stats
}

/** 片段可能正好裁进稀疏轨迹的空段。完整覆盖时无需打开轨迹文件。 */
export async function trackIntersectsClip(media: Media, track: SubjectTrack, range: TimeSpan) {
  return !!(await visibleTrackStats(media, track, range))
}

export function retryFailedTracks(media: Media) {
  const cache = media.runtime.trackingCache
  if (!cache) return
  for (const [key, entry] of cache) {
    if (entry.error) cache.delete(key)
    else if (entry.smoothing?.error) entry.smoothing = undefined
  }
  trackingRevision.value++
}

export function releaseIdleTracks(items: readonly Media[]) {
  const cutoff = performance.now() - 60_000
  for (const media of items) {
    const cache = media.runtime.trackingCache
    if (!cache) continue
    for (const [key, entry] of cache) {
      if (entry.smoothing && !entry.smoothing.error && !entry.smoothing.candidates) continue
      if (entry.lastUsed < cutoff && (entry.index || entry.error)) cache.delete(key)
    }
  }
}
