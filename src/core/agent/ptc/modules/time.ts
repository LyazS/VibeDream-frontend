import { framesToTimecode, timecodeToFrames } from '@/core/utils/timeUtils'
import { resolveClipCut } from '@/core/utils/clipCut'
import { check } from '../shared/protocol'
import { frame } from '../shared/frames'
import { sourceRef, current } from './snapshots/clips'
import { read, type Handler } from '../sdk/handler'
export function convertTime(name: string, v: unknown) {
  let n: number
  if (name.startsWith('time.code')) {
    check(
      typeof v === 'string' && /^\d{2}:[0-5]\d:[0-5]\d\+[0-2]\d$/.test(v),
      '需要 HH:MM:SS+FF',
      'invalid_time',
    )
    n = timecodeToFrames(v)
  } else if (name.startsWith('time.second')) {
    check(typeof v === 'number' && v >= 0, '秒数应非负', 'invalid_time')
    n = Math.round(v * 30)
  } else {
    check(frame(v), '帧号应为非负整数', 'invalid_time')
    n = v
  }
  check(frame(n), '帧号超出范围', 'invalid_time')
  if (name.endsWith('2code')) {
    check(n < 100 * 3600 * 30, '小时必须在 00–99 之间', 'invalid_time')
    return framesToTimecode(n)
  }
  return name.endsWith('2second') ? n / 30 : n
}

const convert: Handler = (ctx, { args }) => ({ value: convertTime(ctx.method, args[0]) })
export const timeMethods = Object.freeze({
  'time.code2frame': read(convert),
  'time.code2second': read(convert),
  'time.frame2code': read(convert),
  'time.frame2second': read(convert),
  'time.second2frame': read(convert),
  'time.second2code': read(convert),
  'time.resolveCut': read(({ execution }, { args, refs }) => {
    const [, second, third] = args
    const snap = sourceRef(execution.session.snapshots, refs[0])
    current(execution.store, snap)
    check(snap.mediaType !== 'image', '静态图像无源区间', 'unsupported_clip_type')
    check(second === 'source' || second === 'timeline')
    const r = snap.range
    const [start, stop] =
      second === 'source'
        ? [r.clipStartTime, r.clipEndTime]
        : [r.timelineStartTime, r.timelineEndTime]
    check(frame(third) && third >= start && third <= stop, '换算帧越界', 'invalid_range')
    return { value: resolveClipCut(r, third, second) }
  }),
})
