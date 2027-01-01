import { yieldToMain } from '@/core/utils/abortable'
import type { SnapshotStore } from './snapshotStore'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { areUnifiedTimeRangesEqual } from '@/core/types/timeRange'
import type { CallContext, HostStore as Store } from '../../runtime/execution'
import { frame } from '../../shared/frames'
import { check, record } from '../../shared/protocol'
import type { ClipRef } from '../../shared/sdk.generated'
type Item = UnifiedTimelineItemData | CustomEffectTimelineItemData

export function reference(item: Item, range = item.timeRange): ClipRef {
  const { id, trackId } = item
  const { timelineStartTime: start, timelineEndTime: stop } = range
  return 'mediaType' in item
    ? { id, trackId, start, stop, kind: 'clip', mediaType: item.mediaType }
    : { id, trackId, start, stop, kind: 'custom-effect' }
}

export function clipRange(store: Store, { trackIds, start = 0, stop }: Record<string, unknown>) {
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
  return { trackIds: trackIds ? new Set(trackIds) : undefined, start, stop, order }
}

export function inRange(item: Item, { start, stop }: { start: number; stop?: number }) {
  const range = item.timeRange
  if (range.timelineEndTime <= start || (stop !== undefined && range.timelineStartTime >= stop))
    return
  return reference(item, range)
}

export function byStart(a: ClipRef, b: ClipRef) {
  return a.start - b.start || a.id.localeCompare(b.id)
}

function select(store: Store, opts: unknown = {}) {
  record(opts, ['trackIds', 'kind', 'mediaType', 'start', 'stop'])
  const { kind, mediaType } = opts
  check(kind === undefined || kind === 'clip' || kind === 'custom-effect')
  check(
    mediaType === undefined ||
      mediaType === 'video' ||
      mediaType === 'audio' ||
      mediaType === 'image',
  )
  const range = clipRange(store, opts)
  const { trackIds, order } = range
  const selected: ClipDetail[] = []
  for (const items of [store.timelineItems, store.customEffectItems]) {
    for (const item of items) {
      if (trackIds && !trackIds.has(item.trackId)) continue
      const media = 'mediaType' in item
      if (kind && kind !== (media ? 'clip' : 'custom-effect')) continue
      if (mediaType && (!media || item.mediaType !== mediaType)) continue
      const value = inRange(item, range)
      if (value) selected.push({ kind: 'list', identity: new WeakRef(item), value })
    }
  }
  return selected.sort(
    ({ value: a }, { value: b }) => order.get(a.trackId)! - order.get(b.trackId)! || byStart(a, b),
  )
}

export function capture(item: UnifiedTimelineItemData) {
  const { id, trackId, mediaItemId, mediaType } = item
  return {
    id,
    trackId,
    mediaItemId,
    mediaType,
    range: { ...item.timeRange },
    kind: 'media' as const,
    identity: new WeakRef(item),
  }
}
export type SourceSnapshot = ReturnType<typeof capture>

export function current(
  store: Store,
  snapshot: SourceSnapshot,
  item = store.getTimelineItem(snapshot.id),
) {
  const media = store.getMediaItem(snapshot.mediaItemId)
  // 片段可换绑素材。原素材的重授权、重新链接和解码不影响这份片段快照。
  check(
    item &&
      item === snapshot.identity.deref() &&
      item.trackId === snapshot.trackId &&
      item.mediaType === snapshot.mediaType &&
      item.mediaItemId === snapshot.mediaItemId &&
      media &&
      areUnifiedTimeRangesEqual(item.timeRange, snapshot.range),
    '片段已变化或素材已移除，请重新读取',
    'clip_changed',
  )
  check(item.timelineStatus === 'ready', '片段尚未就绪', 'clip_not_ready')
  return media
}

// 列表只授权按身份删除。完整片段保留读取选项，媒体片段同时携带源区间。
export type ClipDetail = { value: ClipRef } & (
  | { kind: 'list'; identity: WeakRef<Item>; options?: never }
  | { kind: 'effect'; identity: WeakRef<CustomEffectTimelineItemData>; options: unknown }
  | (SourceSnapshot & { options: unknown })
)

