import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { detectSceneAdv } from './scene-detector-adv'
import { detectSceneTransNetV2 } from './scene-detector-transnetv2'
import type { TransNetV2ProgressEvent } from './transnetv2/types'

interface SceneDetectionOptions {
  signal: AbortSignal
  onModelProgress?: (event: TransNetV2ProgressEvent) => void
  onFallback?: () => void
  onFallbackProgress?: (current: number, total: number, message: string) => void
}

/** 只检测片段内部的时间轴绝对帧，是否切分由调用方决定。 */
export async function detectSceneCuts(
  clip: UnifiedTimelineItemData,
  media: UnifiedMediaItemData | undefined,
  options: SceneDetectionOptions,
): Promise<number[]> {
  const { signal } = options
  signal.throwIfAborted()
  const { timelineStartTime, timelineEndTime } = clip.timeRange
  let boundaries: bigint[]
  try {
    const file = media?.runtime.bunny?.bunnyMedia?.getOriFile()
    if (!file) throw new Error('无法获取原始文件')
    boundaries = await detectSceneTransNetV2(clip, file, {
      signal,
      onProgress: options.onModelProgress,
    })
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof Error && error.name === 'AbortError') throw error
    console.warn('TransNetV2 智能分镜不可用，回退到快速检测:', error)
    options.onFallback?.()
    boundaries = await detectSceneAdv(clip, {
      peakDetection: { minProminence: 0.03, minHeight: 0.08, minDistance: 15 },
      maxSize: 600,
      signal,
      onProgress: options.onFallbackProgress,
      enableChart: false,
    })
  }

  // 快速检测取消时也可能返回空数组，不能当作没有切点。
  signal.throwIfAborted()
  return [...new Set(boundaries.map(Number))]
    .filter((frame) => frame > timelineStartTime && frame < timelineEndTime)
    .sort((a, b) => a - b)
}
