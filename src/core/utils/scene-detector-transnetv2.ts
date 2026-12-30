import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { TransNetV2ProgressEvent } from './transnetv2/types'
import TransNetV2Worker from './transnetv2/transnetv2.worker.ts?worker'

export async function detectSceneTransNetV2(
  itemData: UnifiedTimelineItemData,
  file: File,
  config: {
    threshold?: number
    minShotFrames?: number
    signal?: AbortSignal
    onProgress?: (event: TransNetV2ProgressEvent) => void
  } = {},
): Promise<bigint[]> {
  config.signal?.throwIfAborted()
  if (typeof VideoFrame === 'undefined') {
    throw new Error('当前浏览器不支持 VideoFrame')
  }

  const timeRange = itemData.timeRange

  return new Promise<bigint[]>((resolve, reject) => {
    const worker = new TransNetV2Worker()

    let settled = false

    const cleanup = () => {
      config.signal?.removeEventListener('abort', onAbort)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      worker.terminate()
    }

    const onAbort = () => {
      if (!settled) {
        settled = true
        cleanup()
        reject(config.signal?.reason)
      }
    }

    config.signal?.addEventListener('abort', onAbort)

    worker.onmessage = (e: MessageEvent) => {
      if (settled) return
      const { type } = e.data

      if (type === 'progress') {
        config.onProgress?.(e.data.event as TransNetV2ProgressEvent)
      } else if (type === 'done') {
        settled = true
        cleanup()
        try {
          resolve((e.data.boundaries as string[]).map((s) => BigInt(s)))
        } catch (error) {
          reject(error)
        }
      } else if (type === 'error') {
        settled = true
        cleanup()
        if (e.data.message === '场景检测已取消') {
          reject(new DOMException(e.data.message, 'AbortError'))
        } else {
          reject(new Error(e.data.message))
        }
      }
    }

    worker.onmessageerror = () => {
      if (!settled) {
        settled = true
        cleanup()
        reject(new Error('分镜回复无效'))
      }
    }
    worker.onerror = (e: ErrorEvent) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(e.message || 'Worker 执行出错'))
    }

    try {
      worker.postMessage({
        type: 'detect',
        file,
        timeRange: {
          timelineStartTime: timeRange.timelineStartTime,
          timelineEndTime: timeRange.timelineEndTime,
          clipStartTime: timeRange.clipStartTime,
          clipEndTime: timeRange.clipEndTime,
        },
        config: {
          threshold: config.threshold,
          minShotFrames: config.minShotFrames,
        },
      })
    } catch (error) {
      settled = true
      cleanup()
      reject(error)
    }
  })
}