export function link(snapshots: SnapshotStore, item: Item | WeakRef<Item>, value: ClipRef) {
  return snapshots.addClip({
    kind: 'list',
    identity: item instanceof WeakRef ? item : new WeakRef(item),
    value: { ...value },
  })
}

type Selection = { filter: unknown } | { ids: readonly string[] }

export async function list({ execution, assertActive }: CallContext, selection: Selection) {
  const { store, signal, snapshots } = execution
  // 首次让出前同时保留观察值与对象身份。后续写入由 lookup 核验目标。
  let pending: ClipDetail[]
  if ('ids' in selection) {
    // 切分只返回普通片段，按命令给出的顺序返回。
    const byId = new Map(store.timelineItems.map((item) => [item.id, item]))
    pending = selection.ids.map((id) => {
      const item = byId.get(id)
      check(item, '切分已提交，请重新读取时间轴', 'clip_changed')
      return { kind: 'list', identity: new WeakRef(item), value: reference(item) }
    })
  } else pending = select(store, selection.filter)
  const value: ClipRef[] = []
  if (store.timelineItems.length + store.customEffectItems.length > 128 && pending.length <= 128)
    await yieldToMain(signal)
  for (const [i, clip] of pending.entries()) {
    if (i && i % 128 === 0) {
      await yieldToMain(signal)
      assertActive()
    }
    value.push({ ...clip.value })
  }
  assertActive()
  const links = pending.map((detail, i) => ({ path: [i], ref: snapshots.addClip(detail) }))
  return { value, links }
}

export function lookup(
  snapshots: SnapshotStore,
  store: Store,
  ref: number | null | undefined,
  full = true,
  index?: Partial<Record<ClipRef['kind'], Map<string, Item>>>,
) {
  const captured = snapshots.clips.get(ref ?? 0)
  check(
    captured && (!full || captured.kind !== 'list'),
    '需要当前环境的原始片段快照',
    'invalid_snapshot',
  )
  const { value, identity } = captured
  const { kind, id } = value
  let item: Item | undefined
  if (index) {
    // 批量预检只为快照实际引用的类别建立临时表，提交时仍逐项读取当前对象。
    let items = index[kind]
    if (!items) {
      items = new Map()
      for (const entry of kind === 'clip' ? store.timelineItems : store.customEffectItems)
        items.set(entry.id, entry)
      index[kind] = items
    }
    item = items.get(id)
  } else {
    item = kind === 'clip' ? store.getTimelineItem(id) : store.getCustomEffectItem(id)
  }
  check(item, '片段已删除', 'clip_not_found')
  if (captured.kind === 'media') {
    check('mediaType' in item, '片段已变化', 'clip_changed')
    current(store, captured, item)
  } else {
    check(
      item === identity.deref() &&
        item.trackId === value.trackId &&
        item.timeRange.timelineStartTime === value.start &&
        item.timeRange.timelineEndTime === value.stop,
      '片段已变化',
      'clip_changed',
    )
  }
  return { item, value, options: captured.options }
}
export function sourceRef(snapshots: SnapshotStore, ref: number | null | undefined) {
  const snapshot = snapshots.clips.get(ref ?? 0)
  check(
    snapshot && snapshot.kind !== 'list',
    '需要当前环境中 clip.get 返回的原始对象',
    'invalid_snapshot',
  )
  check(snapshot.kind !== 'effect', '效果片段不支持此操作', 'unsupported_clip_type')
  return snapshot
}

export function overlap(store: Store, base: ClipRef) {
  const other: ClipRef[] = []
  for (const items of [store.timelineItems, store.customEffectItems]) {
    for (const item of items) {
      if (item.trackId !== base.trackId) continue
      const match = inRange(item, base)
      if (match && match.id !== base.id) other.push(match)
    }
  }
  other.sort(byStart)
  return other.length
    ? { warning: '同轨道存在重叠片段', overlapClipIds: other.map((c) => c.id) }
    : {}
}
