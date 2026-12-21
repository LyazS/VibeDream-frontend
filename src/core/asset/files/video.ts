import {
  BlobSource,
  canEncodeVideo,
  EncodedPacketSink,
  Input,
  MP4,
  WEBM,
  Mp4OutputFormat,
  WebMOutputFormat,
  StreamTarget,
  Output,
  QUALITY_HIGH,
  VideoSampleSource,
  VideoSample,
} from 'mediabunny'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { AssetFileError, checkBudget } from './errors'
import { pixelCount, rgba, type Pixels } from './pixels'
import type { AssetContentContext } from '../types'

type VideoFormat = 'media.mp4' | 'media.webm'
export interface VideoOptions {
  width: number
  height: number
  fps: 30
}
interface VideoHost<T> extends AssetContentContext {
  memory(): number
  storage(): number
  publish(file: Blob, count: number): Promise<T>
}

export async function supportsVideo(format: VideoFormat, width: number, height: number) {
  if (typeof VideoEncoder === 'undefined') return false
  return canEncodeVideo(format === 'media.mp4' ? 'avc' : 'vp9', {
    width,
    height,
    quality: QUALITY_HIGH,
    latencyMode: 'realtime',
  })
}

async function verify(
  blob: Blob,
  format: VideoFormat,
  options: VideoOptions,
  count: number,
  check: () => void,
) {
  const input = new Input({
    source: new BlobSource(blob),
    formats: [format === 'media.mp4' ? MP4 : WEBM],
  })
  const fail = () => new AssetFileError('invalid_data', '视频封装、尺寸、帧数或时长不符')
  try {
    const track = await input.getPrimaryVideoTrack()
    if (
      !track ||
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

export async function openVideoWriter<T>(
  format: VideoFormat,
  options: VideoOptions,
  host: VideoHost<T>,
) {
  const { width, height, fps } = options
  const size = pixelCount(width, height) * 4
  if (fps !== 30) throw new AssetFileError('input_mismatch', '视频仅支持 30 fps')
  checkBudget(size * 6, host.memory())
  checkBudget(1, host.storage())
  if (!(await supportsVideo(format, width, height)))
    throw new AssetFileError('encoder_unavailable', '目标视频编码器不可用')
  const mp4 = format === 'media.mp4'
  const dir = '.lightcut-staging'
  const path = dir + '/' + crypto.randomUUID() + (mp4 ? '.mp4' : '.webm')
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
  const source = new VideoSampleSource({
    codec: mp4 ? 'avc' : 'vp9',
    quality: QUALITY_HIGH,
    latencyMode: 'realtime',
    keyFrameInterval: 1,
  })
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
          format: mp4 ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(),
        })
        output.addVideoTrack(source, { frameRate: 30 })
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
      const data = rgba(frame, host.memory() - size * 2)
      const sample = new VideoSample(data, {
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
      await verify(file, format, { width, height, fps }, count, check)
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
