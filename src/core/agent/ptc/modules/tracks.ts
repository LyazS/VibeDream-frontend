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
import { clipRange, clips, link, type ClipDetail } from './snapshots/clips'
import type { CallContext } from '../runtime/execution'

type Store = ReturnType<typeof useUnifiedStore>
const trackType = (t: unknown) => t === 'audio' || t === 'video' || t === 'effect'

// 轨道概览只记录成员身份，不读片段属性。移除轨道时才核对整个成员集合。
function list(store: Store, items = [...store.timelineItems, ...store.customEffectItems]) {
  const contents = new Map<string, Map<string, ClipDetail['identity']>>()
  for (const item of items) {
    let members = contents.get(item.trackId)
    if (!members) contents.set(item.trackId, (members = new Map()))
    members.set(item.id, new WeakRef(item))
  }
  return store.tracks.map((track, index) => {
    const { id, name, type, isVisible: visible, isMuted: muted } = track
    const members = contents.get(id)
    return {
      value: { id, name, type, visible, muted, index, clipCount: members?.size ?? 0 },
      identity: new WeakRef(track),
      members,
    }
  })
}
export type TrackSnapshot = ReturnType<typeof list>[number]

function save(snapshots: SnapshotStore, s: TrackSnapshot) {
  const ref = snapshots.allocate()
  snapshots.tracks.set(ref, s)
  return { ref, value: s.value }
}
export async function tracks(
  { execution, assertActive: verify }: CallContext,
  req: Request,
): Promise<Response> {
  const {
    store,
    signal,
    session: { snapshots },
  } = execution
  const { name, args, refs } = req
  const [first, second] = args
  if (name === 'timeline.tracks') {
    const options = first === undefined ? {} : first
    record(options, ['type', 'includeClips', 'trackIds', 'start', 'stop'])
    const { type, includeClips = false, ...filter } = options
    check((type === undefined || trackType(type)) && typeof includeClips === 'boolean')
    if (!includeClips) clipRange(store, filter)
    const trackIds = Array.isArray(filter.trackIds) ? new Set(filter.trackIds) : undefined
    const items = [...store.timelineItems, ...store.customEffectItems]
    const tracks = list(store, items)
    const selected = includeClips ? clips(store, filter, items) : []
    if (items.length > 128 && selected.length <= 128 && tracks.length <= 128) {
      await yieldToMain(signal)
      verify()
    }
    const grouped = new Map<string, ClipRef[]>()
    for (const [i, c] of selected.entries()) {
      if (i && i % 128 === 0) {
        await yieldToMain(signal)
        verify()
      }
      const group = grouped.get(c.trackId) ?? []
      group.push(c)
      grouped.set(c.trackId, group)
    }
    const pending: TrackSnapshot[] = []
    const links: { path: (number | string)[]; ref: number }[] = []
    const value: Track[] = []
    for (const [index, t] of tracks.entries()) {
      if (index && index % 128 === 0) {
        await yieldToMain(signal)
        verify()
      }
      if (type && t.value.type !== type) continue
      if (trackIds && !trackIds.has(t.value.id)) continue
      pending.push(t)
      const item: Track = { ...t.value }
      if (includeClips) item.clips = grouped.get(item.id) ?? []
      value.push(item)
    }
    verify()
    for (const [i, t] of pending.entries()) {
      links.push({ path: [i], ref: save(snapshots, t).ref })
      value[i]!.clips?.forEach((c, j) =>
        links.push({ path: [i, 'clips', j], ref: link(snapshots, t.members!.get(c.id)!, c) }),
      )
    }
    return { value, links }
  }
  const tracks = list(store)
  if (name === 'timeline.addTrack') {
    check(trackType(first), '未知轨道类型', 'invalid_track_type')
    const position = second === undefined ? tracks.length : second
    check(frame(position) && position <= tracks.length, '插入位置越界', 'invalid_range')
    verify()
    await store.addTrackWithHistory(first, position)
    verify()
    const created = list(store).find((t) => !tracks.some((old) => old.value.id === t.value.id))
    check(created, '轨道创建失败', 'internal_error')
    return save(snapshots, created)
  }
  const old = snapshots.tracks.get(refs[0] ?? 0)
  check(old, '需要原始轨道快照', 'invalid_snapshot')
  const { id } = old.value
  const current = tracks.find((t) => t.value.id === id)
  check(current, '轨道已移除', 'track_not_found')
  const t = current.value
  check(old.identity.deref() === current.identity.deref(), '轨道已被替换', 'match_failed')
  if (name === 'timeline.removeTrack') {
    check(tracks.length > 1, '不能删除最后一条轨道', 'last_track')
    check(isEqual(t, old.value), '轨道或片段集合有变化', 'match_failed')
    for (const [clipId, item] of current.members ?? [])
      check(item.deref() === old.members?.get(clipId)?.deref(), '轨道片段已变化', 'match_failed')
    verify()
    await store.removeTrackWithHistory(id)
    return { value: { trackId: id, removedClipCount: t.clipCount } }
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
  const updated = list(store).find((t) => t.value.id === id)
  check(updated, '轨道已移除', 'track_not_found')
  return save(snapshots, updated)
}
