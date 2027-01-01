import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { sampleTime, sourceFrameAt } from '@/core/segmentation/frames'
import type { UnifiedTimeRange } from '@/core/types/timeRange'
import { abortable } from '@/core/utils/abortable'
import { decodeBatch, sampleBatchSize } from '../videoSamples'

/** 两个分镜算法共用同一时间映射，工程帧由源帧区间线性采样。 */
export async function* sceneFrames(file: File, range: UnifiedTimeRange, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const media = new BunnyMedia(file)
  try {
    await abortable(media.ready, signal)
    const decode = media.videoSamplesAtTimestamps()
    if (!decode) throw Error('视频轨道不可用')
    const { timelineStartTime, timelineEndTime, clipStartTime, clipEndTime } = range
    for (let first = timelineStartTime; first < timelineEndTime; first += sampleBatchSize) {
      signal?.throwIfAborted()
      const timestamps = Array.from(
        { length: Math.min(sampleBatchSize, timelineEndTime - first) },
        (_, i) => {
          const index = first + i
          // 普通视频保留变速片段的小数采样点，写入器视频按实际源帧取中点。
          const sourceFrame = media.isWriterVideo
            ? sourceFrameAt(range, index)
            : clipStartTime +
              ((index - timelineStartTime) / (timelineEndTime - timelineStartTime)) *
                (clipEndTime - clipStartTime)
          return sampleTime(sourceFrame, media.isWriterVideo)
        },
      )
      for await (const { offset, sample } of decodeBatch(decode, timestamps, signal)) {
        signal?.throwIfAborted()
        const frame = sample?.toVideoFrame()
        try {
          yield { index: first + offset, frame, rotation: media.clockwiseRotation }
        } finally {
          frame?.close()
        }
      }
    }
  } finally {
    await media.dispose()
  }
}
