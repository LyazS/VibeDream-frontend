import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { isEqual } from 'lodash'
import { isCustomEffectDirectory, resolveLibraryEntry } from '@/core/asset/files/libraryFileView'
import { isMediaAsset } from '@/core/asset/types'
import { CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES } from '@/core/custom-effects/types'
import { useUnifiedStore } from '@/core/unifiedStore'
import {
  validateTrackCompatibility,
  buildTimelineItemFromMedia,
  ensureMediaReadyForInsert,
  createTimelineCommandHelpers,
  executeSingleCommand,
} from '../tools/timelineEditShared'
import { ClipPropertyEditService } from '../tools/clip-property/ClipPropertyEditService'
import { frame } from './project'
import { check, PtcError, record } from './protocol'
import type { ClipRef, CompileResult } from './sdk.generated'

type Store = ReturnType<typeof useUnifiedStore>
function track(store: Store, id: unknown) {
  check(typeof id === 'string')
  const t = store.getTrack(id)
  check(t, '目标轨道不存在', 'track_not_found')
  return t
}
export async function insert(store: Store, path: unknown, opts: unknown, verify: () => void) {
  check(typeof path === 'string' && path.startsWith('/'), '需要绝对路径', 'path_invalid')
  record(opts, ['trackId', 'start', 'sourceStart', 'sourceStop', 'duration'])
  const { trackId, start } = opts
  check(typeof trackId === 'string' && frame(start))
  const t = track(store, trackId)
  const entry = resolveLibraryEntry(path)
  if (entry.kind === 'directory') {
    check(isCustomEffectDirectory(entry.directory), '需要媒体或效果包', 'unsupported_asset_type')
    check(t.type === 'effect', '效果包只能放入效果轨道', 'invalid_track_type')
    const { duration = CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES } = opts
    check(
      frame(duration) &&
        duration > 0 &&
        frame(start + duration) &&
        !('sourceStart' in opts || 'sourceStop' in opts),
    )
    try {
      const item = await store.createCustomEffectItem(
        entry.directory.id,
        trackId,
        start,
        duration,
        () => {
          verify()
          const current = resolveLibraryEntry(path)
          check(
            track(store, trackId) === t &&
              current.kind === 'directory' &&
              current.directory.id === entry.directory.id,
            '轨道或效果包已变化',
            'match_failed',
          )
        },
      )
      return item.id
    } catch (error) {
      verify()
      if (error instanceof PtcError) throw error
      throw new PtcError('effect_package_invalid', '效果包组装失败')
    }
  }
  check(!('duration' in opts))
  const { asset } = entry
  check(
    isMediaAsset(asset) && asset.mediaType !== 'unknown',
    '需要视频、音频或图片',
    'unsupported_asset_type',
  )
  check(
    validateTrackCompatibility(t.type, asset.mediaType),
    '素材与轨道类型不匹配',
    'invalid_track_type',
  )
  const mediaItem = await ensureMediaReadyForInsert(asset.id).catch(() => undefined)
  verify()
  const current = resolveLibraryEntry(path)
  check(
    track(store, trackId) === t && current.kind === 'asset' && current.asset.id === asset.id,
    '轨道或素材已变化',
    'match_failed',
  )
  check(mediaItem?.mediaStatus === 'ready' && mediaItem.duration, '素材尚未就绪', 'asset_not_ready')
  const { sourceStart = 0, sourceStop = mediaItem.duration } = opts
  check(
    frame(sourceStart) &&
      frame(sourceStop) &&
      sourceStop > sourceStart &&
      sourceStop <= mediaItem.duration &&
      frame(start + (sourceStop - sourceStart)),
    '源区间越界',
    'invalid_source_range',
  )
  const next: UnifiedTimelineItemData = buildTimelineItemFromMedia({
    mediaItem,
    trackId,
    timelineStartTime: start,
    clipStart: sourceStart,
    clipEnd: sourceStop,
  })
  // SDK 是同步接口，插入后应立即可编辑。使用已解析的尺寸和区间，避免异步初始化时重置为整段。
  next.runtime.isInitialized = true
  const source = mediaItem.source
  const hash = mediaItem.content.contentSha256
  await executeSingleCommand(
    createTimelineCommandHelpers().createAddTimelineItemCommand(next, () => {
      verify()
      const file = resolveLibraryEntry(path)
      const item = store.getMediaItem(asset.id)
      check(
        track(store, trackId) === t &&
          file.kind === 'asset' &&
          file.asset.id === asset.id &&
          item?.source === source &&
          item.content.contentSha256 === hash,
        '插入前素材或轨道已变化',
        'match_failed',
      )
    }),
  )
  return next.id
}

