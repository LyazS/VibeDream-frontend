import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData as Clip } from '@/core/timelineitem/model/timelineItem'
import type { VisualProps } from '@/core/timelineitem/model/render'
import { getCanvasVisual } from '@/core/timelineitem/queries/render'
import { degreesToRadians } from '@/core/utils/rotationTransform'
import { timelineFrameToSourceFrame } from '@/core/utils/timelineMarkerUtils'
import type { Box } from './track'
import { peekTrackingIndex, peekTrackSample, waitTrackSampler, type TrackIndex } from './trackCache'
import { strengths, validStrength, type SmoothingSettings } from './smoothingConfig'

export interface MotionFollow extends SmoothingSettings {
  followSize: boolean
  sizeReferenceFrame?: number
  enabled: boolean
  source?: {
    clipId: string
    subjectTrackId?: string
  }
}

export type MotionStatus =
  | 'loadingTrack'
  | 'missingSource'
  | 'missingTrack'
  | 'unavailable'
  | 'gap'
  | 'smoothing'
  | 'smoothingFailed'
  | 'noReference'

export function validMotionFollow(
  input: unknown,
  targetId: string,
): input is MotionFollow | undefined {
  if (input === undefined) return true
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const value = input as Partial<MotionFollow>
  if (typeof value.enabled !== 'boolean') return false
  if (!validStrength(value.positionSmoothing) || !validStrength(value.sizeSmoothing)) return false
  if (typeof value.followSize !== 'boolean') return false
  const ref = value.sizeReferenceFrame
  if (ref !== undefined && (!Number.isInteger(ref) || ref < 0 || ref >= 0xffffffff)) return false
  const source = value.source
  if (source === undefined) return true
  return (
    !!source &&
    typeof source.clipId === 'string' &&
    !!source.clipId &&
    source.clipId !== targetId &&
    (source.subjectTrackId === undefined ||
      (typeof source.subjectTrackId === 'string' && !!source.subjectTrackId))
  )
}

export function isMotionSource(
  clip: Clip | undefined,
  source: NonNullable<MotionFollow['source']>,
): clip is Clip<'video'> {
  return clip?.mediaType === 'video' && clip.id === source.clipId
}

export function projectTrackCenter(box: Box, width: number, height: number, visual: VisualProps) {
  // LCTR already uses upright pixels. Match composite.vert in Y-up project coordinates.
  const x = ((box[0] + box[2] / 2) / width - 0.5) * visual.width
  const y = (0.5 - (box[1] + box[3] / 2) / height) * visual.height
  const angle = degreesToRadians(-visual.rotation)
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return { x: visual.x + x * c - y * s, y: visual.y + x * s + y * c }
}

type GetMedia = (id: string) => UnifiedMediaItemData | undefined
type GetClip = (id: string) => Clip | undefined

// 暂停和未选轨迹的引用都可能恢复，建立绑定时也要检查。
export function wouldCreateMotionCycle(targetId: string, sourceId: string, getClip: GetClip) {
  const seen = new Set([targetId])
  let id: string | undefined = sourceId
  while (id) {
    if (seen.has(id)) return true
    seen.add(id)
    id = getClip(id)?.motionFollow?.source?.clipId
  }
  return false
}

function activeSourceId(item: Clip) {
  const follow = item.motionFollow
  return follow?.enabled && follow.source?.subjectTrackId ? follow.source.clipId : undefined
}

/** 预览和工程校验保留所有绑定。暂停、重启只影响当帧取样。 */
export function orderedMotionBindings(items: Clip[]) {
  return orderedMotionClips(
    items,
    () => true,
    (item) => item.motionFollow?.source?.clipId,
  )
}

