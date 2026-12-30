import { isEqual } from 'lodash'
import { abortable } from '@/core/utils/abortable'
import type { SnapshotStore } from './snapshots/snapshotStore'
import {
  capture,
  reference,
  lookup,
  link,
  list,
  overlap,
  sourceRef,
  current,
} from './snapshots/clips'
import { move, resize, update } from './timeline'
import type { Handler } from '../sdk/handler'
import type { CallContext, HostStore as Store } from '../runtime/execution'
import { frame } from '../shared/frames'
import { formatDirectoryPath, getAssetPath } from '@/core/asset/files/libraryFileView'
import { getSupportedClipPropertyGroups } from '@/core/property-system/catalog'
import { readClipGroup, resolveEffectParams } from '@/core/property-system/clipSnapshot'
import { resolveSplitCuts } from '@/core/utils/clipCut'
import { check, record, type Request, type Response } from '../shared/protocol'
import type { ClipGroup } from '../shared/sdk.generated'
export async function getClip(
  snapshots: SnapshotStore,
  store: Store,
  id: unknown,
  opts: unknown = {},
  verify?: () => void,
  signal?: AbortSignal,
) {
  verify?.()
  check(typeof id === 'string' && id.trim())
  record(opts, ['groups'])
  const item = store.getTimelineItem(id) ?? store.getCustomEffectItem(id)
  check(item, '片段不存在', 'clip_not_found')
  const base = reference(item)
  const supported: readonly ClipGroup[] =
    'mediaType' in item ? getSupportedClipPropertyGroups(item.mediaType) : ['effect']
  const { groups = supported } = opts
  check(
    Array.isArray(groups) && groups.every((g) => supported.includes(g)),
    '片段不支持该属性组',
    'group_not_supported',
  )
  const duration = base.stop - base.start
  if (!('mediaType' in item)) {
    const dir = item.effectDirectoryId
    const path = store.getDirectory(dir) ? formatDirectoryPath(dir) : null
    const value = { ...base, duration, path }
    if (groups.includes('effect')) {
      const directory = store.getDirectory(dir)
      const version = item.runtime.recompileId
      const definitions = await abortable(
        store.getCustomEffectParamDefinitions(dir, signal),
        signal,
      )
      verify?.()
      check(
        item.effectDirectoryId === dir &&
          item.runtime.recompileId === version &&
          store.getDirectory(dir) === directory &&
          isEqual(reference(item), base),
        '效果已变化',
        'clip_changed',
      )
      Object.assign(value, {
        effect: { definitions, params: resolveEffectParams(definitions, item.effectParams) },
      })
    }
    check(item === store.getCustomEffectItem(id), '效果已删除', 'clip_changed')
    const ref = snapshots.allocate()
    link(snapshots, store, value, ref, opts)
    snapshots.originals.set(ref, 'effect')
    return { ref, value }
  }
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
    const props = readClipGroup(item, group)
    check(props, '片段属性尚未就绪', 'clip_not_ready')
    Object.assign(value, { [group]: props })
  }
  const ref = snapshots.allocate()
  link(snapshots, store, value, ref, opts)
  snapshots.originals.set(ref, snapshot)
  return { ref, value }
}

async function split(
  snapshots: SnapshotStore,
  store: Store,
  refs: (number | null)[],
  cuts: unknown,
  assertActive: () => void,
) {
  const snapshot = sourceRef(snapshots, refs[0])
  current(store, snapshot)
  if (refs[1])
    check(
      snapshots.scenes.get(refs[1]) === refs[0],
      '检测结果不属于这个片段快照',
      'invalid_snapshot',
    )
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
  assertActive()
  return ids.map((id) => {
    const item = store.getTimelineItem(id)
    check(item, '切分已提交，请重新读取时间轴', 'clip_changed')
    return reference(item)
  })
}

export async function edit(
  { execution, assertActive: verify }: CallContext,
  req: Request,
): Promise<Response> {
  const {
    store,
    signal,
    session: { snapshots },
  } = execution
  const {
    name,
    refs,
    args: [first, second],
  } = req
  const ref = refs[0]
  if (name === 'clip.remove') {
    check(Array.isArray(first) && first.length && req.listRefs?.length === first.length)
    const items = new Map<string, number>()
    for (const r of req.listRefs) {
      const { value } = lookup(snapshots, store, r, false)
      if (!items.has(value.id)) items.set(value.id, r!)
    }
    const removedIds: string[] = []
    for (const [id, r] of items) {
      verify()
      const { value } = lookup(snapshots, store, r, false)
      if (value.kind === 'clip') await store.removeTimelineItemWithHistory(id)
      else await store.removeCustomEffectItem(id)
      removedIds.push(id)
    }
    return { value: { removedIds } }
  }
  check(
    name === 'clip.update' || name === 'clip.move' || name === 'clip.resize',
    '未开放该操作',
    'unavailable',
  )
  verify()
  const { value, options } = lookup(snapshots, store, ref)
  if (name === 'clip.move') await move(store, value, second)
  else if (name === 'clip.resize') await resize(store, value, second)
  else
    await update(value, second, () => {
      verify()
      lookup(snapshots, store, ref)
    })
  verify()
  const result = await getClip(snapshots, store, value.id, options, verify, signal)
  if (name !== 'clip.update') {
    const info = overlap(store, result.value)
    Object.assign(result.value, info)
  }
  return result
}

export const readClip: Handler = ({ execution, assertActive }, { args }) =>
  getClip(
    execution.session.snapshots,
    execution.store,
    args[0],
    args[1],
    assertActive,
    execution.signal,
  )
export const splitClip: Handler = async ({ execution, assertActive }, { refs, args }) => {
  const {
    store,
    session: { snapshots },
  } = execution
  const parts = await split(snapshots, store, refs, args[1], assertActive)
  assertActive()
  return list(snapshots, store, parts)
}