export async function move(store: Store, base: ClipRef, opts: unknown) {
  record(opts, ['trackId', 'start'])
  const { trackId = base.trackId, start } = opts
  check(typeof trackId === 'string' && frame(start) && frame(start + (base.stop - base.start)))
  const target = track(store, trackId)
  check(
    base.kind === 'custom-effect'
      ? target.type === 'effect'
      : validateTrackCompatibility(target.type, base.mediaType),
    '目标轨道类型不匹配',
    'invalid_track_type',
  )
  if (trackId === base.trackId && start === base.start) return false
  if (base.kind === 'custom-effect') await store.moveCustomEffectItem(base.id, start, trackId)
  else await store.moveTimelineItemWithHistory(base.id, start, trackId)
  return true
}
export async function resize(store: Store, base: ClipRef, opts: unknown) {
  record(opts, ['start', 'stop'])
  const n = Object.keys(opts).length
  check(n === 1 || (n === 2 && base.kind === 'custom-effect'))
  const { start = base.start, stop = base.stop } = opts
  check(frame(start) && frame(stop) && stop > start, '区间无效', 'invalid_range')
  if (start === base.start && stop === base.stop) return false
  if (base.kind === 'custom-effect') {
    await store.resizeCustomEffectItem(base.id, { timelineStartTime: start, timelineEndTime: stop })
  } else {
    const item = store.getTimelineItem(base.id)!
    if (base.mediaType !== 'image') {
      const { clipStartTime: a, clipEndTime: b } = item.timeRange
      const speed = (b - a) / (base.stop - base.start)
      const from = a + Math.round((start - base.start) * speed)
      const to = b + Math.round((stop - base.stop) * speed)
      const duration = store.getMediaItem(item.mediaItemId)?.duration
      check(
        duration && from >= 0 && from < to && to <= duration,
        '裁切超出素材范围',
        'invalid_source_range',
      )
    }
    const ok = await (start !== base.start
      ? store.trimTimelineItemWithHistory(base.id, 'start', start)
      : store.trimTimelineItemWithHistory(base.id, 'end', stop))
    check(ok, '无法修改当前片段', 'clip_changed')
  }
  return true
}
export async function update(base: ClipRef, patch: unknown, beforeCommit: () => void) {
  check(patch && typeof patch === 'object' && !Array.isArray(patch) && Object.keys(patch).length)
  const apply = patch as Record<string, unknown>
  const match: Record<string, unknown> = Object.create(null)
  for (const key of Object.keys(apply)) {
    const [group, ...parts] = key.split('.')
    check(
      group === 'visual' || group === 'audio' || group === 'effect',
      '未知属性',
      'invalid_property',
    )
    check(Object.hasOwn(base, group), '请先读取 ' + group + ' 属性组', 'missing_group')
    let current: unknown = base
    for (const part of group === 'effect'
      ? ['effect', 'params', parts.join('.')]
      : [group, ...parts]) {
      check(
        current && typeof current === 'object' && Object.hasOwn(current, part),
        '未知属性 ' + key,
        'invalid_property',
      )
      current = (current as Record<string, unknown>)[part]
    }
    match[key] = current
  }
  const result = await new ClipPropertyEditService().updateClipProperties({
    clipId: base.id,
    match,
    apply,
    beforeCommit,
  })
  return !isEqual(result.before, result.after)
}

export async function compile(
  store: Store,
  path: unknown,
  verify: () => void,
): Promise<CompileResult> {
  check(typeof path === 'string' && path.startsWith('/'))
  const entry = resolveLibraryEntry(path)
  check(
    entry.kind === 'directory' && isCustomEffectDirectory(entry.directory),
    '需要效果包根目录',
    'not_an_effect_package',
  )
  try {
    const result = await store.recompileCustomEffectPackage(entry.directory.id)
    verify()
    const failures = [...new Set(result.failures.map((f) => f.message).filter(Boolean))].map(
      (message) => ({ message }),
    )
    return { compiledItemCount: result.compiledItemIds.length, failures, compileSkipped: null }
  } catch (error) {
    verify()
    const message = error instanceof Error ? error.message : String(error)
    const skipped = message.includes('预览渲染器未初始化')
    return {
      compiledItemCount: 0,
      failures: skipped ? [] : [{ message }],
      compileSkipped: skipped ? 'renderer_not_ready' : null,
    }
  }
}
