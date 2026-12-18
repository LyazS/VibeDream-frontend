import { abortable } from '@/core/utils/abortable'
import type { SubjectMask } from './mask'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type {
  TimelineClipRuntime,
  VisualFrame,
  ExactReadOptions,
  ReleasePreviewResourcesOptions,
} from '@/core/timelineitem/runtime/TimelineClipRuntime'
import type { UnifiedTimeRange } from '@/core/types/timeRange'
import type { MaskReader } from './storage'
import { maskIndex } from './binding'

/** 原画和蒙版各有独立游标，只在同帧到齐后才发布。上屏样本由本层单独持有。 */
export class MaskedClipRuntime implements TimelineClipRuntime {
  private key = ''
  private reader?: MaskReader
  private opening?: Promise<MaskReader>
  private controller?: AbortController
  private shown?: VisualFrame
  private pending?: number
  private disposed = false
  constructor(
    private source: TimelineClipRuntime,
    private item: UnifiedTimelineItemData,
    private asset: UnifiedMediaItemData,
  ) {}
  get mediaType() {
    return this.source.mediaType
  }
  get capabilities() {
    return this.source.capabilities
  }
  get timeRange() {
    return this.source.timeRange
  }
  getPlaybackRate() {
    return this.source.getPlaybackRate()
  }
  requestAudioFrames(...args: Parameters<TimelineClipRuntime['requestAudioFrames']>) {
    return this.source.requestAudioFrames(...args)
  }
  waitAudioFrames(...args: Parameters<TimelineClipRuntime['waitAudioFrames']>) {
    return this.source.waitAudioFrames(...args)
  }
  iterateVisualFrames(...args: Parameters<TimelineClipRuntime['iterateVisualFrames']>) {
    return this.source.iterateVisualFrames(...args)
  }
  clone() {
    return new MaskedClipRuntime(this.source.clone(), this.item, this.asset)
  }
  setTimeRange(range: UnifiedTimeRange) {
    this.clear()
    this.source.setTimeRange(range)
  }
  private clear() {
    this.shown?.videoSample?.close()
    this.shown = undefined
    this.pending = undefined
  }
  private reset() {
    this.clear()
    this.controller?.abort()
    this.opening = undefined
    const reader = this.reader
    this.reader = undefined
    this.item.runtime.maskError = undefined
    return reader?.dispose()
  }
  private resolve() {
    const binding = this.item.subjectMask
    const mask = binding?.enabled
      ? this.asset.metadata?.subjectMasks?.find((m) => m.id === binding.maskId)
      : undefined
    const key = binding?.enabled
      ? [binding.maskId, mask?.dataHash, mask?.startFrame, mask?.endFrame].join(':')
      : ''
    if (key !== this.key) {
      this.key = key
      void this.reset()
    }
    if (binding?.enabled && !mask) throw Error('主体蒙版已失效，请重新选择')
    return mask
  }
  private open(mask: SubjectMask) {
    if (!this.opening) {
      const controller = (this.controller = new AbortController())
      this.opening = import('./openReader')
        .then(({ openReader }) => {
          controller.signal.throwIfAborted()
          return openReader(this.asset, mask, controller.signal)
        })
        .then(async (reader) => {
          if (controller.signal.aborted) {
            await reader.dispose()
            controller.signal.throwIfAborted()
          }
          this.reader = reader
          return reader
        })
      void this.opening.catch((error) => {
        if (!controller.signal.aborted) this.item.runtime.maskError = String(error)
      })
    }
    return this.opening
  }
  async prepare(options: ExactReadOptions = {}) {
    options.signal?.throwIfAborted()
    if (this.disposed) return
    await Promise.all([this.source.prepare(options), this.prepareMask(options)])
    options.signal?.throwIfAborted()
  }
  private async prepareMask(options: ExactReadOptions) {
    try {
      const mask = this.resolve()
      if (
        mask &&
        (this.mediaType === 'image' ||
          (mask.startFrame < this.timeRange.clipEndTime &&
            mask.endFrame > this.timeRange.clipStartTime))
      ) {
        const reader = await abortable(this.open(mask), options.signal)
        await reader.runtime.prepare(options)
      }
    } catch (e) {
      if (!this.disposed && !options.signal?.aborted && (e as Error).name !== 'AbortError')
        this.item.runtime.maskError = String(e)
    }
  }
  peekVisualFrame(t: number, options: ExactReadOptions = {}): VisualFrame | null {
    options.signal?.throwIfAborted()
    if (
      this.disposed ||
      t < this.timeRange.timelineStartTime ||
      t >= this.timeRange.timelineEndTime
    )
      return null
    let mask
    try {
      mask = this.resolve()
    } catch (error) {
      this.item.runtime.maskError = String(error)
      return null
    }
    if (!mask) return this.source.peekVisualFrame(t, options)
    const image = this.mediaType === 'image'
    const desired = maskIndex(this.timeRange, image, t, mask)
    if (desired !== null) void this.open(mask)
    // 给顺序播放中的两路解码器完成一次配对的机会。大跨度定位直接追赶最新目标。
    const target =
      this.pending !== undefined &&
      Math.abs(t - this.pending) <= 3 &&
      (desired === null) === (maskIndex(this.timeRange, image, this.pending, mask) === null)
        ? this.pending
        : t
    const index = maskIndex(this.timeRange, image, target, mask)
    const original = this.source.peekVisualFrame(target, options)
    const matte = index === null ? null : this.reader?.runtime.peekVisualFrame(index, options)
    if (this.reader?.runtime.previewError)
      this.item.runtime.maskError = this.reader.runtime.previewError
    if (
      original?.frameNumber === target &&
      (index === null || (matte?.frameNumber === index && matte.maskPlane))
    ) {
      if (this.shown?.frameNumber !== target) {
        this.clear()
        this.shown = {
          ...original,
          videoSample: original.videoSample?.clone(),
          maskPlane: matte?.maskPlane,
        }
      }
      this.pending = undefined
      if (t !== target) {
        this.source.peekVisualFrame(t, options)
        if (desired !== null) this.reader?.runtime.peekVisualFrame(desired, options)
        this.pending = t
      }
    } else this.pending = target
    return this.shown ?? null
  }
  async waitVisualFrame(t: number, options: ExactReadOptions = {}): Promise<VisualFrame | null> {
    options.signal?.throwIfAborted()
    if (
      this.disposed ||
      t < this.timeRange.timelineStartTime ||
      t >= this.timeRange.timelineEndTime
    )
      return null
    const mask = this.resolve()
    const index = mask ? maskIndex(this.timeRange, this.mediaType === 'image', t, mask) : null
    if (!mask || index === null) return this.source.waitVisualFrame(t, options)
    const reader = await abortable(this.open(mask), options.signal)
    options.signal?.throwIfAborted()
    const [frame, matte] = await Promise.all([
      this.source.waitVisualFrame(t, options),
      reader.runtime.waitVisualFrame(index, options),
    ])
    options.signal?.throwIfAborted()
    if (
      !this.resolve() ||
      reader !== this.reader ||
      frame?.frameNumber !== t ||
      matte?.frameNumber !== index ||
      !matte.maskPlane
    )
      throw Error('无法精确读取主体蒙版')
    return { ...frame, maskPlane: matte.maskPlane }
  }
  releasePreviewResources(options?: ReleasePreviewResourcesOptions) {
    this.pending = undefined
    if (!options?.keepVisualFrame) this.clear()
    if (!options?.keepVisualFrame && !this.reader && this.opening) void this.reset()
    this.reader?.runtime.releasePreviewResources(options)
    this.source.releasePreviewResources(options)
  }
  async dispose() {
    this.disposed = true
    await Promise.all([this.reset(), this.source.dispose()])
  }
}
