import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData as Clip } from '@/core/timelineitem/model/timelineItem'
import type { VisualProps } from '@/core/timelineitem/model/render'
import { getResolvedRenderConfig } from '@/core/timelineitem/queries/render'
import { degreesToRadians } from '@/core/utils/rotationTransform'
import { timelineFrameToSourceFrame } from '@/core/utils/timelineMarkerUtils'
import type { Box } from './track'
import { peekTrackingBox, waitTrackingIndex } from './trackCache'

export interface MotionFollow {
  enabled: boolean
  source?: {
    clipId: string
    subjectTrackId?: string
  }
}

export type MotionStatus = 'loadingTrack' | 'missingSource' | 'missingTrack' | 'unavailable' | 'gap'

export function validMotionFollow(value: MotionFollow | undefined, targetId: string) {
  if (value === undefined) return true
  if (!value || typeof value.enabled !== 'boolean') return false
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

function resolveSource(item: Clip, getClip: GetClip, getMedia: GetMedia) {
  const follow = item.motionFollow
  const ref = follow?.source
  if (!follow?.enabled || !ref?.subjectTrackId) return
  const source = getClip(ref.clipId)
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
  item.runtime.motion.status = status
}

function applyBox(item: Clip, source: Clip<'video'>, width: number, height: number, box: Box) {
  const center = projectTrackCenter(box, width, height, getResolvedRenderConfig(source).visual)
  item.runtime.motion ??= {}
  const motion = item.runtime.motion
  if (motion.origin?.x !== center.x || motion.origin.y !== center.y) motion.origin = center
  motion.status = undefined
}

function inRange(item: Clip, frame: number) {
  return frame >= item.timeRange.timelineStartTime && frame < item.timeRange.timelineEndTime
}

/** Resolve the current clip ID and track revision only when preview needs this frame. */
export function applyMotionFollowToConfig(
  item: Clip,
  frame: number,
  getClip: GetClip,
  getMedia: GetMedia,
) {
  if (!inRange(item, frame)) return reset(item)
  const resolved = resolveSource(item, getClip, getMedia)
  if (!resolved || typeof resolved === 'string') return reset(item, resolved)
  const { source, media, track } = resolved
  const index = timelineFrameToSourceFrame(source, frame)
  if (index === undefined) return reset(item, 'gap')
  const video = media.runtime.bunny?.bunnyMedia
  if (!video?.width || !video.height) return reset(item, 'loadingTrack')
  const box = peekTrackingBox(media, track, index)
  if (typeof box === 'string') return reset(item, box)
  applyBox(item, source, video.width, video.height, box)
}

/** Capture and export pin the verified lookup once. Preview eviction and live edits cannot change it. */
export async function prepareMotionFollow(
  items: Clip[],
  getMedia: GetMedia,
  include: (item: Clip) => boolean,
) {
  const followers = items.filter(
    (item) =>
      item.motionFollow?.enabled && item.motionFollow.source?.subjectTrackId && include(item),
  )
  if (!followers.length) return
  const clips = new Map(items.map((item) => [item.id, item]))
  const readers = await Promise.all(
    followers.map(async (item) => {
      const resolved = resolveSource(item, (id) => clips.get(id), getMedia)
      if (resolved === 'missingSource')
        throw new Error('找不到跟踪来源，请为片段重新指定来源或关闭跟踪 ' + item.id)
      if (!resolved || resolved === 'missingTrack')
        throw new Error('跟踪轨迹不存在，请检查片段 ' + item.id)
      const { source, media, track } = resolved
      const video = media.runtime.bunny?.bunnyMedia
      // 隐藏的来源没有可见帧解码任务，也必须等到其旋正尺寸可用。
      if (!video) throw new Error('找不到跟踪来源视频 ' + source.id)
      const [{ boxAt }] = await Promise.all([waitTrackingIndex(media, track), video.ready])
      const { width, height } = video
      if (!width || !height) throw new Error('跟踪来源尺寸无效 ' + source.id)
      return (frame: number) => {
        if (!inRange(item, frame)) return reset(item)
        const index = timelineFrameToSourceFrame(source, frame)
        const box = index === undefined ? undefined : boxAt(index)
        if (!box) return reset(item, 'gap')
        applyBox(item, source, width, height, box)
      }
    }),
  )
  return (frame: number) => {
    for (const read of readers) read(frame)
  }
}
