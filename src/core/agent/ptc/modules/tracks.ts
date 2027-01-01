import { yieldToMain } from '@/core/utils/abortable'
import type { SnapshotStore } from './snapshots/snapshotStore'
import { isEqual } from 'lodash'
import { useUnifiedStore } from '@/core/unifiedStore'
import {
  RenameTrackCommand,
  ToggleTrackMuteCommand,
  ToggleTrackVisibilityCommand,
} from '@/core/modules/commands/timelineCommands'
import { check, record, type Request, type Response } from '../shared/protocol'
import type { Track, ClipRef } from '../shared/sdk.generated'
import { frame } from '../shared/frames'
import { byStart, clipRange, inRange, link, type ClipDetail } from './snapshots/clips'
import type { CallContext } from '../runtime/execution'

type Store = ReturnType<typeof useUnifiedStore>
const trackType = (t: unknown) => t === 'audio' || t === 'video' || t === 'effect'

type EditorTrack = Store['tracks'][number]
export type TrackSnapshot = {
  value: Track
  identity: WeakRef<EditorTrack>
  members: Map<string, ClipDetail['identity']>
}

function fields(track: EditorTrack, index: number) {
  const { id, name, type, isVisible: visible, isMuted: muted } = track
  return { id, name, type, visible, muted, index }
}

// 只为将要返回的轨道保留成员身份。时间筛选仅影响 clips，不能改变 clipCount 或删除核对范围。
function capture(
  store: Store,
  select: (track: EditorTrack) => boolean,
  range?: ReturnType<typeof clipRange>,
) {
  const pending = new Map<string, { snapshot: TrackSnapshot; clips?: ClipRef[] }>()
  for (const [index, track] of store.tracks.entries()) {
    if (!select(track)) continue
    pending.set(track.id, {
      snapshot: {
        value: { ...fields(track, index), clipCount: 0 },
        identity: new WeakRef(track),
        members: new Map(),
      },
      clips: range ? [] : undefined,
    })
  }
  if (pending.size) {
    for (const items of [store.timelineItems, store.customEffectItems]) {
      for (const item of items) {
        const track = pending.get(item.trackId)
        if (!track) continue
        const clip = range && inRange(item, range)
        track.snapshot.members.set(clip?.id ?? item.id, new WeakRef(item))
        if (clip) track.clips!.push(clip)
      }
    }
  }
  for (const { snapshot } of pending.values()) snapshot.value.clipCount = snapshot.members.size
  return [...pending.values()]
}

