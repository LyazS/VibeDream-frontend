import {
  type Output,
  type VideoEncodingConfig,
  type VideoSample,
  VideoSampleSource,
} from 'mediabunny'
import { abortable } from '@/core/utils/abortable'

/** 视频写入器和灰度自检共享首帧初始化、样本归还与取消顺序。调用方串行提交样本。 */
export function createVideoTrack(
  config: VideoEncodingConfig,
  signal: AbortSignal,
  reportCleanupError: (error: unknown) => void,
) {
  let initializing: Promise<void> | undefined
  let initialized = false
  const source = new VideoSampleSource({
    ...config,
    onEncoderConfig: () => signal.throwIfAborted(),
    onEncodedSample() {
      initialized = true
      initializing = undefined
      signal.throwIfAborted()
    },
  })

  async function add(sample: VideoSample) {
    try {
      signal.throwIfAborted()
      const adding = source.add(sample)
      if (!initialized) initializing = adding
      await abortable(adding, signal)
      initializing = undefined
      signal.throwIfAborted()
    } finally {
      sample.close()
    }
  }

  async function encode(output: Output, produce: () => Promise<void>) {
    let started = false
    try {
      signal.throwIfAborted()
      await abortable(output.start(), signal)
      started = true
      signal.throwIfAborted()
      await produce()
      signal.throwIfAborted()
      await abortable(output.finalize(), signal)
    } catch (error) {
      // 首帧 add 可能还在查询设备，过早 cancel 会漏掉迟到的编码器。
      // start 持有内部锁。中断时让这两种挂起操作自行收尾，禁止继续提交帧。
      const cancel = () => output.cancel().catch(reportCleanupError)
      if (initializing && signal.aborted) void initializing.then(cancel, cancel)
      else if (!started && signal.aborted) void cancel()
      else await cancel()
      throw error
    }
  }

  return { source, add, encode }
}
