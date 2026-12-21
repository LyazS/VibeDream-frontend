import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { expect, type TestInfo } from '@playwright/test'

/** 只在显式启用的互操作测试中调用本机 ffprobe 和 ffmpeg。输入是工程重开后读到的原始文件。 */
export function verifyAssetMovie(
  info: TestInfo,
  ext: 'mp4' | 'webm',
  bytes: number[],
  numbered = false,
) {
  const file = info.outputPath('clip.' + ext)
  writeFileSync(file, Buffer.from(bytes))
  const probe = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-count_frames',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames:format=duration:frame=best_effort_timestamp_time',
        '-of',
        'json',
        file,
      ],
      { encoding: 'utf8' },
    ),
  )
  expect(probe.streams).toHaveLength(1)
  const [stream] = probe.streams
  expect(stream).toMatchObject({
    codec_type: 'video',
    codec_name: ext === 'mp4' ? 'h264' : 'vp9',
    width: numbered ? 1280 : 64,
    height: numbered ? 720 : 48,
    nb_read_frames: '90',
  })
  const [num, den] = stream.avg_frame_rate.split('/').map(Number)
  expect(num / den).toBeCloseTo(30, 2)
  expect(Number(probe.format.duration)).toBeCloseTo(3, 2)
  expect(probe.frames).toHaveLength(90)

  // 保留原时间戳，禁用自动补帧或丢帧，逐帧核对中心颜色和角标朝向。
  const rgb = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-xerror',
    '-err_detect',
    'explode',
    '-i',
    file,
    '-map',
    '0:v:0',
    '-fps_mode',
    'passthrough',
    // 完整解码后按最近邻缩小采样，避免在测试进程里缓存整段 720p RGB 数据。
    '-vf',
    'scale=64:48:flags=neighbor',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    'pipe:1',
  ])
  const stride = 64 * 48 * 3
  expect(rgb.length).toBe(stride * 90)
  const reds = []
  let maxTimingError = 0
  for (let i = 0; i < 90; i++) {
    const time = Number(probe.frames[i].best_effort_timestamp_time)
    maxTimingError = Math.max(maxTimingError, Math.abs(time - i / 30))
    const offset = i * stride
    const red = rgb[offset + 3 * (24 * 64 + 32)]!
    reds.push(red)
    if (numbered) {
      let decoded = 0
      for (let bit = 0; bit < 7; bit++) {
        const value = rgb[offset + 3 * (36 * 64 + 7 + bit * 8)]!
        if (value > 128) decoded |= 1 << bit
      }
      expect(decoded, 'Decoded marker at frame ' + i).toBe(i)
    }
    expect(Math.abs(red - (i < 30 ? 40 : i < 60 ? 120 : 210))).toBeLessThan(12)
    expect(rgb[offset + 3 * (6 * 64 + 6) + 1]).toBeGreaterThan(200)
    expect(rgb[offset + 3 * (42 * 64 + 6) + 1]).toBeLessThan(60)
  }
  expect(maxTimingError).toBeLessThan(0.002)
  console.log('FFmpeg', ext, {
    ...stream,
    numbered,
    bytes: bytes.length,
    duration: probe.format.duration,
    decoded: rgb.length / stride,
    maxTimingError,
    reds: [reds[0], reds[45], reds[89]],
  })
}
