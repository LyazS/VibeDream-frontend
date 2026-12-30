/**
 * UnifiedMediaBunnyModule - MediaBunny 渲染系统模块
 *
 * 管理音频时钟、音频节点、解码缓冲和预览渲染。Canvas 由 Vue 组件传入。
 * 播放时上报时钟对应的时间轴帧和结束事件，暂停时监听播放头并节流采样。
 */

import { effectPreviewFrame } from '@/core/custom-effects/timing'
import { ref, watch, type Ref } from 'vue'
import { workerTimer } from '@/core/mediabunny/worker-timer'
import { RENDERER_FPS, AUDIO_DEFAULT_SAMPLE_RATE } from '@/core/mediabunny/constant'
import { throttle } from 'lodash'
import { canEncodeAudio } from 'mediabunny'
import { registerMp3Encoder } from '@mediabunny/mp3-encoder'
import { ModuleRegistry, MODULE_NAMES } from './ModuleRegistry'
import type { UnifiedTimelineModule } from './UnifiedTimelineModule'
import type { UnifiedMediaModule } from './UnifiedMediaModule'
import type { UnifiedConfigModule } from './UnifiedConfigModule'
import type { UnifiedTrackModule } from './UnifiedTrackModule'
import type { UnifiedSelectionModule } from './UnifiedSelectionModule'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { MediaType } from '@/core/mediaitem/types'
import type {
  CustomEffectCompileResult,
  CustomEffectTimelineItemData,
} from '@/core/custom-effects/types'
import type { WrappedAudioBuffer } from 'mediabunny'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import { TimelineItemsBufferManager } from '@/core/mediabunny/TimelineItemsBufferManager'
import type {
  ReleasePreviewResourcesOptions,
  VisualFrame,
} from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { TimelineWebGLRenderer } from '@/core/webgl2/renderer/TimelineWebGLRenderer'
import {
  downloadBlob,
  type CaptureTimelineFrameOptions,
  TimelineFrameCaptureSession,
} from '@/core/utils/timelineFrameCapture'

if (!(await canEncodeAudio('mp3'))) {
  registerMp3Encoder()
  console.log('已注册mp3编码器')
}

/** 预览引擎读取控制器的状态，再通过回调上报音频时钟对应的帧和播完事件。 */
interface PreviewPlaybackBinding {
  readonly currentFrame: Readonly<Ref<number>>
  readonly isPlaying: Readonly<Ref<boolean>>
  onFrame(frameN: number): void
  onEnded(endFrameN: number): void
}

interface AudioRequestToken {
  requestId: number
  generation: number
}

