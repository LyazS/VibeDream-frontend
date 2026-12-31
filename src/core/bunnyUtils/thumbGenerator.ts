import { abortable } from '@/core/utils/abortable'
import type { UnifiedMediaItemData } from '@/core/mediaitem'
import { MediaItemQueries } from '@/core/mediaitem'
import { ThumbnailMode } from '@/constants/ThumbnailConstants'
import {
  calculateThumbnailSize,
  createThumbnailCanvas,
  canvasToBlob,
} from '@/core/bunnyUtils/thumbUtils'
import { BunnyMedia } from '../mediabunny/bunny-media'
import { BunnyClip } from '@/core/mediabunny/bunny-clip'
import { RENDERER_FPS } from '../mediabunny/constant'

/**
 * 使用BunnyClip的getSampleN方法生成视频缩略图
 * @param bunnyMedia 已打开的媒体资源
 * @param timeNPosition 帧位置（bigint），默认为视频中间位置
 * @param containerWidth 容器宽度（默认100px）
 * @param containerHeight 容器高度（默认60px）
 * @param mode 缩略图显示模式，默认为适应模式
 * @returns Promise<HTMLCanvasElement>
 */
export async function generateVideoThumbnail(
  bunnyMedia: BunnyMedia,
  timeNPosition?: bigint,
  containerWidth: number = 100,
  containerHeight: number = 60,
  mode: ThumbnailMode = ThumbnailMode.FIT,
  signal?: AbortSignal,
): Promise<HTMLCanvasElement> {
  signal?.throwIfAborted()
  await abortable(bunnyMedia.ready, signal)
  signal?.throwIfAborted()
  const clip = new BunnyClip(bunnyMedia)
  try {
    const result = await abortable(
      clip.getSampleN(timeNPosition ?? bunnyMedia.durationN / 2n),
      signal,
      (late) => late.video?.close(),
    )
    try {
      signal?.throwIfAborted()
      if (result.state !== 'success' || !result.video) throw new Error('无法获取视频帧')
      const frame = result.video.toVideoFrame()
      try {
        const size = calculateThumbnailSize(
          bunnyMedia.width,
          bunnyMedia.height,
          containerWidth,
          containerHeight,
          mode,
        )
        return createThumbnailCanvas(frame, size, clip.clockwiseRotation)
      } finally {
        frame.close()
      }
    } finally {
      result.video?.close()
    }
  } finally {
    await clip.dispose()
  }
}

/**
 * 使用ImageBitmap生成图片缩略图
 * @param imageBitmap ImageBitmap实例
 * @param containerWidth 容器宽度（默认100px）
 * @param containerHeight 容器高度（默认60px）
 * @param mode 缩略图显示模式，默认为适应模式
 * @returns Promise<HTMLCanvasElement>
 */
export async function generateImageThumbnail(
  imageBitmap: ImageBitmap,
  containerWidth: number = 100,
  containerHeight: number = 60,
  mode: ThumbnailMode = ThumbnailMode.FIT,
): Promise<HTMLCanvasElement> {
  try {
    console.log('🖼️ [ThumbnailGenerator] 开始生成图片缩略图...')
    console.log('✅ [ThumbnailGenerator] ImageBitmap准备完成:', {
      width: imageBitmap.width,
      height: imageBitmap.height,
    })

    // 计算缩略图尺寸
    const sizeInfo = calculateThumbnailSize(
      imageBitmap.width,
      imageBitmap.height,
      containerWidth,
      containerHeight,
      mode,
    )
    console.log('📐 [ThumbnailGenerator] 缩略图尺寸:', {
      original: `${imageBitmap.width}x${imageBitmap.height}`,
      container: `${sizeInfo.containerWidth}x${sizeInfo.containerHeight}`,
      draw: `${sizeInfo.drawWidth}x${sizeInfo.drawHeight}`,
      offset: `${sizeInfo.offsetX},${sizeInfo.offsetY}`,
    })

    // 创建缩略图canvas
    console.log('🎨 [ThumbnailGenerator] 创建缩略图canvas...')
    const canvas = createThumbnailCanvas(imageBitmap, sizeInfo)
    console.log('✅ [ThumbnailGenerator] 缩略图canvas创建完成')

    return canvas
  } catch (error) {
    console.error('❌ [ThumbnailGenerator] 生成图片缩略图失败:', error)
    console.error('❌ [ThumbnailGenerator] 错误堆栈:', (error as Error).stack)
    throw error
  }
}

async function encodeThumbnail(canvas: HTMLCanvasElement, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted()
    return await abortable(canvasToBlob(canvas), signal, (late) => URL.revokeObjectURL(late))
  } finally {
    canvas.width = canvas.height = 0
  }
}

