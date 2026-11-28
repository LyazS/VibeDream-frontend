import type { CreateTimelineClipRuntimeOptions, TimelineClipRuntime } from './TimelineClipRuntime'
import { MediaBunnyTimelineClipRuntime } from './MediaBunnyTimelineClipRuntime'
import { StaticTimelineClipRuntime } from './StaticTimelineClipRuntime'

/** 根据媒体类型创建对应的时间轴片段 runtime。 */
export function createTimelineClipRuntime(
  options: CreateTimelineClipRuntimeOptions,
): TimelineClipRuntime {
  if (options.mediaType === 'image') {
    // 图片直接使用媒体库持有的 ImageBitmap，不需要创建 MediaBunny runtime。
    if (!options.imageBitmap) throw new Error('图片运行时需要 imageBitmap')
    return new StaticTimelineClipRuntime('image', options.imageBitmap, options.timeRange)
  }

  if (!options.bunnyMedia) {
    throw new Error(`${options.mediaType} 运行时需要 bunnyMedia`)
  }

  // 视频和音频共享 BunnyMedia 的 MediaBunny Input，runtime 只持有独立读取游标。
  return new MediaBunnyTimelineClipRuntime(options.mediaType, options.bunnyMedia, options.timeRange)
}
