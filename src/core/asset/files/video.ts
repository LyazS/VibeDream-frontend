import {
  BlobSource,
  canEncodeVideo,
  EncodedPacketSink,
  Input,
  WEBM,
  WebMOutputFormat,
  StreamTarget,
  Output,
  QUALITY_HIGH,
  VideoSampleSource,
  VideoSample,
} from 'mediabunny'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { GRAY_TRACK_30, VIDEO_TRACK_30 } from '@/core/mediabunny/constant'
import { createMaskSampler, maskEncoding, probeMaskCodec } from '@/core/segmentation/codec'
import { AssetFileError, checkBudget } from './errors'
import { pixelCount, rgba, type Pixels } from './pixels'
import type { AssetContentContext } from '../types'

export interface VideoOptions {
  width: number
  height: number
  fps: 30
  pixelFormat?: 'rgba' | 'gray8'
}
interface VideoHost<T> extends AssetContentContext {
  memory(): number
  storage(): number
  publish(file: Blob, count: number): Promise<T>
}

const standardEncoding = {
  codec: 'vp9',
  quality: QUALITY_HIGH,
  latencyMode: 'realtime',
  keyFrameInterval: 1,
  hardwareAcceleration: 'no-preference',
} as const

export async function supportsVideo(
  width: number,
  height: number,
  config: typeof standardEncoding | ReturnType<typeof maskEncoding> = standardEncoding,
) {
  if (typeof VideoEncoder === 'undefined') return false
  return canEncodeVideo('vp9', {
    width,
    height,
    quality: config.quality,
    latencyMode: config.latencyMode,
    hardwareAcceleration: config.hardwareAcceleration,
  })
}

async function verify(
  blob: Blob,
  trackName: string,
  options: VideoOptions,
  count: number,
  check: () => void,
) {
  const input = new Input({
    source: new BlobSource(blob),
    formats: [WEBM],
  })
  const fail = () => new AssetFileError('invalid_data', '视频封装、尺寸、帧数或时长不符')
  try {
    const track = await input.getPrimaryVideoTrack()
    if (
      !track ||
      (await track.getCodec()) !== 'vp9' ||
      (await track.getName()) !== trackName ||
      (await input.getTracks()).length !== 1 ||
      (await track.getDisplayWidth()) !== options.width ||
      (await track.getDisplayHeight()) !== options.height ||
      Math.abs((await track.computeDuration()) - count / 30) > 0.002
    )
      throw fail()
    let index = 0
    for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, {
      metadataOnly: true,
    })) {
      check()
      if (!packet.byteLength || Math.abs(packet.timestamp - index++ / 30) > 0.002) throw fail()
    }
    if (index !== count) throw fail()
  } finally {
    input.dispose()
  }
}

function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