function save(snapshots: SnapshotStore, s: TrackSnapshot) {
  const ref = snapshots.allocate()
  snapshots.tracks.set(ref, s)
  return { ref, value: s.value }
}
export async function tracks(
  { execution, assertActive: verify }: CallContext,
  req: Request,
): Promise<Response> {
  const { store, signal, snapshots } = execution
  const { name, args, refs } = req
  const [first, second] = args
  if (name === 'timeline.tracks') {
    const options = first === undefined ? {} : first
    record(options, ['type', 'includeClips', 'trackIds', 'start', 'stop'])
    const { type, includeClips = false, ...filter } = options
    check((type === undefined || trackType(type)) && typeof includeClips === 'boolean')
    const range = clipRange(store, filter)
    // 首次让出前捕获同一时刻的轨道、成员和选中片段，最后一次校验通过才登记快照。
    const selected = capture(
      store,
      (track) =>
        (!type || track.type === type) && (!range.trackIds || range.trackIds.has(track.id)),
      includeClips ? range : undefined,
    )
    if (
      store.timelineItems.length + store.customEffectItems.length > 128 ||
      store.tracks.length > 128
    ) {
      await yieldToMain(signal)
      verify()
    }
    const links: { path: (number | string)[]; ref: number }[] = []
    const value: Track[] = []
    let count = 0
    for (const { snapshot, clips } of selected) {
      value.push(clips ? { ...snapshot.value, clips: clips.sort(byStart) } : snapshot.value)
      count += 1 + (clips?.length ?? 0)
      if (count >= 128) {
        await yieldToMain(signal)
        verify()
        count = 0
      }
    }
    verify()
    for (const [i, { snapshot, clips }] of selected.entries()) {
      links.push({ path: [i], ref: save(snapshots, snapshot).ref })
      clips?.forEach((c, j) =>
        links.push({ path: [i, 'clips', j], ref: link(snapshots, snapshot.members.get(c.id)!, c) }),
      )
    }
    return { value, links }
  }
  const tracks = store.tracks
  if (name === 'timeline.addTrack') {
    check(trackType(first), '未知轨道类型', 'invalid_track_type')
    const position = second === undefined ? tracks.length : second
    check(frame(position) && position <= tracks.length, '插入位置越界', 'invalid_range')
    const existing = new Set(tracks.map((track) => track.id))
    verify()
    await store.addTrackWithHistory(first, position)
    verify()
    const [created] = capture(store, (track) => !existing.has(track.id))
    check(created, '轨道创建失败', 'internal_error')
    return save(snapshots, created.snapshot)
  }
  const old = snapshots.tracks.get(refs[0] ?? 0)
  check(old, '需要原始轨道快照', 'invalid_snapshot')
  const { id } = old.value
  const index = tracks.findIndex((track) => track.id === id)
  const current = tracks[index]
  check(current, '轨道已移除', 'track_not_found')
  check(old.identity.deref() === current, '轨道已被替换', 'match_failed')
  const t = fields(current, index)
  if (name === 'timeline.removeTrack') {
    check(tracks.length > 1, '不能删除最后一条轨道', 'last_track')
    let clipCount = 0
    for (const items of [store.timelineItems, store.customEffectItems]) {
      for (const item of items) {
        if (item.trackId !== id) continue
        check(item === old.members.get(item.id)?.deref(), '轨道片段已变化', 'match_failed')
        clipCount++
      }
    }
    check(isEqual({ ...t, clipCount }, old.value), '轨道或片段集合有变化', 'match_failed')
    verify()
    await store.removeTrackWithHistory(id)
    return { value: { trackId: id, removedClipCount: clipCount } }
  }
  if (name === 'timeline.moveTrack') {
    check(frame(second) && second < tracks.length, '轨道位置越界', 'invalid_range')
    check(old.value.index === t.index, '轨道位置已变化', 'match_failed')
    if (second !== t.index) {
      verify()
      await store.moveTrackWithHistory(id, second)
    }
  } else {
    check(name === 'timeline.updateTrack')
    record(second, ['name', 'visible', 'muted'])
    check(Object.keys(second).length)
    for (const key of Object.keys(second) as (keyof typeof t)[])
      check(t[key] === old.value[key], '轨道属性已变化', 'match_failed')
    const { name: title, visible, muted } = second
    const getTrack = (trackId: string) => store.getTrack(trackId)
    const commands = []
    if (title !== undefined) {
      check(typeof title === 'string' && title.trim())
      if (title.trim() !== t.name)
        commands.push(
          new RenameTrackCommand(id, title.trim(), {
            renameTrack: store.renameTrack.bind(store),
            getTrack,
          }),
        )
    }
    if (visible !== undefined) {
      check(typeof visible === 'boolean')
      check(t.type !== 'audio', '音轨不支持可见性', 'group_not_supported')
      if (visible !== t.visible)
        commands.push(
          new ToggleTrackVisibilityCommand(
            id,
            { getTrack, toggleTrackVisibility: store.toggleTrackVisibility.bind(store) },
            visible,
          ),
        )
    }
    if (muted !== undefined) {
      check(typeof muted === 'boolean')
      if (muted !== t.muted)
        commands.push(
          new ToggleTrackMuteCommand(
            id,
            { getTrack, toggleTrackMute: store.toggleTrackMute.bind(store) },
            muted,
          ),
        )
    }
    if (commands.length) {
      const batch = store.startBatch(commands[0]!.historyLabel)
      for (const command of commands) batch.addCommand(command)
      verify()
      await store.executeBatchCommand(batch.build())
    }
  }
  verify()
  const [updated] = capture(store, (track) => track.id === id)
  check(updated, '轨道已移除', 'track_not_found')
  check(updated.snapshot.identity.deref() === current, '轨道已被替换', 'match_failed')
  return save(snapshots, updated.snapshot)
}
