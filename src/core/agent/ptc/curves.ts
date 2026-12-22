import type { SnapshotStore } from './snapshotStore'
import { isEqual } from 'lodash'
import { timecodeToFrames } from '@/core/utils/timeUtils'
import { useUnifiedStore } from '@/core/unifiedStore'
import { KeyframePropertyEditService } from '../tools/keyframe-property/KeyframePropertyEditService'
import { check, record, type Request } from './protocol'
import { convertTime, frame } from './project'
import type { Change } from './sdk.generated'

type Store = ReturnType<typeof useUnifiedStore>
const service = new KeyframePropertyEditService()
async function read(store: Store, clipId: unknown, channel: unknown) {
  const result = await service.readClipKeyframe({ clipId, propertyId: channel })
  const item = store.getTimelineItem(result.clipId)
  check(item, '片段已删除', 'clip_not_found')
  return {
    source: new WeakRef(item),
    range: { ...item.timeRange },
    track: item.trackId,
    clipId: result.clipId,
    channel: result.propertyId,
    keys: result.keyframes.map(({ time, value, easing }) => ({
      at: timecodeToFrames(time),
      value,
      easing,
    })),
  }
}
type Capture = Awaited<ReturnType<typeof read>>
export function createCurves(snapshots: SnapshotStore) {
  const saved = snapshots.table<Capture & { revision: string }>()
  const versions = new Map<string, { keys: Capture['keys']; revision: string }>()
  function save(curve: Capture) {
    const ref = snapshots.allocate()
    const { clipId, channel, keys } = curve
    const name = JSON.stringify([clipId, channel])
    const last = versions.get(name)
    const revision = last && isEqual(last.keys, keys) ? last.revision : crypto.randomUUID()
    versions.set(name, { keys, revision })
    saved.set(ref, { ...curve, revision })
    return { ref, value: { clipId, channel, keys, revision } }
  }
  return async function curves(store: Store, req: Request, changes: Change[], verify: () => void) {
    const [first, second] = req.args
    if (req.name === 'keyframes.read') return save(await read(store, first, second))
    const base = saved.get(req.refs[0] ?? 0)
    check(base, '需要原始曲线快照', 'invalid_snapshot')
    check(Array.isArray(second))
    const { clipId, channel } = base
    const keyframes = second.map((k) => {
      record(k, ['at', 'value', 'easing'])
      check(
        frame(k.at) && k.at >= base.range.timelineStartTime && k.at <= base.range.timelineEndTime,
        '关键帧越界',
        'time_out_of_range',
      )
      if (k.easing !== undefined) {
        record(k.easing, ['type'])
        check(k.easing.type === 'linear', '仅支持线性插值', 'invalid_easing')
      }
      return { time: convertTime('time.frame2code', k.at), value: k.value, easing: k.easing }
    })
    const current = await read(store, clipId, channel)
    verify()
    check(
      current.source.deref() === base.source.deref() &&
        current.track === base.track &&
        isEqual(current.range, base.range),
      '片段或区间已变化',
      'clip_changed',
    )
    check(
      versions.get(JSON.stringify([clipId, channel]))?.revision === base.revision &&
        isEqual(current.keys, base.keys),
      '曲线已变化',
      'revision_conflict',
    )
    await service.writeClipKeyframe({ clipId, propertyId: channel, keyframes })
    const next = await read(store, clipId, channel)
    if (!isEqual(next.keys, current.keys))
      changes.push({
        tool: req.name,
        clipIds: [clipId],
        summary: '更新 ' + channel + ' 关键帧',
        undoable: true,
      })
    return save(next)
  }
}