export async function openVideoWriter<T>(options: VideoOptions, host: VideoHost<T>) {
  const { width, height, fps, pixelFormat = 'rgba' } = options
  if (pixelFormat !== 'rgba' && pixelFormat !== 'gray8')
    throw new AssetFileError('input_mismatch', 'pixelFormat 仅支持 rgba 或 gray8')
  const gray = pixelFormat === 'gray8'
  const size = pixelCount(width, height) * 4
  if (fps !== 30) throw new AssetFileError('input_mismatch', '视频仅支持 30 fps')
  checkBudget(size * 6, host.memory())
  checkBudget(1, host.storage())
  const trackName = gray ? GRAY_TRACK_30 : VIDEO_TRACK_30
  const config = gray ? await probeMaskCodec().then(maskEncoding, () => null) : standardEncoding
  if (!config || !(await supportsVideo(width, height, config)))
    throw new AssetFileError('encoder_unavailable', gray ? '无损 VP9 编码不可用' : 'VP9 编码不可用')
  const source = new VideoSampleSource(config)
  let sampleAt: ReturnType<typeof createMaskSampler> | undefined
  const dir = '.lightcut-staging'
  const path = dir + '/' + crypto.randomUUID() + '.webm'
  let state: 'open' | 'finishing' | 'aborted' | 'closed' = 'open'
  let count = 0,
    bytes = 0,
    queuedBytes = 0
  const ready = gate(),
    stop = gate()
  const check = () => {
    host.assertActive()
    host.signal?.throwIfAborted()
    if (state === 'aborted') throw new AssetFileError('cancelled', '视频编码已中止')
  }
  check()
  await fileSystemService.createDirectory(dir, host)
  check()
  let failure: unknown
  // 暂存流保持打开，编码器逐块定位写，直到 finish 或 abort。每次只编码一帧。
  const stream = fileSystemService
    .writeStream(
      path,
      async (write) => {
        const target = new StreamTarget(
          new WritableStream({
            async write(chunk) {
              check()
              bytes = Math.max(bytes, chunk.position + chunk.data.byteLength)
              checkBudget(bytes, 1024 ** 3)
              checkBudget(bytes * 2, host.storage())
              await write(chunk.position, chunk.data)
            },
          }),
        )
        const output = new Output({
          target,
          format: new WebMOutputFormat(),
        })
        output.addVideoTrack(source, { frameRate: 30, name: trackName })
        try {
          await output.start()
          ready.release()
          await stop.promise
          check()
          if (!count) throw new AssetFileError('invalid_data', '不能保存空视频')
          await output.finalize()
        } catch (error) {
          failure = error
          await output.cancel().catch(() => {})
          throw error
        }
      },
      host,
    )
    .catch((error) => {
      failure ??= error
      ready.release()
    })

  let pending = Promise.resolve()
  let cleanup: Promise<void> | undefined
  function remove() {
    sampleAt = undefined
    host.signal?.removeEventListener('abort', cancel)
    return (cleanup ??= stream.then(async () => {
      if (fileSystemService.workspaceKey === host.workspaceKey)
        await fileSystemService.deleteFile(path).catch(() => {})
    }))
  }
  async function abort() {
    if (state === 'closed') return
    state = 'aborted'
    stop.release()
    await remove()
  }
  function cancel() {
    void abort()
  }
  host.signal?.addEventListener('abort', cancel, { once: true })
  await ready.promise
  try {
    if (failure) throw failure
    check()
  } catch (error) {
    await abort()
    throw error
  }
  function assertOpen() {
    if (state !== 'open') throw new AssetFileError('writer_closed', '视频写入器已结束')
  }
  async function write(frame: Pixels) {
    assertOpen()
    const frameBytes = frame.data?.byteLength ?? 0
    try {
      checkBudget(queuedBytes + frameBytes + size * 5, host.memory())
    } catch (error) {
      await abort()
      throw error
    }
    queuedBytes += frameBytes
    const task = pending.then(async () => {
      check()
      if (frame.width !== width || frame.height !== height)
        throw new AssetFileError('input_mismatch', '帧尺寸与视频不符')
      if (
        gray &&
        (frame.layout !== 'gray8' ||
          !(frame.data instanceof Uint8Array || frame.data instanceof Uint8ClampedArray) ||
          frameBytes !== width * height)
      )
        throw new AssetFileError('input_mismatch', '无损视频只接受完整的单通道 Gray8 画面')
      const sample = gray
        ? (sampleAt ??= createMaskSampler(width, height))(frame.data, count)
        : new VideoSample(rgba(frame, host.memory() - size * 2), {
            format: 'RGBA',
            codedWidth: width,
            codedHeight: height,
            timestamp: count / 30,
            duration: 1 / 30,
          })
      try {
        await source.add(sample)
        check()
        count++
      } finally {
        sample.close()
      }
    })
    pending = task
    try {
      await task
    } catch (error) {
      await abort()
      throw error
    } finally {
      queuedBytes -= frameBytes
    }
  }
  async function finish() {
    assertOpen()
    state = 'finishing'
    try {
      await pending
      stop.release()
      await stream
      if (failure) throw failure
      check()
      const file = await fileSystemService.readFileAsBlob(path)
      if (file.size !== bytes) throw new AssetFileError('invalid_data', '暂存视频长度不符')
      await verify(file, trackName, { width, height, fps }, count, check)
      check()
      return await host.publish(file, count)
    } finally {
      stop.release()
      state = 'closed'
      await remove()
    }
  }
  return { write, finish, abort }
}