export function createUnifiedMediaBunnyModule(
  registry: ModuleRegistry,
  contentEndTimeN: Ref<number>,
  playback: PreviewPlaybackBinding,
  prepareMedia?: CaptureTimelineFrameOptions['prepareMedia'],
) {
  const timelineModule = registry.get<UnifiedTimelineModule>(MODULE_NAMES.TIMELINE)
  const mediaModule = registry.get<UnifiedMediaModule>(MODULE_NAMES.MEDIA_ASSET)
  const configModule = registry.get<UnifiedConfigModule>(MODULE_NAMES.CONFIG)
  const trackModule = registry.get<UnifiedTrackModule>(MODULE_NAMES.TRACK)
  const selectionModule = registry.get<UnifiedSelectionModule>(MODULE_NAMES.SELECTION)

  // ==================== 状态定义 ====================

  // 模块就绪状态
  const isMediaBunnyReady = ref(false)
  const mediaBunnyError = ref<string | null>(null)

  // Canvas 相关（由外部传入）
  let mCanvas: HTMLCanvasElement | null = null
  let mWebGLRenderer: TimelineWebGLRenderer | null = null

  // 渲染循环相关
  let mRenderLoopCleanup: (() => void) | null = null
  let mPlaybackListenersCleanup: (() => void) | null = null
  const mExpectFrameTimeMs: number = 1000 / RENDERER_FPS
  let mUpdatingClip: boolean = false
  let mCanvasRenderInFlight = false
  let mPendingCanvasRender: {
    timelineItems: UnifiedTimelineItemData<MediaType>[]
    customEffectItems: CustomEffectTimelineItemData[]
    frame: number
    tailPreview: boolean
  } | null = null

  // ✨ 双缓冲管理器
  let mBufferManager: TimelineItemsBufferManager | null = null

  // Web Audio API 相关
  let mAudioContext: AudioContext | null = null
  let mGainNode: GainNode | null = null

  // 音频调度相关
  const mQueuedAudioNodes = new Set<AudioBufferSourceNode>()
  // 音频调度序号。清理音频时递增，解码返回后仅在序号仍匹配时调度音频。
  // 这样暂停、停止或定位前发起的解码即使稍后完成，也会跳过音频入队。
  let mAudioScheduleGenerationN = 0

  // 时间同步锚点（用于音频调度）
  let mAudioContextStartTimeS: number | null = null
  let mPlaybackTimeAtStartS: number = 0

  // 最近一次提交给 clip 更新流程的帧，用于判断预览是否需要追上播放头。
  const mCurrentBunnyFrameN = ref(0)
  // 项目时长（帧数）
  let mTimelineDurationN: number = 0

  // 播放预览音频请求按片段去重，旧请求由调度代次统一失效。
  const mAudioRequestInFlight = new Map<string, AudioRequestToken>()
  let mNextAudioRequestId = 0

  // ==================== 画布管理 ====================

  /**
   * 设置 Canvas 元素并初始化渲染系统
   * @param canvasElement Canvas 元素引用（从 BunnyRender.vue 传入）
   */
  async function setCanvas(canvasElement: HTMLCanvasElement): Promise<void> {
    try {
      if (!canvasElement) {
        throw new Error('Canvas 元素不能为空')
      }

      // 设置 Canvas 引用
      mCanvas = canvasElement
      mWebGLRenderer = new TimelineWebGLRenderer({
        canvas: mCanvas,
        getTrack: (trackId: string) => trackModule.getTrack(trackId),
        getMediaItem: (mediaItemId: string) => mediaModule.getMediaItem(mediaItemId),
        trackIndexMap: () => trackModule.trackIndexMap.value,
        getSelectedTimelineItemId: () => selectionModule.selectedClipTimelineItemId.value,
      })
      timelineModule.setCustomEffectItemRemovedHandler?.((itemId) => {
        mWebGLRenderer?.disposeCustomEffectItem(itemId)
      })
      watch(
        () => configModule.projectId?.value,
        () => mWebGLRenderer?.resetCustomEffects(),
      )
      console.log('✅ Canvas 元素已设置', {
        width: mCanvas.width,
        height: mCanvas.height,
      })

      // ✨ 初始化缓冲管理器
      mBufferManager = new TimelineItemsBufferManager(RENDERER_FPS)

      // 初始化音频系统
      initializeAudioSystem()
      // 设置播放监听器
      setupPlaybackListeners()
      // 初始化就启动渲染循环
      startRenderLoop()

      // 标记为就绪
      isMediaBunnyReady.value = true
      mediaBunnyError.value = null

      console.log('✅ MediaBunny 渲染系统初始化完成')
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      mediaBunnyError.value = `MediaBunny 初始化失败: ${errorMessage}`
      isMediaBunnyReady.value = false
      throw error
    }
  }

  /**
   * 销毁 MediaBunny 渲染系统
   */
  async function destroy(): Promise<void> {
    console.log('🧹 清理 MediaBunny 渲染系统资源')

    // 停止渲染循环
    stopRenderLoop()
    for (const copy of previewCopies) copy.cancel()
    mPlaybackListenersCleanup?.()
    mPlaybackListenersCleanup = null

    // 停止所有音频
    stopAllAudioNodes()

    // 清空 Canvas（如果存在）
    if (mCanvas && mWebGLRenderer) {
      mWebGLRenderer.clear()
    }

    // 关闭 AudioContext
    const audioContext = mAudioContext
    mAudioContext = null
    mAudioContextStartTimeS = null

    // ✨ 清理缓冲管理器
    if (mBufferManager) {
      mBufferManager.clearBuffers()
      mBufferManager = null
    }
    releaseAllPreviewResources(timelineModule.timelineItems.value)

    // 清理引用（不删除 canvas 元素，由 Vue 组件管理）
    mWebGLRenderer?.dispose()
    mWebGLRenderer = null
    mCanvas = null
    mGainNode = null

    // 清理状态
    isMediaBunnyReady.value = false

    await audioContext?.close()
    console.log('✅ MediaBunny 渲染系统资源清理完成')
  }

  // ==================== 渲染循环 ====================

  /**
   * 启动渲染循环
   */
  function startRenderLoop(): void {
    if (mRenderLoopCleanup) {
      console.warn('⚠️ 渲染循环已在运行')
      return
    }

    const renderStartMs = performance.now()
    let renderRunCntN = 0
    mRenderLoopCleanup = workerTimer(() => {
      // 使用真实时间作为基准，避免音画不同步
      if ((performance.now() - renderStartMs) / (mExpectFrameTimeMs * renderRunCntN) < 1) {
        return
      }

      const isPlaying = playback.isPlaying.value
      const currentTime = getCurrentPlaybackTimeS() * RENDERER_FPS
      // 暂停定位来自精确帧号，秒数往返转换的浮点误差不能把边界提前一帧。
      const currentTimeN = isPlaying ? Math.floor(currentTime) : Math.round(currentTime)

      // 引擎上报时间轴末尾，由 Playback 更新播放状态并调用音频清理。
      if (isPlaying && currentTimeN >= mTimelineDurationN) {
        playback.onEnded(mTimelineDurationN)
        console.log('✅ 播放结束')
        return
      }

      // 选中效果的尾边界只调整预览采样，播放头、定位与播放时钟仍指向 end。
      const selectedId = selectionModule.selectedClipTimelineItemId.value
      const selected =
        !isPlaying && selectedId
          ? timelineModule.customEffectItems.value.find((item) => item.id === selectedId)
          : undefined
      const previewFrame = effectPreviewFrame(
        currentTimeN,
        selected,
        isPlaying,
        (id) => trackModule.getTrack(id)?.isVisible === true,
      )

      // 不断更新clip帧数据,如果是播放则需要解码音频
      scheduleFrameWork(timelineModule.timelineItems.value, previewFrame, isPlaying)
      mCurrentBunnyFrameN.value = currentTimeN
      if (isPlaying) playback.onFrame(currentTimeN)

      // 渲染到 Canvas，视觉缓存由各时间轴片段 runtime 持有。
      requestCanvasRender(previewFrame, previewFrame !== currentTimeN)

      renderRunCntN++
    }, mExpectFrameTimeMs)

    console.log('🎬 MediaBunny 渲染循环已启动')
  }

  /**
   * 停止渲染循环
   */
  function stopRenderLoop(): void {
    if (mRenderLoopCleanup) {
      mRenderLoopCleanup()
      mRenderLoopCleanup = null
      console.log('⏸️ MediaBunny 渲染循环已停止')
    }
  }

  /**
   * 获取当前播放时间（秒）
   * 使用 AudioContext 时钟作为基准，确保精确同步
   */
  function getCurrentPlaybackTimeS(): number {
    if (!playback.isPlaying.value || !mAudioContext || mAudioContextStartTimeS === null) {
      return mPlaybackTimeAtStartS
    }

    return mAudioContext.currentTime - mAudioContextStartTimeS + mPlaybackTimeAtStartS
  }

  /** 收集本次预览渲染要使用的视觉帧快照，不在渲染循环中等待解码。 */
  function collectPreviewFrames(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    currentFrameN: number,
    tailPreview: boolean,
  ): Map<string, VisualFrame> | undefined {
    let waiting = false
    const visualFrames = new Map<string, VisualFrame>()
    const selectedTimelineItemId = selectionModule.selectedClipTimelineItemId.value

    for (const item of timelineItems) {
      const runtime = item.runtime.clipRuntime
      if (!runtime?.capabilities.visual) {
        continue
      }

      const isSelectedBoundaryFrame =
        selectedTimelineItemId === item.id &&
        TimelineItemQueries.hasVisualProperties(item) &&
        currentFrameN === item.timeRange.timelineEndTime
      if (
        !isSelectedBoundaryFrame &&
        (currentFrameN < item.timeRange.timelineStartTime ||
          currentFrameN >= item.timeRange.timelineEndTime)
      ) {
        continue
      }

      const sampleFrameN = isSelectedBoundaryFrame
        ? Math.max(item.timeRange.timelineStartTime, item.timeRange.timelineEndTime - 1)
        : currentFrameN
      const visualFrame = runtime.peekVisualFrame(sampleFrameN)
      // 尾边界等待可见视频解码到指定帧，仍需请求其它片段，避免串行等待。
      if (
        tailPreview &&
        item.mediaType === 'video' &&
        trackModule.getTrack(item.trackId)?.isVisible &&
        visualFrame?.frameNumber !== sampleFrameN
      )
        waiting = true
      if (visualFrame) visualFrames.set(item.id, visualFrame)
    }

    return waiting ? undefined : visualFrames
  }

  /** 释放已经离开前后台播放窗口的预览解码资源。 */
  function releaseOutOfWindowPreviewResources(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    currentFrameN: number,
  ): void {
    const retainedItemIds = mBufferManager?.getRetainedItemIds(currentFrameN)
    if (!retainedItemIds) return

    const selectedTimelineItemId = selectionModule.selectedClipTimelineItemId.value
    const releasedItemIds = new Set<string>()
    for (const item of timelineItems) {
      const isSelectedBoundaryFrame =
        selectedTimelineItemId === item.id &&
        TimelineItemQueries.hasVisualProperties(item) &&
        currentFrameN === item.timeRange.timelineEndTime
      if (retainedItemIds.has(item.id) || isSelectedBoundaryFrame) continue

      releasedItemIds.add(item.id)
      item.runtime.clipRuntime?.releasePreviewResources()
    }

    mBufferManager?.invalidatePreparedClips(releasedItemIds)
  }

  /** 在 seek 或停止时释放所有时间轴项目的预览解码资源。 */
  function releaseAllPreviewResources(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    options: ReleasePreviewResourcesOptions = {},
  ): void {
    for (const item of timelineItems) {
      item.runtime.clipRuntime?.releasePreviewResources(options)
    }
  }

  /** 暂停态定位：保留当前上屏帧，等解码追上后再切换，避免中间闪黑。 */
  function seekPreviewFrame(frameN: number): void {
    const clampedFrameN = Math.max(0, Math.min(mTimelineDurationN, frameN))
    stopPlayback(clampedFrameN, true, { keepVisualFrame: true })
  }

  /** 请求一个片段的预览音频，并用调度代次丢弃过期结果。 */
  function requestClipAudio(
    item: UnifiedTimelineItemData<MediaType>,
    currentFrameN: number,
    volume: number,
  ): void {
    const runtime = item.runtime.clipRuntime
    if (
      !runtime?.capabilities.audio ||
      mAudioRequestInFlight.has(item.id) ||
      !playback.isPlaying.value
    ) {
      return
    }

    const requestToken: AudioRequestToken = {
      requestId: ++mNextAudioRequestId,
      generation: mAudioScheduleGenerationN,
    }
    mAudioRequestInFlight.set(item.id, requestToken)
    const scheduleChunk = (chunk: WrappedAudioBuffer): void => {
      if (requestToken.generation === mAudioScheduleGenerationN) {
        scheduleAudioBuffers([chunk], runtime.getPlaybackRate(), volume)
      }
    }
    const audioRequest = runtime.requestAudioFrames(currentFrameN, scheduleChunk)
    void audioRequest
      .catch((error) => {
        if (requestToken.generation === mAudioScheduleGenerationN) {
          console.error(`❌ 预览音频读取失败: ${item.id}`, error)
        }
      })
      .finally(() => {
        if (mAudioRequestInFlight.get(item.id)?.requestId === requestToken.requestId) {
          mAudioRequestInFlight.delete(item.id)
        }
      })
  }

  /** 调度当前播放帧的缓冲和音频请求。 */
  function scheduleFrameWork(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    currentTimeN: number,
    isPlaying: boolean,
  ): void {
    if (mUpdatingClip) return
    mUpdatingClip = true

    try {
      const itemsToProcess =
        mBufferManager && isPlaying
          ? mBufferManager.getItemsForRendering(timelineItems, currentTimeN)
          : timelineItems

      if (isPlaying && mBufferManager) {
        releaseOutOfWindowPreviewResources(timelineItems, currentTimeN)
      }

      if (isPlaying && mBufferManager && mBufferManager.shouldUpdateBuffer(currentTimeN)) {
        void mBufferManager
          .updateBackBuffer(timelineItems, currentTimeN)
          .then(({ bufferedItems }) => {
            mWebGLRenderer?.prepareRenderChains(
              bufferedItems,
              timelineModule.customEffectItems?.value ?? [],
            )
          })
      }

      const selectedTimelineItemId = selectionModule.selectedClipTimelineItemId.value
      for (const item of itemsToProcess) {
        const runtime = item.runtime.clipRuntime
        if (!runtime) {
          continue
        }

        const shouldPreviewSelectedBoundaryFrame =
          selectedTimelineItemId === item.id &&
          TimelineItemQueries.hasVisualProperties(item) &&
          currentTimeN === item.timeRange.timelineEndTime
        if (isPlaying && currentTimeN < item.timeRange.timelineStartTime) {
          continue
        }

        const track = trackModule.getTrack(item.trackId)
        const isTrackMuted = track?.isMuted ?? false
        const audioConfig = (
          TimelineItemQueries.getResolvedRenderConfig(item) as {
            audio?: { isMuted?: boolean; volume?: number }
          }
        ).audio
        const isItemMuted = audioConfig?.isMuted ?? false
        const itemVolume = audioConfig?.volume ?? 1
        const shouldPlayAudioForItem =
          !shouldPreviewSelectedBoundaryFrame && !isTrackMuted && !isItemMuted && isPlaying

        if (shouldPlayAudioForItem) {
          requestClipAudio(item, currentTimeN, itemVolume)
        }
      }
    } finally {
      mUpdatingClip = false
    }
  }

  // WebGL 默认帧缓冲在合成后可能被清空。只在有请求时，于下一次预览提交后立即复制。
  const previewCopies = new Set<{
    frame: number
    read: (source: HTMLCanvasElement) => void
    cancel: () => void
  }>()

  function copyPreviewFrame(frame: number, signal: AbortSignal) {
    return new Promise<HTMLCanvasElement>((resolve, reject) => {
      signal.throwIfAborted()
      if (!mCanvas || !mWebGLRenderer) throw Error('Preview unavailable')
      function release() {
        previewCopies.delete(copy)
        signal.removeEventListener('abort', copy.cancel)
      }
      const copy = {
        frame,
        read(source: HTMLCanvasElement) {
          release()
          try {
            const canvas = document.createElement('canvas')
            canvas.width = source.width
            canvas.height = source.height
            canvas.getContext('2d')!.drawImage(source, 0, 0)
            resolve(canvas)
          } catch (error) {
            reject(error)
          }
        },
        cancel() {
          release()
          reject(signal.reason ?? Error('Preview closed'))
        },
      }
      previewCopies.add(copy)
      signal.addEventListener('abort', copy.cancel, { once: true })
    })
  }

  /** 将本次渲染需要的视觉帧快照传给 WebGL。渲染串行执行，过期帧直接丢弃。 */
  function renderToCanvasWrapper(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    customEffectItems: CustomEffectTimelineItemData[],
    currentTimeN: number,
    tailPreview: boolean,
  ): Promise<void> {
    if (!mCanvas || !mWebGLRenderer) return Promise.resolve()
    const frame = tailPreview ? currentTimeN + 1 : currentTimeN
    const copies = previewCopies.size
      ? [...previewCopies].filter((copy) => copy.frame === frame && !playback.isPlaying.value)
      : undefined
    const visualFrames = collectPreviewFrames(
      timelineItems,
      currentTimeN,
      tailPreview || !!copies?.length,
    )
    if (!visualFrames) return Promise.resolve()
    const source = mCanvas
    const rendered = mWebGLRenderer.render(
      timelineItems,
      currentTimeN,
      visualFrames,
      customEffectItems,
    )
    if (!copies?.length) return rendered
    return rendered.then(() => {
      for (const copy of copies) {
        if (previewCopies.has(copy) && source === mCanvas) copy.read(source)
      }
    })
  }

  function requestCanvasRender(currentTimeN: number, tailPreview: boolean): void {
    if (!mCanvas || !mWebGLRenderer) return
    mPendingCanvasRender = {
      timelineItems: timelineModule.timelineItems.value,
      customEffectItems: timelineModule.customEffectItems.value,
      frame: currentTimeN,
      tailPreview,
    }
    if (!mCanvasRenderInFlight) void drainCanvasRender()
  }

  async function drainCanvasRender(): Promise<void> {
    mCanvasRenderInFlight = true
    try {
      while (mPendingCanvasRender) {
        const task = mPendingCanvasRender
        mPendingCanvasRender = null
        await renderToCanvasWrapper(
          task.timelineItems,
          task.customEffectItems,
          task.frame,
          task.tailPreview,
        )
      }
    } catch (error) {
      console.error('❌ 预览 WebGL 渲染失败:', error)
    } finally {
      mCanvasRenderInFlight = false
    }
  }

  // ==================== 音频系统 ====================

  /**
   * 初始化音频系统
   */
  function initializeAudioSystem(): void {
    mAudioContext = new AudioContext({
      sampleRate: AUDIO_DEFAULT_SAMPLE_RATE,
    })
    mGainNode = mAudioContext.createGain()
    mGainNode.connect(mAudioContext.destination)
    console.log(`🎧 AudioContext 已创建，采样率: ${mAudioContext.sampleRate}Hz`)
  }

  /**
   * 调度音频缓冲
   */
  function scheduleAudioBuffers(
    wrappedBuffers: WrappedAudioBuffer[],
    rate: number,
    volume: number,
  ): void {
    if (!mAudioContext || !mGainNode) return

    for (const wrapped of wrappedBuffers) {
      const node = mAudioContext.createBufferSource()
      node.buffer = wrapped.buffer // 直接使用 AudioBuffer，无需转换
      node.playbackRate.value = rate

      // 为每个音频节点创建独立的增益节点以控制音量
      const gainNode = mAudioContext.createGain()
      gainNode.gain.value = volume
      node.connect(gainNode)
      gainNode.connect(mGainNode)

      const startTimestampS = mAudioContextStartTimeS! + wrapped.timestamp - mPlaybackTimeAtStartS
      const curTimeS = mAudioContext.currentTime
      if (startTimestampS >= curTimeS) {
        node.start(startTimestampS)
      } else {
        node.start(curTimeS, curTimeS - startTimestampS)
      }
      mQueuedAudioNodes.add(node)
      node.onended = () => {
        mQueuedAudioNodes.delete(node)
      }

      // ✅ 不需要 close()，AudioBuffer 由浏览器自动管理
    }
  }

  /**
   * 停止所有音频节点
   */
  function stopAllAudioNodes(): void {
    // 已在解码的音频也会失效，避免暂停后重新排入音频节点。
    mAudioScheduleGenerationN++
    mAudioRequestInFlight.clear()
    for (const node of mQueuedAudioNodes) {
      try {
        node.stop()
      } catch (_err) {
        // 忽略已停止的节点
      }
    }
    mQueuedAudioNodes.clear()
  }

  // ==================== 播放控制 ====================

  /** 恢复音频设备，控制器确认播放请求仍有效后再设定起播锚点。 */
  async function preparePlayback(): Promise<boolean> {
    const audioContext = mAudioContext
    if (!audioContext) return false

    try {
      if (audioContext.state === 'suspended') await audioContext.resume()
      return mAudioContext === audioContext
    } catch (error) {
      if (mAudioContext === audioContext) console.error('❌ 恢复预览音频失败:', error)
      return false
    }
  }

  function startPlayback(startFrameN: number): void {
    if (!mAudioContext) return
    // 拖动播放头时排队但还没执行的定位必须在起播前落实：直接丢弃会让预览缓存停在
    // seek 之前的旧帧，起播第一帧先闪回旧画面再追上播放头。
    throttledSeekToFrame.flush()
    if (Math.round(mPlaybackTimeAtStartS * RENDERER_FPS) !== startFrameN) {
      seekPreviewFrame(startFrameN)
    }
    mAudioContextStartTimeS = mAudioContext.currentTime
    mPlaybackTimeAtStartS = startFrameN / RENDERER_FPS

    console.log('▶️ MediaBunny 开始播放')
  }
  function stopPlayback(
    frameN: number,
    clearBuffers = false,
    releaseOptions: ReleasePreviewResourcesOptions = {},
  ): void {
    stopAllAudioNodes()
    if (clearBuffers) {
      mBufferManager?.clearBuffers()
      releaseAllPreviewResources(timelineModule.timelineItems.value, releaseOptions)
    }
    mAudioContextStartTimeS = null
    mPlaybackTimeAtStartS = frameN / RENDERER_FPS
  }

  /**
   * 更新项目时长
   * @param newDurationN 项目时长（帧数，number类型）
   */
  function updateTimelineDuration(newDurationN: number): void {
    mTimelineDurationN = newDurationN
    const durationS = newDurationN / RENDERER_FPS
    console.log(`🎯 更新项目时长: ${durationS.toFixed(2)}s ${newDurationN}帧`)
  }

  // ==================== 事件监听 ====================

  // 拖动时按 100 ms 节流定位，执行时取最新目标帧并跳过中间请求。
  // 解码由渲染循环调度，同一个 clip 正在解码时 tickN 会跳过重复请求。
  const throttledSeekToFrame = throttle(() => {
    const frameN = playback.currentFrame.value
    if (!playback.isPlaying.value && frameN !== mCurrentBunnyFrameN.value) {
      seekPreviewFrame(frameN)
    }
  }, 100)
  /**
   * 设置播放监听器
   * 暂停态按节流节奏消费播放头位置，画布和解码由渲染循环推进。
   */
  function setupPlaybackListeners(): void {
    mPlaybackListenersCleanup?.()

    // 监听时间轴时长变化，自动更新 MediaBunny 播放器时长
    const stopWatchingDuration = watch(
      contentEndTimeN,
      (newDurationN) => {
        updateTimelineDuration(newDurationN)
        console.log(`🎯 [MediaBunny] 时间轴时长变化，已更新播放器时长: ${newDurationN}帧`)
      },
      { immediate: true },
    )

    const stopWatchingFrame = watch(
      [playback.currentFrame, mCurrentBunnyFrameN],
      ([playbackFrameN, bunnyFrameN]) => {
        if (playbackFrameN !== bunnyFrameN && !playback.isPlaying.value) {
          throttledSeekToFrame()
        }
      },
      { immediate: true },
    )

    // 画布销毁或重新绑定时同时撤销监听和待执行的定位。
    mPlaybackListenersCleanup = () => {
      stopWatchingFrame()
      stopWatchingDuration()
      throttledSeekToFrame.cancel()
    }

    console.log('✅ MediaBunny 播放监听器已设置')
  }

  // ==================== 工具方法 ====================

  /**
   * 检查 MediaBunny 是否可用
   * @returns 是否可用
   */
  function isMediaBunnyAvailable(): boolean {
    return !!(mCanvas && mWebGLRenderer && isMediaBunnyReady.value && !mediaBunnyError.value)
  }

  /** 重建当前工程中引用该效果包的所有预览实例。 */
  async function recompileCustomEffectPackage(
    directoryId: string,
    trigger: 'manual' | 'offscreen' = 'manual',
    signal?: AbortSignal,
  ): Promise<CustomEffectCompileResult> {
    const renderer = mWebGLRenderer
    if (!renderer) throw new Error('预览渲染器未初始化')
    const items = timelineModule.customEffectItems.value.filter(
      (item) => item.effectDirectoryId === directoryId,
    )
    return renderer.recompileCustomEffectPackage(directoryId, items, trigger, signal)
  }

  // ==================== 截帧功能 ====================

  /** 创建独立的离屏截帧会话，构造时固定工程数据并传递取消与素材准备入口。 */
  function createFrameCaptureSession(
    options: CaptureTimelineFrameOptions = {},
  ): TimelineFrameCaptureSession {
    return new TimelineFrameCaptureSession({
      videoWidth: configModule.videoResolution.value.width,
      videoHeight: configModule.videoResolution.value.height,
      timelineItems: timelineModule.timelineItems.value,
      customEffectItems: timelineModule.customEffectItems.value,
      projectId: configModule.projectId.value,
      recompilePreviewPackage: recompileCustomEffectPackage,
      frameNumbers: options.frameNumbers,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      prepareMedia: options.prepareMedia ?? prepareMedia,
      tracks: trackModule.tracks.value.map((track) => ({
        id: track.id,
        isVisible: track.isVisible,
        isMuted: track.isMuted,
      })),
      getMediaItem: (mediaItemId: string) => mediaModule.getMediaItem(mediaItemId),
    })
  }

  /**
   * 使用独立离屏渲染会话截取指定时间轴帧。
   * 有效果包时重建预览实例，保持播放状态和播放头位置。
   */
  async function captureTimelineFrame(
    frameNumberN: number,
    options: CaptureTimelineFrameOptions = {},
  ): Promise<Blob> {
    const session = createFrameCaptureSession(options)

    try {
      return await session.captureFrame(frameNumberN, options)
    } finally {
      await session.dispose()
    }
  }

  async function captureTimelineFrames(
    frameNumbersN: number[],
    options: CaptureTimelineFrameOptions = {},
  ): Promise<Blob[]> {
    const session = createFrameCaptureSession(options)

    try {
      return await session.captureFrames(frameNumbersN, options)
    } finally {
      await session.dispose()
    }
  }

  /**
   * 截取当前播放头对应的合成画面并下载
   * @param filename 下载文件名（可选，默认为 'screenshot-时间戳.png'）
   * @returns Promise<Blob> 返回截取的 Blob 对象
   */
  async function captureCanvasFrame(filename?: string): Promise<Blob> {
    try {
      const blob = await captureTimelineFrame(playback.currentFrame.value)

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5)
      const defaultFilename = `screenshot-${timestamp}.png`
      const finalFilename = filename || defaultFilename

      downloadBlob(blob, finalFilename)
      console.log(`📸 画布截帧成功: ${finalFilename}`)
      return blob
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      console.error('❌ 画布截帧失败:', errorMessage)
      throw error
    }
  }

  // ==================== 导出接口 ====================

  return {
    // 状态
    isMediaBunnyReady,
    mediaBunnyError,

    // 画布管理
    setCanvas,
    destroy,

    // 播放控制
    preparePlayback,
    startPlayback,
    stopPlayback,

    // 效果包
    recompileCustomEffectPackage,

    // 截帧功能
    copyPreviewFrame,
    createFrameCaptureSession,
    captureTimelineFrame,
    captureTimelineFrames,
    captureCanvasFrame,

    // 工具方法
    isMediaBunnyAvailable,
  }
}

// 导出类型定义
export type UnifiedMediaBunnyModule = ReturnType<typeof createUnifiedMediaBunnyModule>
