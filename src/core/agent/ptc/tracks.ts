import { yieldToMain } from '@/core/utils/abortable'
import type { SnapshotStore } from './snapshotStore'
import { isEqual } from 'lodash'
import { useUnifiedStore } from '@/core/unifiedStore'
import {
  RenameTrackCommand,
  ToggleTrackMuteCommand,
  ToggleTrackVisibilityCommand,
} from '@/core/modules/commands/timelineCommands'
import { check, record, type Request, type Response } from './protocol'
import type { Track, Change, ClipRef } from './sdk.generated'
import { frame } from './project'

type Store = ReturnType<typeof useUnifiedStore>
const trackType = (t: unknown) => t === 'audio' || t === 'video' || t === 'effect'

function list(store: Store) {
  const contents = new Map<string, string[]>()
  for (const item of [...store.timelineItems, ...store.customEffectItems]) {
    const items = contents.get(item.trackId) ?? []
    items.push(item.id)
    contents.set(item.trackId, items)
  }
  return store.tracks.map(({ id, name, type, isVisible: visible, isMuted: muted }, index) => {
    const ids = (contents.get(id) ?? []).sort()
    return { value: { id, name, type, visible, muted, index, clipCount: ids.length }, ids }
  })
}
type Snapshot = ReturnType<typeof list>[number]

export function createTrackSnapshots(snapshots: SnapshotStore) {
  const saved = snapshots.table<{
    snapshot: Snapshot
    identity: WeakRef<Store['tracks'][number]>
  }>()
  function save(s: Snapshot, store: Store) {
    const ref = snapshots.allocate()
    saved.set(ref, { snapshot: s, identity: new WeakRef(store.tracks[s.value.index]!) })
    return { ref, value: s.value }
  }
  return async function tracks(
    store: Store,
    req: Request,
    changes: Change[],
    query: (filter: unknown) => ClipRef[],
    link: (clip: ClipRef) => number,
    verify: () => void = () => {},
    signal?: AbortSignal,
  ): Promise<Response> {
    const { name, args, refs } = req
    const [first, second] = args
    const tracks = list(store)
    if (name === 'timeline.tracks') {
      const options = first === undefined ? {} : first
      record(options, ['type', 'includeClips', 'trackIds', 'start', 'stop'])
      const { type, includeClips = false, ...filter } = options
      check((type === undefined || trackType(type)) && typeof includeClips === 'boolean')
      const selected = query(filter)
      const identities = [...store.tracks]
      const originals = [...store.timelineItems, ...store.customEffectItems]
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
      const pending: Snapshot[] = []
      const links: { path: (number | string)[]; ref: number }[] = []
      const value: Track[] = []
      for (const [index, t] of tracks.entries()) {
        if (index && index % 128 === 0) {
          await yieldToMain(signal)
          verify()
        }
        if (type && t.value.type !== type) continue
        if (Array.isArray(filter.trackIds) && !filter.trackIds.includes(t.value.id)) continue
        pending.push(t)
        const item: Track = { ...t.value }
        if (includeClips) item.clips = grouped.get(item.id) ?? []
        value.push(item)
      }
      verify()
      if (selected.length > 128 || tracks.length > 128) {
        const current = [...store.timelineItems, ...store.customEffectItems]
        check(
          identities.every((item, i) => item === store.tracks[i]) &&
            originals.length === current.length &&
            originals.every((item, i) => current[i] === item) &&
            isEqual(list(store), tracks) &&
            isEqual(query(filter), selected),
          '查询期间时间轴已变化',
          'match_failed',
        )
      }
      for (const [i, t] of pending.entries()) {
        links.push({ path: [i], ref: save(t, store).ref })
        value[i]!.clips?.forEach((c, j) => links.push({ path: [i, 'clips', j], ref: link(c) }))
      }
      return { value, links }
    }
    const changed = (id: string, summary: string) =>
      changes.push({ tool: name, trackIds: [id], summary, undoable: true })
    if (name === 'timeline.addTrack') {
      check(trackType(first), '未知轨道类型', 'invalid_track_type')
      const position = second === undefined ? tracks.length : second
      check(frame(position) && position <= tracks.length, '插入位置越界', 'invalid_range')
      verify()
      await store.addTrackWithHistory(first, position)
      const created = list(store).find((t) => !tracks.some((old) => old.value.id === t.value.id))
      check(created, '轨道创建失败', 'internal_error')
      changed(created.value.id, '新增轨道')
      return save(created, store)
    }
    const captured = saved.get(refs[0] ?? 0)
    const old = captured?.snapshot
    check(old, '需要原始轨道快照', 'invalid_snapshot')
    const { id } = old.value
    const current = tracks.find((t) => t.value.id === id)
    check(current, '轨道已移除', 'track_not_found')
    const t = current.value
    check(captured?.identity.deref() === store.tracks[t.index], '轨道已被替换', 'match_failed')
    if (name === 'timeline.removeTrack') {
      check(tracks.length > 1, '不能删除最后一条轨道', 'last_track')
      check(isEqual(current, old), '轨道或片段集合有变化', 'match_failed')
      verify()
      await store.removeTrackWithHistory(id)
      changed(id, '删除轨道和 ' + t.clipCount + ' 个片段')
      return { value: { trackId: id, removedClipCount: t.clipCount } }
    }
    if (name === 'timeline.moveTrack') {
      check(frame(second) && second < tracks.length, '轨道位置越界', 'invalid_range')
      check(old.value.index === t.index, '轨道位置已变化', 'match_failed')
      if (second !== t.index) {
        verify()
        await store.moveTrackWithHistory(id, second)
        changed(id, '移动轨道')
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
        changed(id, '更新轨道属性')
      }
    }
    const updated = list(store).find((t) => t.value.id === id)
    check(updated, '轨道已移除', 'track_not_found')
    return save(updated, store)
  }
}
