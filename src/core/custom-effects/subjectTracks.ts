import type { UnifiedMediaItemData as Media } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData as Clip } from '@/core/timelineitem/model/timelineItem'
import { getCanvasVisual } from '@/core/timelineitem/queries/render'
import {
  followScale,
  isMotionSource,
  motionStrengths,
  projectTrackCenter,
  sizeReference,
  type MotionFollow,
} from '@/core/tracking/motionFollow'
import { strengths, type SmoothingSettings } from '@/core/tracking/smoothingConfig'
import type { Box, SubjectTrack } from '@/core/tracking/track'
import { peekTrackSample, waitTrackSampler } from '@/core/tracking/trackCache'
import { resolveRenderConfigAtFrame } from '@/core/utils/animationInterpolation'
import { timelineFrameToSourceFrame } from '@/core/utils/timelineMarkerUtils'
import { normalizeSubjectTrackBinding } from './config'
import type {
  CustomEffectTimelineItemData as Effect,
  EffectSubjectTracks,
  SubjectTrackBinding,
  SubjectTrackSample,
} from './types'

type GetClip = (id: string) => Clip | undefined
type GetMedia = (id: string) => Media | undefined

interface Layer {
  clip: Clip<'video'>
  width: number
  height: number
  sample: (index: number) => { box: Box; scale: number } | undefined
}

// 从目标向上追溯。每个来源的框只贡献一次平移，遇到空段就停止继承。
export type PinnedSubjectTracks = ReadonlyMap<string, readonly Layer[]>
export const MAX_SUBJECT_TRACK_QUERIES = 256

function resolveChain(
  binding: SubjectTrackBinding | undefined,
  getClip: GetClip,
  getMedia: GetMedia,
  strict: boolean,
) {
  const layers: {
    clip: Clip<'video'>
    media: Media
    track: SubjectTrack
    settings: SmoothingSettings
    follower?: Clip
    follow?: MotionFollow
  }[] = []
  let follower: Clip | undefined
  const seen = new Set<string>()
  if (!binding) return layers
  let ref: MotionFollow['source'] = binding
  while (ref?.subjectTrackId) {
    const clip = getClip(ref.clipId)
    if (!isMotionSource(clip, ref) || seen.has(clip.id)) {
      if (strict) throw new Error('跟踪来源无效 ' + ref.clipId)
      break
    }
    seen.add(clip.id)
    const media = getMedia(clip.mediaItemId)
    const trackId = ref.subjectTrackId
    const track = media?.metadata?.subjectTracks?.find((t) => t.id === trackId)
    if (!media || !track) {
      if (strict) throw new Error('找不到主体轨迹 ' + clip.id + ' / ' + trackId)
      break
    }
    const follow = follower?.motionFollow
    const settings = follow
      ? motionStrengths(follow, strict ? undefined : follower?.runtime.smoothingPreview)
      : strengths(binding)
    layers.push({ clip, media, track, settings, follower, follow: follow && { ...follow } })
    follower = clip
    ref = clip.motionFollow?.enabled ? clip.motionFollow.source : undefined
  }
  return layers
}

