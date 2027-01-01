import type { AudioSample } from 'mediabunny'
import { alignedSamples, readStereo, StreamingLinearResampler } from '../audioSamples'
import { MUSIC_ANALYSIS_SAMPLE_RATE, supportsMusicDuration } from './types'

export async function decodeStereo(
  samples: AsyncIterable<AudioSample>,
  sampleRate: number,
  duration: number,
  channels: Float32Array,
  onProgress: (progress: number) => void,
) {
  if (!supportsMusicDuration(duration)) throw new Error('音乐分析时长超出范围')
  // engine_init 已为两声道分配全零的 Wasm 视图，直接按目标位置写入。
  const length = Math.round(duration * MUSIC_ANALYSIS_SAMPLE_RATE)
  if (channels.length !== length * 2) throw new Error('音乐分析 PCM 工作区长度不匹配')
  const makeChannel = (offset: number) => {
    const resampler = new StreamingLinearResampler(sampleRate, MUSIC_ANALYSIS_SAMPLE_RATE)
    let position = 0
    const append = (data: Float32Array) => {
      const count = Math.min(length - position, data.length)
      channels.set(data.subarray(0, count), offset + position)
      position += count
    }
    return {
      push(data: Float32Array) {
        resampler.push(data, append)
      },
      finish() {
        resampler.finish(append)
        if (!position) throw new Error('未能解码出音频 PCM')
      },
    }
  }
  const left = makeChannel(0)
  const right = makeChannel(length)

  for await (const block of alignedSamples(samples, sampleRate, 0, duration)) {
    const stereo = readStereo(block)
    left.push(stereo.left)
    right.push(stereo.right)

    onProgress(Math.min(1, block.elapsed / duration))
  }
  left.finish()
  right.finish()
}
