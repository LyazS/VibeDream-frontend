import { SnapshotStore } from './snapshotStore'
import { convertTime, createProjectSnapshots, frame } from './project'
import { createTrackSnapshots } from './tracks'
import { createCurves } from './curves'
import { insert, move, resize, update, compile } from './timeline'
import type { Request, Response } from './protocol'
import { formatDirectoryPath, getAssetPath } from '@/core/asset/files/libraryFileView'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import { getSupportedClipPropertyGroups } from '@/core/property-system/catalog'
import { sampleClipGroup, resolveEffectParams } from '@/core/property-system/clipSnapshot'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { clipSpan } from '@/core/tracking/track'
import { areUnifiedTimeRangesEqual } from '@/core/types/timeRange'
import { useUnifiedStore } from '@/core/unifiedStore'
import { resolveClipCut, resolveSplitCuts, sourceSceneCuts } from '@/core/utils/clipCut'
import { detectSceneCuts } from '@/core/utils/sceneDetection'
import { startSceneDetectionProgress } from '../tools/sceneDetectionProgress'
import { check, PtcError, record } from './protocol'
import type { Change, ClipRef, ClipGroup, SceneCuts, SubjectTrackRef } from './sdk.generated'

type Store = ReturnType<typeof useUnifiedStore>
type Item = UnifiedTimelineItemData | CustomEffectTimelineItemData

function reference(item: Item): ClipRef {
  const {
    id,
    trackId,
    timeRange: { timelineStartTime: start, timelineEndTime: stop },
  } = item
  return 'mediaType' in item
    ? { id, trackId, start, stop, kind: 'clip', mediaType: item.mediaType }
    : { id, trackId, start, stop, kind: 'custom-effect' }
}

export function clips(store: Store, opts: unknown = {}) {
  record(opts, ['trackIds', 'kind', 'mediaType', 'start', 'stop'])
  const { trackIds, kind, mediaType, start = 0, stop } = opts
  check(kind === undefined || kind === 'clip' || kind === 'custom-effect')
  check(
    mediaType === undefined ||
      mediaType === 'video' ||
      mediaType === 'audio' ||
      mediaType === 'image',
  )
  check(
    frame(start) && (stop === undefined || (frame(stop) && stop > start)),
    '需要合法的工程帧区间',
    'invalid_range',
  )
  const order = new Map(store.tracks.map((t, i) => [t.id, i]))
  if (trackIds !== undefined) {
    check(
      Array.isArray(trackIds) &&
        trackIds.length &&
        trackIds.every((id) => typeof id === 'string' && id.trim()),
    )
    check(
      trackIds.every((id) => order.has(id)),
      '轨道不存在',
      'track_not_found',
    )
  }
  return [...store.timelineItems, ...store.customEffectItems]
    .map(reference)
    .filter(
      (c) =>
        (!trackIds || trackIds.includes(c.trackId)) &&
        (!kind || kind === c.kind) &&
        (!mediaType || (c.kind === 'clip' && c.mediaType === mediaType)) &&
        c.stop > start &&
        (stop === undefined || c.start < stop),
    )
    .sort(
      (a, b) =>
        order.get(a.trackId)! - order.get(b.trackId)! ||
        a.start - b.start ||
        a.id.localeCompare(b.id),
    )
}

function capture(store: Store, item: UnifiedTimelineItemData) {
  const { id, trackId, mediaItemId, mediaType } = item
  const media = store.getMediaItem(mediaItemId)
  return {
    id,
    trackId,
    mediaItemId,
    mediaType,
    range: { ...item.timeRange },
    item: new WeakRef(item),
    source: media && new WeakRef(media.source),
    hash: media?.content.contentSha256,
  }
}
type Snapshot = ReturnType<typeof capture>