/** 只在离屏快照上调用。即使来源隐藏或当前帧没有记录，JavaScript 仍可查询其他帧。 */
export async function prepareEffectSubjectTracks(
  effects: readonly Effect[],
  clips: readonly Clip[],
  getMedia: GetMedia,
  prepareMedia?: (media: Media) => Promise<void>,
  signal?: AbortSignal,
) {
  const sources = new Set<string>()
  if (!effects.some((effect) => effect.runtime.subjectTrackParamKeys?.length)) return sources
  const byId = new Map(clips.map((clip) => [clip.id, clip]))
  for (const effect of effects) {
    const keys = effect.runtime.subjectTrackParamKeys
    if (!keys?.length) continue
    const pinned = new Map<string, Layer[]>()
    for (const key of keys) {
      try {
        const raw = effect.effectParams?.[key]
        const binding = normalizeSubjectTrackBinding(raw)
        if (raw !== undefined && !binding) throw new Error('主体轨迹绑定格式无效')
        const layers: Layer[] = []
        for (const { clip, media, track, settings, follower, follow } of resolveChain(
          binding,
          (id) => byId.get(id),
          getMedia,
          true,
        )) {
          signal?.throwIfAborted()
          if (!media.runtime.bunny?.bunnyMedia) await prepareMedia?.(media)
          const video = media.runtime.bunny?.bunnyMedia
          if (!video) throw new Error('找不到跟踪来源视频 ' + clip.id)
          await video.ready
          signal?.throwIfAborted()
          const { width, height } = video
          if (!(width > 0 && height > 0)) throw new Error('跟踪来源尺寸无效 ' + clip.id)
          const { boxAt, index } = await waitTrackSampler(
            media,
            track,
            settings,
            follower ? undefined : { width, height },
          )
          signal?.throwIfAborted()
          const ref =
            follower && follow?.followSize
              ? sizeReference(follower, clip, index, follow.sizeReferenceFrame)
              : undefined
          const reference = ref === undefined ? undefined : boxAt(ref)
          layers.push({
            clip,
            width,
            height,
            sample(at) {
              const box = boxAt(at)
              if (box) return { box, scale: followScale(box, reference) }
            },
          })
          sources.add(clip.id)
        }
        pinned.set(key, layers)
      } catch (cause) {
        signal?.throwIfAborted()
        throw new Error(
          `效果 ${effect.id} 参数 ${key}：${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        )
      }
    }
    effect.runtime.pinnedSubjectTracks = pinned
  }
  return sources
}

function previewChain(
  binding: SubjectTrackBinding | undefined,
  getClip: GetClip,
  getMedia: GetMedia,
): Layer[] {
  return resolveChain(binding, getClip, getMedia, false).map(
    ({ clip, media, track, settings, follower, follow }) => {
      const video = media.runtime.bunny?.bunnyMedia
      return {
        clip,
        width: video?.width ?? 0,
        height: video?.height ?? 0,
        sample(at) {
          if (!video?.width || !video.height) return
          const result = peekTrackSample(media, track, at, settings, follower ? undefined : video)
          if (typeof result === 'string') return
          const ref =
            follower && follow?.followSize
              ? sizeReference(follower, clip, result.index, follow.sizeReferenceFrame)
              : undefined
          return {
            box: result.box,
            scale: followScale(result.box, ref === undefined ? undefined : result.boxAt(ref)),
          }
        },
      }
    },
  )
}

interface Projection {
  canvasWidth: number
  canvasHeight: number
  outputWidth: number
  outputHeight: number
}

function project(
  layers: readonly Layer[],
  frame: number,
  current: boolean,
  size: Projection,
): SubjectTrackSample {
  const target = layers[0]
  if (!target) return { assigned: false, active: false }
  const index = timelineFrameToSourceFrame(target.clip, frame)
  const box = index === undefined ? undefined : target.sample(index)?.box
  if (!box || !target.width || !target.height) return { assigned: true, active: false }

  // Current preview includes live overlays. For JavaScript seeks, compose the ancestors
  // from the outermost valid source down, applying each scale only to its child.
  let visual = getCanvasVisual(target.clip)
  if (!current) {
    const parents = []
    for (let i = 1; i < layers.length; i++) {
      const parent = layers[i]
      const at = timelineFrameToSourceFrame(parent.clip, frame)
      const sample = at === undefined ? undefined : parent.sample(at)
      if (!sample || !parent.width || !parent.height) break
      parents.push({ parent, ...sample })
    }
    visual = resolveRenderConfigAtFrame(layers[parents.length].clip, frame).visual
    for (let i = parents.length - 1; i >= 0; i--) {
      const { parent, box: anchor, scale } = parents[i]
      const origin = projectTrackCenter(anchor, parent.width, parent.height, visual)
      const local = resolveRenderConfigAtFrame(layers[i].clip, frame).visual
      visual = {
        ...local,
        x: local.x + origin.x,
        y: local.y + origin.y,
        width: local.width * scale,
        height: local.height * scale,
      }
    }
  }
  const center = projectTrackCenter(box, target.width, target.height, visual)
  return {
    assigned: true,
    active: true,
    u: 0.5 + center.x / size.canvasWidth,
    v: 0.5 + center.y / size.canvasHeight,
    width: ((box[2] / target.width) * visual.width * size.outputWidth) / size.canvasWidth,
    height: ((box[3] / target.height) * visual.height * size.outputHeight) / size.canvasHeight,
    rotation: visual.rotation,
  }
}

/** 单个效果一次 render 独享预算与缓存，暂停重绘时也不复用旧数据。 */
export function resolveEffectSubjectTracks(
  item: Effect,
  timelineFrame: number,
  getClip: GetClip,
  getMedia: GetMedia,
  size: Projection,
): EffectSubjectTracks | undefined {
  const keys = item.runtime.subjectTrackParamKeys
  if (!keys?.length) return
  let remaining = MAX_SUBJECT_TRACK_QUERIES
  const queries = new Map<string, (frame: number) => SubjectTrackSample>()
  const current = Object.fromEntries(
    keys.map((key) => {
      const binding = normalizeSubjectTrackBinding(item.effectParams?.[key])
      const preview = item.runtime.smoothingPreview
      if (binding && preview?.key === key) Object.assign(binding, preview.settings)
      const layers =
        item.runtime.pinnedSubjectTracks?.get(key) ?? previewChain(binding, getClip, getMedia)
      const sample = project(layers, timelineFrame, true, size)
      const cache = new Map([[timelineFrame, sample]])
      queries.set(key, (frame) => {
        const cached = cache.get(frame)
        if (cached) return cached
        if (remaining <= 0)
          throw new RangeError(`主体轨迹每次渲染最多查询 ${MAX_SUBJECT_TRACK_QUERIES} 个额外采样点`)
        remaining--
        const point = project(layers, frame, false, size)
        cache.set(frame, point)
        return point
      })
      return [key, sample]
    }),
  )
  return {
    current,
    sampleAt(key, frame) {
      if (!Number.isSafeInteger(frame)) throw new TypeError('主体轨迹需要安全整数帧')
      const query = queries.get(key)
      if (!query) throw new Error('未知主体轨迹参数')
      return query(frame)
    },
  }
}