export async function tryGetMediaCover(
  bunnyMedia: BunnyMedia,
  containerWidth: number = 100,
  containerHeight: number = 60,
  mode: ThumbnailMode = ThumbnailMode.FIT,
  signal?: AbortSignal,
): Promise<string | undefined> {
  signal?.throwIfAborted()
  try {
    console.log('🎵 [ThumbnailGenerator] 尝试获取音频封面...')

    // 获取音频文件的元数据标签
    const metadata = await abortable(bunnyMedia.getMetadataTags(), signal)
    signal?.throwIfAborted()

    if (!metadata || !metadata.images || metadata.images.length === 0) {
      console.log('ℹ️ [ThumbnailGenerator] 音频文件没有封面图片')
      return undefined
    }

    console.log(`📸 [ThumbnailGenerator] 找到 ${metadata.images.length} 张图片`)

    // 优先选择前封面，其次是后封面，最后是未知类型
    let selectedImage = metadata.images.find((img) => img.kind === 'coverFront')
    if (!selectedImage) {
      selectedImage = metadata.images.find((img) => img.kind === 'coverBack')
    }
    if (!selectedImage) {
      selectedImage = metadata.images[0] // 如果没有明确的封面类型，使用第一张图片
    }

    console.log('✅ [ThumbnailGenerator] 选择封面:', {
      kind: selectedImage.kind,
      mimeType: selectedImage.mimeType,
      name: selectedImage.name,
      dataSize: selectedImage.data.length,
    })

    // 将Uint8Array转换为Blob（需要创建新的Uint8Array以确保类型兼容）
    const imageData = new Uint8Array(selectedImage.data)
    const blob = new Blob([imageData], { type: selectedImage.mimeType })

    // 创建ImageBitmap
    const imageBitmap = await abortable(createImageBitmap(blob), signal, (late) => late.close())
    let canvas: HTMLCanvasElement
    try {
      signal?.throwIfAborted()
      canvas = await generateImageThumbnail(imageBitmap, containerWidth, containerHeight, mode)
    } finally {
      imageBitmap.close()
    }
    return await encodeThumbnail(canvas, signal)
  } catch (error) {
    signal?.throwIfAborted()
    console.error('❌ [ThumbnailGenerator] 获取音频封面失败:', error)
    return undefined
  }
}

/**
 * 统一的缩略图生成函数 - 根据媒体类型自动选择合适的生成方法
 * @param mediaItem 统一媒体项目
 * @param timePosition 视频时间位置（秒），仅对视频有效
 * @param containerWidth 容器宽度（默认100px）
 * @param containerHeight 容器高度（默认60px）
 * @param mode 缩略图显示模式，默认为适应模式
 * @returns Promise<string | undefined> 缩略图URL
 */
export async function generateThumbnailForUnifiedMediaItemBunny(
  mediaItem: UnifiedMediaItemData,
  timePosition?: number,
  containerWidth: number = 100,
  containerHeight: number = 60,
  mode: ThumbnailMode = ThumbnailMode.FIT,
  signal?: AbortSignal,
): Promise<string | undefined> {
  signal?.throwIfAborted()
  try {
    let canvas: HTMLCanvasElement

    if (MediaItemQueries.isVideo(mediaItem) && mediaItem.runtime.bunny?.bunnyMedia) {
      console.log('🎬 生成视频缩略图...')
      const cover = await tryGetMediaCover(
        mediaItem.runtime.bunny.bunnyMedia,
        containerWidth,
        containerHeight,
        mode,
        signal,
      )
      if (cover) return cover
      signal?.throwIfAborted()

      // 将秒转换为帧位置，并确保不超过视频总时长
      let timeNPosition: bigint | undefined
      if (timePosition !== undefined) {
        // 获取视频总时长（秒）
        const videoDuration = mediaItem.runtime.bunny.bunnyMedia.duration
        // 限制 timePosition 不超过视频时长
        const clampedTimePosition = Math.min(timePosition, videoDuration)
        // 转换为帧位置
        timeNPosition = BigInt(Math.floor(clampedTimePosition * RENDERER_FPS))
        console.log(
          `⏰ [ThumbnailGenerator] 请求时间: ${timePosition}s, 视频时长: ${videoDuration}s, 实际使用: ${clampedTimePosition}s`,
        )
      }
      canvas = await generateVideoThumbnail(
        mediaItem.runtime.bunny.bunnyMedia,
        timeNPosition,
        containerWidth,
        containerHeight,
        mode,
        signal,
      )
      console.log('✅ 视频缩略图生成成功')
    } else if (MediaItemQueries.isImage(mediaItem) && mediaItem.runtime.bunny?.imageClip) {
      console.log('🖼️ 生成图片缩略图...')
      canvas = await generateImageThumbnail(
        mediaItem.runtime.bunny.imageClip,
        containerWidth,
        containerHeight,
        mode,
      )
      console.log('✅ 图片缩略图生成成功')
    } else if (MediaItemQueries.isAudio(mediaItem) && mediaItem.runtime.bunny?.bunnyMedia) {
      // 如果是音频，可以尝试获取封面图
      return await tryGetMediaCover(
        mediaItem.runtime.bunny.bunnyMedia,
        containerWidth,
        containerHeight,
        mode,
        signal,
      )
    } else {
      console.error('❌ 不支持的媒体类型或缺少clip对象')
      return undefined
    }

    // 转换为Blob URL
    return await encodeThumbnail(canvas, signal)
  } catch (error) {
    signal?.throwIfAborted()
    console.error('❌ 缩略图生成失败:', error)
    return undefined
  }
}
