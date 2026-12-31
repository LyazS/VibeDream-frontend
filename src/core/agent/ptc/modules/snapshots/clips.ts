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

export function reference(item: Item): ClipRef {
  const {
    id,
    trackId,
    timeRange: { timelineStartTime: start, timelineEndTime: stop },
  } = item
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

export function clips(
  store: Store,
  opts: unknown = {},
  items: Item[] = [...store.timelineItems, ...store.customEffectItems],
) {
  record(opts, ['trackIds', 'kind', 'mediaType', 'start', 'stop'])
  const { kind, mediaType } = opts
  check(kind === undefined || kind === 'clip' || kind === 'custom-effect')
  check(
    mediaType === undefined ||
      mediaType === 'video' ||
      mediaType === 'audio' ||
      mediaType === 'image',
  )
  const { trackIds, start, stop, order } = clipRange(store, opts)
  return items
    .map(reference)
    .filter(
      (c) =>
        (!trackIds || trackIds.has(c.trackId)) &&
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

export function capture(item: UnifiedTimelineItemData) {
  const { id, trackId, mediaItemId, mediaType } = item
  return {
    id,
    trackId,
    mediaItemId,
    mediaType,
    range: { ...item.timeRange },
    item: new WeakRef(item),
  }
}
export type SourceSnapshot = ReturnType<typeof capture>

export function current(
  store: Store,
  snapshot: SourceSnapshot,
  item = store.getTimelineItem(snapshot.id),
) {
  // 片段可换绑素材。原素材的重授权、重新链接和解码不影响这份片段快照。
  check(
    item &&
      item === snapshot.item.deref() &&
      item.trackId === snapshot.trackId &&
      item.mediaType === snapshot.mediaType &&
      item.mediaItemId === snapshot.mediaItemId &&
      store.getMediaItem(snapshot.mediaItemId) &&
      areUnifiedTimeRangesEqual(item.timeRange, snapshot.range),
    '片段已变化或素材已移除，请重新读取',
    'clip_changed',
  )
  check(item.timelineStatus === 'ready', '片段尚未就绪', 'clip_not_ready')
  return item
}

export type ClipDetail = { value: ClipRef; identity: WeakRef<Item>; options?: unknown }
export function link(
  snapshots: SnapshotStore,
  item: Item | WeakRef<Item>,
  value: ClipRef,
  ref = snapshots.allocate(),
  options?: unknown,
) {
  snapshots.details.set(ref, {
    identity: item instanceof WeakRef ? item : new WeakRef(item),
    value: options ? JSON.parse(JSON.stringify(value)) : { ...value },
    options,
  })
  return ref
}

type Selection = { filter: unknown } | { ids: readonly string[] }

export async function list({ execution, assertActive }: CallContext, selection: Selection) {
  const {
    store,
    signal,
    session: { snapshots },
  } = execution
  // 首次让出前同时保留观察值与对象身份。后续写入由 lookup 核验目标。
  const items = [...store.timelineItems, ...store.customEffectItems]
  const byId = new Map(items.map((item) => [item.id, item]))
  const value =
    'ids' in selection
      ? selection.ids.map((id) => {
          const item = byId.get(id)
          check(item, '切分已提交，请重新读取时间轴', 'clip_changed')
          return reference(item)
        })
      : clips(store, selection.filter, items)
  const pending: ClipDetail[] = []
  if (byId.size > 128 && value.length <= 128) await yieldToMain(signal)
  for (const [i, clip] of value.entries()) {
    if (i && i % 128 === 0) {
      await yieldToMain(signal)
      assertActive()
    }
    pending.push({ identity: new WeakRef(byId.get(clip.id)!), value: { ...clip } })
  }
  assertActive()
  const links = pending.map((detail, i) => {
    const ref = snapshots.allocate()
    snapshots.details.set(ref, detail)
    return { path: [i], ref }
  })
  return { value, links }
}

export function lookup(
  snapshots: SnapshotStore,
  store: Store,
  ref: number | null | undefined,
  full = true,
  index?: ReadonlyMap<string, Item>,
) {
  const captured = snapshots.details.get(ref ?? 0)
  check(captured && (!full || captured.options), '需要当前环境的原始片段快照', 'invalid_snapshot')
  const { value, identity } = captured
  const item = index
    ? index.get(value.id)
    : (store.getTimelineItem(value.id) ?? store.getCustomEffectItem(value.id))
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
  const source = snapshots.originals.get(ref!)
  if (source && source !== 'effect') {
    check('mediaType' in item, '片段已变化', 'clip_changed')
    current(store, source, item)
  }
  return captured
}
export function sourceRef(snapshots: SnapshotStore, ref: number | null | undefined) {
  const snapshot = ref && snapshots.originals.get(ref)
  check(snapshot, '需要当前环境中 clip.get 返回的原始对象', 'invalid_snapshot')
  check(snapshot !== 'effect', '效果片段不支持此操作', 'unsupported_clip_type')
  return snapshot
}

export function overlap(store: Store, base: ClipRef) {
  const other = clips(store, {
    trackIds: [base.trackId],
    start: base.start,
    stop: base.stop,
  }).filter((item) => item.id !== base.id)
  return other.length
    ? { warning: '同轨道存在重叠片段', overlapClipIds: other.map((c) => c.id) }
    : {}
}