/** 从需要渲染的片段沿来源向上查找，反向加入，保证每个来源先于使用它的所有片段。 */
export function orderedMotionClips(
  items: Clip[],
  include: (item: Clip) => boolean,
  sourceId = activeSourceId,
) {
  const ordered = new Map<string, Clip>()
  let clips: Map<string, Clip> | undefined
  const path: Clip[] = []
  const visiting = new Set<string>()
  for (const item of items) {
    if (!sourceId(item) || !include(item) || ordered.has(item.id)) continue
    clips ??= new Map(items.map((clip) => [clip.id, clip]))
    let current: Clip | undefined = item
    while (current && !ordered.has(current.id)) {
      if (visiting.has(current.id)) throw new Error('跟踪来源存在循环引用：' + current.id)
      visiting.add(current.id)
      path.push(current)
      const id = sourceId(current)
      current = id ? clips.get(id) : undefined
    }
    while (path.length) {
      const clip = path.pop()!
      ordered.set(clip.id, clip)
    }
    visiting.clear()
  }
  return ordered
}

function resolveSource(item: Clip, clips: ReadonlyMap<string, Clip>, getMedia: GetMedia) {
  const follow = item.motionFollow
  const ref = follow?.source
  if (!follow?.enabled || !ref?.subjectTrackId) return
  const source = clips.get(ref.clipId)
  if (!isMotionSource(source, ref) || source === item) return 'missingSource'
  const media = getMedia(source.mediaItemId)
  if (!media) return 'missingSource'
  const track = media.metadata?.subjectTracks?.find((t) => t.id === ref.subjectTrackId)
  if (!track) return 'missingTrack'
  return { source, media, track }
}

function reset(item: Clip, status?: MotionStatus) {
  if (!status) {
    item.runtime.motion = undefined
    return
  }
  item.runtime.motion ??= {}
  item.runtime.motion.origin = undefined
  item.runtime.motion.scale = 1
  item.runtime.motion.status = status
}

export function motionStrengths(follow: MotionFollow, preview?: SmoothingSettings) {
  const result = strengths(preview ?? follow)
  if (!follow.followSize) result.sizeSmoothing = 0
  return result
}

/** Preserve a saved source frame even after trimming or splitting. When selecting a
 * new reference, consider only frames actually reachable at the source playback rate. */
export function sizeReference(
  item: Clip,
  source: Clip,
  index: TrackIndex,
  saved?: number,
  preferred?: number,
) {
  if (saved !== undefined && index.sampleIndex(saved) !== undefined) return saved
  if (preferred !== undefined && inRange(item, preferred)) {
    const frame = timelineFrameToSourceFrame(source, preferred)
    if (frame !== undefined && index.sampleIndex(frame) !== undefined) return frame
  }
  const start = Math.max(source.timeRange.timelineStartTime, item.timeRange.timelineStartTime)
  const end = Math.min(source.timeRange.timelineEndTime, item.timeRange.timelineEndTime)
  if (start >= end) return
  let lo = start
  for (const run of index.intervals) {
    let hi = end
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      const at = timelineFrameToSourceFrame(source, mid)
      if (at === undefined) return
      if (at < run.start) lo = mid + 1
      else hi = mid
    }
    if (lo === end) return
    const at = timelineFrameToSourceFrame(source, lo)
    if (at !== undefined && at < run.end) return at
  }
}

// Run on binding, range and track changes, independent of the playhead. In particular,
// a split after a repair must inherit the same reference even if neither half was previewed.
export function refreshSizeReferences(clips: ReadonlyMap<string, Clip>, getMedia: GetMedia) {
  for (const item of clips.values()) {
    const follow = item.motionFollow
    if (!follow?.followSize) continue
    const resolved = resolveSource(item, clips, getMedia)
    if (!resolved || typeof resolved === 'string') continue
    const { source, media, track } = resolved
    const index = peekTrackingIndex(media, track)
    if (!index) continue
    const ref = sizeReference(item, source, index, follow.sizeReferenceFrame)
    if (ref !== follow.sizeReferenceFrame) follow.sizeReferenceFrame = ref
  }
}

export function followScale(box: Box, reference?: Box) {
  if (!reference) return 1
  const ratio = Math.sqrt((box[2] * box[3]) / (reference[2] * reference[3]))
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1
}

