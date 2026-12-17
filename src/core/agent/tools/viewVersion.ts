import { SMOOTHING_VERSION } from '@/core/tracking/smoothingConfig'
import { normalizeSubjectTrackBinding } from '@/core/custom-effects/config'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { useUnifiedStore } from '@/core/unifiedStore'
import type { VisualOrigin } from '../visualObservation'
import { viewError, staleObservation } from './viewShared'

function versionHash(inputs: unknown[]) {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(inputs))))
}

// ImageBitmap 和以不可变 File 构建的解码器在就绪期间只读。重载或重新解码后
// 无法证明是同一份内容，要求重新观察。WeakMap 不延长素材的生命周期。
const resources = new WeakMap<object, string>()
function resourceId(resource: object) {
  let id = resources.get(resource)
  if (!id) {
    id = crypto.randomUUID()
    resources.set(resource, id)
  }
  return id
}

export function mediaVersion(media: UnifiedMediaItemData) {
  if (media.mediaStatus === 'missing') throw viewError('file_missing', '请先恢复原始媒体文件。')
  const bunny = media.runtime.bunny
  const resource = media.mediaType === 'video' ? bunny?.bunnyMedia : bunny?.imageClip
  if (!resource) throw staleObservation()
  return versionHash([
    media.id,
    media.mediaType,
    media.content,
    media.duration,
    media.source && resourceId(media.source),
    media.source?.type === 'linked-file' ? media.source.record : undefined,
    resourceId(resource),
    resource.width,
    resource.height,
    bunny?.bunnyMedia?.clockwiseRotation,
  ])
}

type Store = ReturnType<typeof useUnifiedStore>

function staleTimeline(imageId: string | undefined, reason: string) {
  const subject = imageId ? `imageId=${imageId} 已过期` : '本次时间轴观察已失效'
  return viewError(
    'observation_stale',
    `${subject}，${reason}。请重新调用 view_timeline 获取新的 imageId 后再试。`,
  )
}

/** 与离屏快照在同一个同步调用栈读取。播放头、选择及插值后的 runtime 均不参与。 */
export function timelineVersion(store: Store) {
  const tracks = store.tracks.map(({ id, isVisible }) => [id, isVisible])
  const hidden = new Set(store.tracks.filter((t) => !t.isVisible).map((t) => t.id))
  const media = new Map<string, string>()
  // 跟踪来源即使隐藏，也能改变已观察的画面。只将实际引用的轨迹版本纳入校验。
  const byId = new Map(store.timelineItems.map((clip) => [clip.id, clip]))
  function trackVersion(binding: { clipId: string; subjectTrackId?: string } | undefined) {
    if (!binding?.subjectTrackId) return
    const clip = byId.get(binding.clipId)
    if (clip?.mediaType !== 'video') return
    return store
      .getMediaItem(clip.mediaItemId)
      ?.metadata?.subjectTracks?.find((track) => track.id === binding.subjectTrackId)?.dataHash
  }
  const items = store.timelineItems
    .filter((item) => item.mediaType !== 'audio')
    .map((item) => {
      const { id, trackId, mediaType, mediaItemId, timeRange, baseRenderConfig, animation } = item
      if (!hidden.has(trackId) && !media.has(mediaItemId)) {
        const asset = store.getMediaItem(mediaItemId)
        if (!asset) throw viewError('file_missing', '时间轴引用的素材不存在。')
        media.set(mediaItemId, mediaVersion(asset))
      }
      const motion = item.motionFollow?.enabled ? item.motionFollow.source : undefined
      return {
        id,
        trackId,
        mediaType,
        mediaItemId,
        timeRange,
        baseRenderConfig,
        animation,
        motion: item.motionFollow,
        trackVersion: trackVersion(motion),
      }
    })
  const recompiles = new Set<string>()
  const effects = store.customEffectItems.map(
    ({ id, trackId, effectDirectoryId, timeRange, effectParams, runtime }) => {
      if (runtime.recompileId) recompiles.add(runtime.recompileId)
      const subjectVersions = Object.values(effectParams ?? {})
        .map((value) => trackVersion(normalizeSubjectTrackBinding(value)))
        .filter(Boolean)
      return { id, trackId, effectDirectoryId, timeRange, effectParams, subjectVersions }
    },
  )
  const { width, height } = store.videoResolution
  return {
    source: {
      kind: 'timeline' as const,
      projectId: store.projectId,
      recompileVersion: [...recompiles].sort().join(',') || undefined,
    },
    version: versionHash([
      SMOOTHING_VERSION,
      store.projectId,
      width,
      height,
      tracks,
      items,
      [...media],
      effects,
    ]),
  }
}

/** 在离屏截帧前检查整包重编译，即使新包编译失败也能说明旧图过期的原因。 */
export function verifyTimelineVersion(
  previous: VisualOrigin,
  current: ReturnType<typeof timelineVersion>,
  imageId?: string,
) {
  if (previous.source.kind !== 'timeline') throw staleObservation()
  const { recompileVersion } = current.source
  if (recompileVersion && recompileVersion !== previous.source.recompileVersion)
    throw staleTimeline(imageId, '时间轴引用的效果包已重新编译')
  if (previous.source.recompileVersion !== recompileVersion || previous.version !== current.version)
    throw staleTimeline(imageId, '时间轴画面已变化或无法验证原画面')
}
