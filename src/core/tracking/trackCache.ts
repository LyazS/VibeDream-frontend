import { markRaw } from 'vue'
import type { UnifiedMediaItemData as Media } from '@/core/mediaitem/types'
import type { SubjectTrack } from './track'
import { readSubjectTrackIndex } from './storage'

export interface TrackingCacheEntry {
  lastUsed: number
  ready: Promise<void>
  index?: Awaited<ReturnType<typeof readSubjectTrackIndex>>
  error?: Error
}

function getEntry(media: Media, track: SubjectTrack) {
  const cache = (media.runtime.trackingCache ??= markRaw(new Map<string, TrackingCacheEntry>()))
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
  cache.set(key, entry)
  return entry
}

/** Never block preview or borrow a box from a different frame. */
export function peekTrackingBox(media: Media, track: SubjectTrack, frame: number) {
  if (frame < track.start || frame >= track.end) return 'gap'
  const entry = getEntry(media, track)
  if (!entry.index) return entry.error ? 'unavailable' : 'loadingTrack'
  return entry.index.boxAt(frame) ?? 'gap'
}

/** A single read makes all frames available to an exact render or the trimmed-track selector. */
export async function waitTrackingIndex(media: Media, track: SubjectTrack) {
  const entry = getEntry(media, track)
  await entry.ready
  if (!entry.index) throw entry.error
  return entry.index
}

export function retryFailedTracks(media: Media) {
  const cache = media.runtime.trackingCache
  if (!cache) return
  for (const [key, entry] of cache) {
    if (entry.error) cache.delete(key)
  }
}

export function releaseIdleTracks(items: readonly Media[]) {
  const cutoff = performance.now() - 60_000
  for (const media of items) {
    const cache = media.runtime.trackingCache
    if (!cache) continue
    for (const [key, entry] of cache) {
      if (entry.lastUsed < cutoff && (entry.index || entry.error)) cache.delete(key)
    }
  }
}