function applyBox(
  item: Clip,
  source: Clip<'video'>,
  width: number,
  height: number,
  box: Box,
  scale: number,
  status?: MotionStatus,
) {
  const center = projectTrackCenter(box, width, height, getCanvasVisual(source))
  item.runtime.motion ??= {}
  const motion = item.runtime.motion
  if (motion.origin?.x !== center.x || motion.origin.y !== center.y) motion.origin = center
  motion.scale = scale
  motion.status = status
}

function inRange(item: Clip, frame: number) {
  return frame >= item.timeRange.timelineStartTime && frame < item.timeRange.timelineEndTime
}

/** 每帧按依赖顺序取样，暂停或离开时间范围的片段先清掉旧原点。 */
export function applyMotionFollowToConfig(
  clips: ReadonlyMap<string, Clip>,
  frame: number,
  getMedia: GetMedia,
) {
  for (const item of clips.values()) {
    if (activeSourceId(item) && inRange(item, frame)) applyPreviewBox(item, frame, clips, getMedia)
    else if (item.runtime.motion) reset(item)
  }
}

function applyPreviewBox(
  item: Clip,
  frame: number,
  clips: ReadonlyMap<string, Clip>,
  getMedia: GetMedia,
) {
  const resolved = resolveSource(item, clips, getMedia)
  if (!resolved || typeof resolved === 'string') return reset(item, resolved)
  const { source, media, track } = resolved
  const index = timelineFrameToSourceFrame(source, frame)
  if (index === undefined) return reset(item, 'gap')
  const video = media.runtime.bunny?.bunnyMedia
  if (!video?.width || !video.height) return reset(item, 'loadingTrack')
  const follow = item.motionFollow!
  const sample = peekTrackSample(
    media,
    track,
    index,
    motionStrengths(follow, item.runtime.smoothingPreview),
  )
  if (typeof sample === 'string') return reset(item, sample)
  let reference: Box | undefined
  if (follow.followSize) {
    const ref = sizeReference(item, source, sample.index, follow.sizeReferenceFrame)
    if (ref !== undefined) reference = sample.boxAt(ref)
  }
  applyBox(
    item,
    source,
    video.width,
    video.height,
    sample.box,
    followScale(sample.box, reference),
    sample.status ?? (follow.followSize && !reference ? 'noReference' : undefined),
  )
}

/** Capture and export pin the verified lookup once. Preview eviction and live edits cannot change it. */
export async function prepareMotionFollow(clips: ReadonlyMap<string, Clip>, getMedia: GetMedia) {
  if (!clips.size) return
  const followers = [...clips.values()].filter(activeSourceId)
  const readers = await Promise.all(
    followers.map(async (item) => {
      const resolved = resolveSource(item, clips, getMedia)
      if (resolved === 'missingSource')
        throw new Error('找不到跟踪来源，请为片段重新指定来源或关闭跟踪 ' + item.id)
      if (!resolved || resolved === 'missingTrack')
        throw new Error('跟踪轨迹不存在，请检查片段 ' + item.id)
      const { source, media, track } = resolved
      const video = media.runtime.bunny?.bunnyMedia
      // 隐藏的来源没有可见帧解码任务，也必须等到其旋正尺寸可用。
      if (!video) throw new Error('找不到跟踪来源视频 ' + source.id)
      const follow = { ...item.motionFollow! }
      const [{ boxAt, index }] = await Promise.all([
        waitTrackSampler(media, track, motionStrengths(follow)),
        video.ready,
      ])
      const ref = follow.followSize
        ? sizeReference(item, source, index, follow.sizeReferenceFrame)
        : undefined
      const reference = ref === undefined ? undefined : boxAt(ref)
      const { width, height } = video
      if (!width || !height) throw new Error('跟踪来源尺寸无效 ' + source.id)
      return (frame: number) => {
        if (!inRange(item, frame)) return reset(item)
        const index = timelineFrameToSourceFrame(source, frame)
        const box = index === undefined ? undefined : boxAt(index)
        if (!box) return reset(item, 'gap')
        applyBox(item, source, width, height, box, followScale(box, reference))
      }
    }),
  )
  return (frame: number) => {
    for (const read of readers) read(frame)
  }
}
