import type { TimeSpan } from './time'

/** x, y, width, height in upright source pixels. */
export type Box = [number, number, number, number]
export interface TrackFrame {
  box: Box
  score: number
  confirmed?: boolean
}
// Sparse map keyed by source frame indices in presentation order.
// Trimming changes only the visible span. Untracked frames have no entry.
export type Frames = Record<number, TrackFrame>

/** 预览画布和跟踪 Worker 使用的画面参数，仅在运行时从解码器获取。 */
export interface TrackSource {
  /** 原视频按正确方向显示时的画面宽度，单位为像素。 */
  width: number
  /** 原视频按正确方向显示时的画面高度，单位为像素。 */
  height: number
  /** 视频轨道标记的顺时针旋转角度，取值为 0、90、180 或 270 度。 */
  rotation: number
}

interface TrackIdentity {
  /** 在所属素材内唯一的轨迹 ID，重命名或修改跟踪结果时保持不变。 */
  id: string
  /** 轨迹显示名称，可在跟踪窗口中修改。 */
  name: string
}

/**
 * 素材 .meta 中一条已保存的主体轨迹摘要，统计范围为整条轨迹。
 * [startUs, endUs) 从首条记录覆盖到末条记录，中间可以有未跟踪的帧。
 */
export interface SubjectTrack extends TrackIdentity, TimeSpan {
  /** 实际有跟踪记录的帧数，包含主体确认帧。 */
  count: number
  /** 未经用户确认且置信度低于 REVIEW_THRESHOLD 的帧数，按帧统计。 */
  reviewCount: number
  /** 逐帧数据的 SHA-256，与所属素材的 ID 一起定位轨迹文件，并用于校验内容。 */
  dataHash: string
}

/** Expanded frames live only for the lifetime of a tracking draft. */
export interface TrackDraft extends TrackIdentity {
  frames: Frames
}

/** Validate metadata without opening any tracking files. The same gate is
 * used before saving and before considering unreferenced files for removal. */
export function validateSubjectTracks(
  subjectTracks: unknown,
): asserts subjectTracks is SubjectTrack[] | undefined {
  if (subjectTracks === undefined) return
  if (!Array.isArray(subjectTracks)) throw new Error('无效的主体轨迹列表')
  const ids = new Set<string>()
  for (const track of subjectTracks) {
    if (
      !track ||
      typeof track !== 'object' ||
      'frames' in track ||
      'source' in track ||
      typeof track.id !== 'string' ||
      !track.id ||
      ids.has(track.id) ||
      typeof track.name !== 'string' ||
      !track.name.trim() ||
      typeof track.dataHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(track.dataHash) ||
      !Number.isSafeInteger(track.startUs) ||
      !Number.isSafeInteger(track.endUs) ||
      track.endUs <= track.startUs ||
      !Number.isInteger(track.count) ||
      track.count < 1 ||
      track.count > 0xffffffff ||
      track.count > track.endUs - track.startUs ||
      !Number.isInteger(track.reviewCount) ||
      track.reviewCount < 0 ||
      track.reviewCount > track.count
    ) {
      throw new Error('无效的主体轨迹记录，工程需要外置二进制轨迹')
    }
    ids.add(track.id)
  }
}

// Keep unsupported descriptors opaque on disk. They are never exposed as
// editable tracks or used to resolve existing effect/follow bindings.
export function splitStoredTracks(value: unknown) {
  if (value === undefined) return { tracks: [] as SubjectTrack[], unsupported: [] as unknown[] }
  if (!Array.isArray(value)) throw new Error('无效的主体轨迹列表')
  const tracks: unknown[] = []
  const unsupported: unknown[] = []
  for (const row of value) {
    if (row && typeof row === 'object' && !('startUs' in row) && 'start' in row && 'end' in row)
      unsupported.push(row)
    else tracks.push(row)
  }
  validateSubjectTracks(tracks)
  return { tracks, unsupported }
}

// A review hint only. Even a high-confidence box can be corrected.
export const REVIEW_THRESHOLD = 0.5

