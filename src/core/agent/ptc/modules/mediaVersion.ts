import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { useUnifiedStore } from '@/core/unifiedStore'
import { PtcError } from '../shared/protocol'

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
  if (media.mediaStatus === 'missing')
    throw new PtcError('asset_not_ready', '请先恢复原始媒体文件。')
  const bunny = media.runtime.bunny
  const resource = media.mediaType === 'video' ? bunny?.bunnyMedia : bunny?.imageClip
  if (!resource) throw new PtcError('clip_changed', '素材内容已变化或无法读取')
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

/** 与离屏快照在同一个同步调用栈读取。播放头、选择以及未提交的预览值均不参与。 */
export function timelineVersion(store: Store) {
  const tracks = store.tracks.map(({ id, isVisible }) => [id, isVisible])
  const hidden = new Set(store.tracks.filter((t) => !t.isVisible).map((t) => t.id))
  const media = new Map<string, string>()
  const items = store.timelineItems
    .filter((item) => item.mediaType !== 'audio')
    .map((item) => {
      const { id, trackId, mediaType, mediaItemId, timeRange, baseRenderConfig } = item
      if (!hidden.has(trackId) && !media.has(mediaItemId)) {
        const asset = store.getMediaItem(mediaItemId)
        if (!asset) throw new PtcError('asset_not_ready', '时间轴引用的素材不存在。')
        media.set(mediaItemId, mediaVersion(asset))
      }
      return {
        id,
        trackId,
        mediaType,
        mediaItemId,
        timeRange,
        baseRenderConfig,
      }
    })
  const recompiles = new Set<string>()
  const effects = store.customEffectItems.map(
    ({ id, trackId, effectDirectoryId, timeRange, effectParams, runtime }) => {
      if (runtime.recompileId) recompiles.add(runtime.recompileId)
      return { id, trackId, effectDirectoryId, timeRange, effectParams }
    },
  )
  const { width, height } = store.videoResolution
  return versionHash([
    store.projectId,
    width,
    height,
    tracks,
    items,
    [...media],
    effects,
    [...recompiles].sort(),
  ])
}