function current(store: Store, snapshot: Snapshot) {
  const item = store.getTimelineItem(snapshot.id)
  const media = store.getMediaItem(snapshot.mediaItemId)
  check(
    item &&
      item === snapshot.item.deref() &&
      item.trackId === snapshot.trackId &&
      item.mediaType === snapshot.mediaType &&
      item.mediaItemId === snapshot.mediaItemId &&
      media?.source === snapshot.source?.deref() &&
      media?.content.contentSha256 === snapshot.hash &&
      areUnifiedTimeRangesEqual(item.timeRange, snapshot.range),
    '片段或来源已变化，请重新读取',
    'clip_changed',
  )
  check(item.timelineStatus === 'ready', '片段尚未就绪', 'clip_not_ready')
  return item
}

export function createSnapshots() {
  const snapshots = new SnapshotStore()
  const { allocate } = snapshots
  const project = createProjectSnapshots(snapshots)
  const tracks = createTrackSnapshots(snapshots)
  const curves = createCurves(snapshots)
  const details = snapshots.table<{ value: ClipRef; identity: WeakRef<Item>; options?: unknown }>()
  function link(store: Store, value: ClipRef, ref = allocate(), options?: unknown) {
    const item = store.getTimelineItem(value.id) ?? store.getCustomEffectItem(value.id)
    check(item, '片段不存在', 'clip_not_found')
    details.set(ref, {
      identity: new WeakRef(item),
      value: JSON.parse(JSON.stringify(value)),
      options,
    })
    return ref
  }
  function list(store: Store, value: ClipRef[]) {
    return { value, links: value.map((c, i) => ({ path: [i], ref: link(store, c) })) }
  }
  function lookup(store: Store, ref: number | null | undefined, full = true) {
    const captured = details.get(ref ?? 0)
    check(captured && (!full || captured.options), '需要当前环境的原始片段快照', 'invalid_snapshot')
    const { value, identity } = captured
    const item = store.getTimelineItem(value.id) ?? store.getCustomEffectItem(value.id)
    check(item, '片段已删除', 'clip_not_found')
    const range = reference(item)
    check(
      item === identity.deref() &&
        range.trackId === value.trackId &&
        range.start === value.start &&
        range.stop === value.stop,
      '片段已变化',
      'clip_changed',
    )
    const source = originals.get(ref!)
    if (source && source !== 'effect') current(store, source)
    return captured
  }
  const originals = snapshots.table<Snapshot | 'effect'>()
  const scenes = snapshots.table<number>()
  async function get(store: Store, id: unknown, opts: unknown = {}) {
    check(typeof id === 'string' && id.trim())
    record(opts, ['groups', 'at'])
    const item = store.getTimelineItem(id) ?? store.getCustomEffectItem(id)
    check(item, '片段不存在', 'clip_not_found')
    const base = reference(item)
    const supported: readonly ClipGroup[] =
      'mediaType' in item ? getSupportedClipPropertyGroups(item.mediaType) : ['effect']
    const { groups = supported, at } = opts
    check(
      Array.isArray(groups) && groups.every((g) => supported.includes(g)),
      '片段不支持该属性组',
      'group_not_supported',
    )
    const duration = base.stop - base.start
    const ref = allocate()
    if (!('mediaType' in item)) {
      check(at === undefined)
      const dir = item.effectDirectoryId
      const path = store.getDirectory(dir) ? formatDirectoryPath(dir) : null
      const value = { ...base, duration, path }
      if (groups.includes('effect')) {
        const definitions = await store.getCustomEffectParamDefinitions(dir)
        Object.assign(value, {
          effect: { definitions, params: resolveEffectParams(definitions, item.effectParams) },
        })
      }
      check(item === store.getCustomEffectItem(id), '效果已删除', 'clip_changed')
      link(store, value, ref, opts)
      originals.set(ref, 'effect')
      return { ref, value }
    }
    check(at === undefined || frame(at), '需要非负工程帧', 'invalid_time')
    const sample = Math.max(base.start, Math.min(base.stop, at ?? store.currentFrame))
    const snapshot = capture(store, item)
    const media = store.getMediaItem(item.mediaItemId)
    const value = {
      ...base,
      duration,
      path: media ? getAssetPath(media) : null,
      ...(item.mediaType === 'image'
        ? {}
        : { sourceStart: snapshot.range.clipStartTime, sourceStop: snapshot.range.clipEndTime }),
    }
    for (const group of groups) {
      const props = sampleClipGroup(item, group, sample)
      check(props, '片段属性尚未就绪', 'clip_not_ready')
      Object.assign(value, { [group]: props })
    }
    if (item.mediaType === 'video') {
      const subjectTracks: SubjectTrackRef[] = []
      if (media?.metadata?.subjectTracks?.length) {
        const { trackIntersectsClip } = await import('@/core/tracking/trackCache')
        for (const track of media.metadata.subjectTracks) {
          if (await trackIntersectsClip(media, track, clipSpan(snapshot.range)))
            subjectTracks.push({ id: track.id, name: track.name, reviewCount: track.reviewCount })
        }
        current(store, snapshot)
      }
      Object.assign(value, { subjectTracks })
    }
    link(store, value, ref, opts)
    originals.set(ref, snapshot)
    return { ref, value }
  }

  function read(ref: number | null | undefined) {
    const snapshot = ref && originals.get(ref)
    check(snapshot, '需要当前环境中 clip.get 返回的原始对象', 'invalid_snapshot')
    check(snapshot !== 'effect', '效果片段不支持此操作', 'unsupported_clip_type')
    return snapshot
  }

  async function detect(
    store: Store,
    ref: number,
    signal: AbortSignal,
    subcallId: string,
    assertActive: () => void,
  ) {
    const snapshot = read(ref)
    const item = current(store, snapshot)
    check(item.mediaType === 'video', '分镜仅支持视频', 'unsupported_clip_type')
    const progress = startSceneDetectionProgress(subcallId, signal)
    try {
      const frames = await detectSceneCuts(item, store.getMediaItem(item.mediaItemId), {
        signal,
        ...progress.callbacks,
      })
      assertActive()
      current(store, snapshot)
      const value: SceneCuts = {
        timeBase: 'source',
        frames: sourceSceneCuts(snapshot.range, frames),
      }
      const next = allocate()
      scenes.set(next, ref)
      return { value, ref: next }
    } catch (error) {
      assertActive()
      current(store, snapshot)
      if (error instanceof PtcError) throw error
      throw new PtcError('analysis_failed', '分镜检测失败')
    } finally {
      progress.dispose()
    }
  }

  async function split(
    store: Store,
    refs: (number | null)[],
    cuts: unknown,
    assertActive: () => void,
    changes: Change[],
  ) {
    const snapshot = read(refs[0])
    current(store, snapshot)
    if (refs[1])
      check(scenes.get(refs[1]) === refs[0], '检测结果不属于这个片段快照', 'invalid_snapshot')
    record(cuts, ['timeBase', 'frames'])
    const { timeBase, frames } = cuts
    check(timeBase === 'timeline' || timeBase === 'source')
    const timed = snapshot.mediaType !== 'image'
    check(timed || timeBase === 'timeline', '图片只接受工程帧', 'unsupported_clip_type')
    check(
      Array.isArray(frames) && frames.length && frames.every(frame),
      '需要非空整数切点',
      'invalid_split_time',
    )
    const result = resolveSplitCuts(snapshot.range, frames, timeBase, timed)
    check(result.cuts, '切点越界或变速换算后重合', 'invalid_split_time')
    const ids = await store.splitTimelineItemAtTimeWithHistory(snapshot.id, result.cuts, () => {
      assertActive()
      current(store, snapshot)
    })
    check(ids, '无法切分当前片段', 'clip_changed')
    changes.push({
      tool: 'clip.split',
      summary: '切分为 ' + ids.length + ' 个片段',
      clipIds: [...ids],
      undoable: true,
    })
    return ids.map((id) => {
      const item = store.getTimelineItem(id)
      check(item, '切分已提交，请重新读取时间轴', 'clip_changed')
      return reference(item)
    })
  }
  function overlap(store: Store, base: ClipRef) {
    const other = clips(store, {
      trackIds: [base.trackId],
      start: base.start,
      stop: base.stop,
    }).filter((item) => item.id !== base.id)
    return other.length
      ? { warning: '同轨道存在重叠片段', overlapClipIds: other.map((c) => c.id) }
      : {}
  }
  async function invoke(
    store: Store,
    req: Request,
    verify: () => void,
    changes: Change[],
  ): Promise<Response> {
    const { name, refs, args } = req
    const [first, second, third] = args
    const ref = refs[0]
    if (name.startsWith('project.')) return project(store, req, changes, verify)
    if (name.startsWith('keyframes.')) return curves(store, req, changes, verify)
    if (name === 'time.resolveCut') {
      const snap = read(ref)
      check(snap.mediaType !== 'image', '静态图像无源区间', 'unsupported_clip_type')
      check(second === 'source' || second === 'timeline')
      const r = snap.range
      const [start, stop] =
        second === 'source'
          ? [r.clipStartTime, r.clipEndTime]
          : [r.timelineStartTime, r.timelineEndTime]
      check(frame(third) && third >= start && third <= stop, '换算帧越界', 'invalid_range')
      return { value: resolveClipCut(r, third, second) }
    }
    if (name.startsWith('time.')) return { value: convertTime(name, first) }
    if (name === 'effects.compile') return { value: await compile(store, first, verify) }
    if (name === 'timeline.clips') return list(store, clips(store, first))
    if (name === 'clip.split') return list(store, await split(store, refs, second, verify, changes))
    if (name === 'timeline.insert') {
      const id = await insert(store, first, second, verify)
      const change: Change = { tool: name, clipIds: [id], summary: '插入片段', undoable: true }
      changes.push(change)
      const item = store.getTimelineItem(id) ?? store.getCustomEffectItem(id)
      check(item, '片段已被移除', 'clip_changed')
      const value = reference(item)
      Object.assign(value, overlap(store, value))
      if (value.warning) change.warning = value.warning
      return { value, ref: link(store, value) }
    }
    if (name.startsWith('timeline.'))
      return tracks(
        store,
        req,
        changes,
        (o) => clips(store, o),
        (c) => link(store, c),
      )
    if (name === 'clip.remove') {
      check(Array.isArray(first) && first.length && req.listRefs?.length === first.length)
      const items = new Map<string, number>()
      for (const r of req.listRefs) {
        const { value } = lookup(store, r, false)
        if (!items.has(value.id)) items.set(value.id, r!)
      }
      const removedIds: string[] = []
      for (const [id, r] of items) {
        verify()
        const { value } = lookup(store, r, false)
        if (value.kind === 'clip') await store.removeTimelineItemWithHistory(id)
        else await store.removeCustomEffectItem(id)
        removedIds.push(id)
        changes.push({ tool: name, clipIds: [id], summary: '移除片段', undoable: true })
      }
      return { value: { removedIds } }
    }
    check(
      name === 'clip.update' || name === 'clip.move' || name === 'clip.resize',
      '未开放该操作',
      'unavailable',
    )
    const { value, options } = lookup(store, ref)
    const changed =
      name === 'clip.move'
        ? await move(store, value, second)
        : name === 'clip.resize'
          ? await resize(store, value, second)
          : await update(value, second, () => {
              verify()
              lookup(store, ref)
            })
    const change: Change = {
      tool: name,
      clipIds: [value.id],
      summary:
        name === 'clip.move'
          ? '移动片段'
          : name === 'clip.resize'
            ? '修改片段区间'
            : '修改片段属性',
      undoable: true,
    }
    if (changed) changes.push(change)
    verify()
    const result = await get(store, value.id, options)
    if (name !== 'clip.update') {
      const info = overlap(store, result.value)
      Object.assign(result.value, info)
      if (info.warning) change.warning = info.warning
    }
    return result
  }
  return { get, detect, invoke, release: (ids: number[]) => snapshots.release(ids) }
}