export function frameStatus(frame?: TrackFrame) {
  if (!frame) return 'empty'
  if (frame.confirmed) return 'confirmed'
  return frame.score < REVIEW_THRESHOLD ? 'review' : 'done'
}

/** 原素材上的左闭右开帧区间，按显示顺序从第 0 帧计数。 */
export interface Span {
  /** 起始帧索引，包含该帧。 */
  start: number
  /** 结束帧索引，不包含该帧。区间内最后一帧为 end - 1。 */
  end: number
}
export function trackExtent(frames: Frames, clip: Span) {
  const extent = { ...clip, before: 0, after: 0 }
  for (const key of Object.keys(frames)) {
    const index = Number(key)
    if (index < clip.start) {
      extent.before++
      extent.start = Math.min(extent.start, index)
    } else if (index >= clip.end) {
      extent.after++
      extent.end = Math.max(extent.end, index + 1)
    }
  }
  return extent
}

export function editRange(clip: Span, extent: Span, before: boolean, after: boolean) {
  return { start: before ? extent.start : clip.start, end: after ? extent.end : clip.end }
}

// Temporary anchors are a view of the draft. Never stamp their confirmed flag into frames.
export function summarize(frames: Frames, range: Span, extent: Span = range) {
  const temporary = new Set<number>()
  const protect = (i: number) => {
    if (frames[i] && !frames[i].confirmed) temporary.add(i)
  }
  if (extent.start < range.start) protect(range.start)
  if (extent.end > range.end) protect(range.end - 1)

  const runs: (Span & { status: ReturnType<typeof frameStatus> })[] = []
  const checks: number[] = []
  const anchors: number[] = []
  let count = 0
  let first = range.end
  let end = range.start
  for (let i = range.start; i < range.end; i++) {
    const f = frames[i]
    const status = temporary.has(i) ? 'confirmed' : frameStatus(f)
    if (status === 'confirmed') anchors.push(i)
    if (f) {
      first = Math.min(first, i)
      end = i + 1
      count++
    }
    const prev = runs.at(-1)
    if (prev?.status === status) prev.end++
    else {
      if (status === 'review') checks.push(i)
      runs.push({ start: i, end: i + 1, status })
    }
  }
  const status = checks.length ? 'review' : count === range.end - range.start ? 'done' : 'partial'
  return { runs, checks, anchors, temporary, count, first, end, status }
}

export function checkTarget(
  { checks, runs }: ReturnType<typeof summarize>,
  index: number,
  direction: 'previous' | 'next',
): number | undefined {
  if (!checks.length) return
  if (direction === 'next') return checks.find((start) => start > index) ?? checks[0]

  // Skip the current range even when the playhead is several frames into it.
  const currentStart = runs.find((run) => run.start <= index && index < run.end)?.start ?? index
  for (let i = checks.length - 1; i >= 0; i--) {
    if (checks[i] < currentStart) return checks[i]
  }
  return checks.at(-1)
}

export type TrackingDirection = 'backward' | 'forward' | 'both'

/** Anchors are sorted, visible source frames from summarize(). The pivot itself
 * can be corrected. Only the nearest other confirmations limit each sweep. */
export function trackingRanges(clip: Span, pivot: number, anchors: number[]) {
  let start = clip.start
  let end = clip.end
  for (const anchor of anchors) {
    if (anchor < pivot) start = anchor + 1
    if (anchor > pivot) {
      end = anchor
      break
    }
  }
  return {
    backward: { start, end: pivot + 1 },
    forward: { start: pivot, end },
    both: { start, end },
  } satisfies Record<TrackingDirection, Span>
}

export function motionPath(frames: Frames, range: Span) {
  let path = ''
  let connected = false
  for (let i = range.start; i < range.end; i++) {
    const box = frames[i]?.box
    if (box) path += (connected ? 'L' : 'M') + (box[0] + box[2] / 2) + ' ' + (box[1] + box[3] / 2)
    connected = !!box
  }
  return path
}
