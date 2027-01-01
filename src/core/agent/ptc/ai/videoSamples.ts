import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { abortable } from '@/core/utils/abortable'

export const sampleBatchSize = 240

/** 只借出当前样本。缺帧以 null 交给各算法处理，不能静默错位或截断。 */
export async function* decodeBatch(
  decode: NonNullable<ReturnType<BunnyMedia['videoSamplesAtTimestamps']>>,
  timestamps: number[],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const iterator = decode(timestamps)
  let offset = 0
  try {
    while (true) {
      signal?.throwIfAborted()
      const result = await abortable(iterator.next(), signal, (late) => {
        if (!late.done) late.value?.close()
      })
      if (result.done) break
      const sample = result.value
      try {
        signal?.throwIfAborted()
        if (offset >= timestamps.length) throw Error('视频采样帧数过多')
        yield { offset: offset++, sample }
      } finally {
        sample?.close()
      }
    }
    if (offset !== timestamps.length) throw Error('Incomplete video samples')
  } finally {
    // 取消时不等不可打断的 next 返回，迟到的样本由 abortable 关闭。
    const closing = iterator.return()
    if (signal?.aborted) void closing.catch((error) => console.warn('关闭帧源失败', error))
    else await abortable(closing, signal)
  }
}
