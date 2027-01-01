import { assetFiles } from '@/core/asset/files'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
import type { Box } from '../../ai/tracking/track'
import type { CallContext } from '../../runtime/execution'
import { frame } from '../../shared/frames'
import { check } from '../../shared/protocol'
import { fileContext } from '../access'
import { current, type SourceSnapshot } from '../snapshots/clips'

/** 就绪时同步取得原文件。只有等待就绪才需要在取文件前重新核对授权和素材归属。
 * 之后只交付 File 和本次分析的元数据，迭代、重试和收尾均不再访问素材库。
 */
async function analysisFile<T>(
  { execution, assertActive }: CallContext,
  resolve: () => UnifiedMediaItemData,
  describe: (asset: UnifiedMediaItemData, media: BunnyMedia) => T,
) {
  assertActive()
  let asset = resolve()
  if (asset.mediaStatus !== 'ready') {
    const { id } = asset
    await execution.store.ensureMediaReady(id, execution.signal)
    assertActive()
    asset = resolve()
    check(asset.id === id, '素材已变化，请重新读取', 'clip_changed')
  }
  const media = asset.runtime.bunny?.bunnyMedia
  check(asset.mediaStatus === 'ready' && media, '素材不可用', 'asset_not_ready')
  const metadata = describe(asset, media)
  const file = media.getOriFile()
  check(file, '素材不可用', 'asset_not_ready')
  return { ...metadata, file }
}

export function videoSource(ctx: CallContext, path: unknown) {
  check(typeof path === 'string' && path.startsWith('/'), '需要工程绝对路径', 'path_invalid')
  const fs = fileContext(ctx)
  return analysisFile(
    ctx,
    () => {
      const { asset } = assetFiles.visualFile(fs, path)
      check(asset.mediaType === 'video', '仅支持视频', 'unsupported_asset_type')
      return asset
    },
    (asset, media) => {
      const { width, height, clockwiseRotation: rotation } = media
      check(width && height, '素材不可用', 'asset_not_ready')
      return { source: { width, height, rotation }, duration: asset.duration ?? 0 }
    },
  )
}

export function audioSource(ctx: CallContext, path: unknown) {
  check(typeof path === 'string' && path.startsWith('/'), '需要工程绝对路径', 'path_invalid')
  const fs = fileContext(ctx)
  return analysisFile(
    ctx,
    () => assetFiles.audioFile(fs, path).asset,
    (asset, media) => {
      check(asset.duration, '音频素材未就绪', 'asset_not_ready')
      check(media.getAudioTrackInfo(), '当前素材没有可解码的音频轨道', 'unsupported_asset_type')
      return { duration: asset.duration, seconds: media.duration }
    },
  )
}

export function sceneSource(ctx: CallContext, snapshot: SourceSnapshot) {
  check(snapshot.mediaType === 'video', '分镜仅支持视频', 'unsupported_clip_type')
  return analysisFile(
    ctx,
    () => current(ctx.execution.store, snapshot),
    () => ({ range: snapshot.range }),
  )
}

export function sourceRange(input: { start?: unknown; stop?: unknown }, duration: number) {
  const { start = 0, stop = duration } = input
  check(
    frame(start) && frame(stop) && start < stop && stop <= duration,
    '需要 0 ≤ start < stop ≤ 素材帧数',
    'invalid_range',
  )
  return { start, stop }
}

export function parseSubjectBox(box: unknown, width: number, height: number): Box {
  check(
    Array.isArray(box) && box.length === 4 && box.every(Number.isFinite),
    '需要 [x,y,width,height]',
  )
  const [x, y, w, h] = box
  check(
    x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height,
    '跟踪框为空或越界',
    'invalid_range',
  )
  return [x, y, w, h]
}
