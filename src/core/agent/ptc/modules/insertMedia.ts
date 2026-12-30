import { abortable } from '@/core/utils/abortable'
import type {
  AudioMediaConfig,
  ImageMediaConfig,
  UnifiedTimelineItemData,
  VideoMediaConfig,
} from '@/core/timelineitem/model/timelineItem'
import { DEFAULT_BLEND_MODE } from '@/core/timelineitem/model/blendMode'
import type { MediaType, UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { UnifiedTrackType } from '@/core/track/TrackTypes'
import type { useUnifiedStore } from '@/core/unifiedStore'
import { generateTimelineItemId } from '@/core/utils/idGenerator'
import { AddTimelineItemCommand } from '@/core/modules/commands/timelineCommands'

type Store = ReturnType<typeof useUnifiedStore>

export function validateTrackCompatibility(
  trackType: UnifiedTrackType,
  mediaType: MediaType,
): boolean {
  return trackType === (mediaType === 'audio' ? 'audio' : 'video')
}

export async function ensureMediaReadyForInsert(
  store: Store,
  mediaId: string,
  signal?: AbortSignal,
): Promise<UnifiedMediaItemData> {
  signal?.throwIfAborted()
  const mediaItem = store.getMediaItem(mediaId)

  if (!mediaItem) {
    throw new Error(`未找到素材 ${mediaId}`)
  }

  if (mediaItem.mediaStatus === 'ready') {
    return mediaItem
  }

  if (mediaItem.mediaStatus === 'pending') {
    await abortable(store.ensureMediaReady(mediaId), signal)
  }

  if (
    mediaItem.mediaStatus === 'pending' ||
    mediaItem.mediaStatus === 'asyncprocessing' ||
    mediaItem.mediaStatus === 'decoding'
  ) {
    await store.waitForMediaItemReady(mediaId, signal)
  }

  const resolvedMediaItem = store.getMediaItem(mediaId)
  if (resolvedMediaItem !== mediaItem) {
    throw new Error(`素材 ${mediaId} 加载完成后未能重新读取`)
  }

  return resolvedMediaItem
}

export async function addTimelineItem(
  store: Store,
  item: UnifiedTimelineItemData,
  beforeFirstCommit: () => void,
) {
  const command = new AddTimelineItemCommand(
    item,
    {
      addTimelineItem: store.addTimelineItem.bind(store),
      removeTimelineItem: store.removeTimelineItem.bind(store),
      getTimelineItem: (id: string) => store.getTimelineItem(id),
    },
    {
      getMediaItem: (id: string | null) => (id ? store.getMediaItem(id) : undefined),
    },
    store.ensureTimelineItemResolved,
    beforeFirstCommit,
  )
  const batch = store.startBatch(command.historyLabel)
  batch.addCommand(command)
  await store.executeBatchCommand(batch.build())
}

export function buildTimelineItemFromMedia(
  store: Store,
  params: {
    mediaItem: UnifiedMediaItemData
    trackId: string
    timelineStartTime: number
    clipStart: number
    clipEnd: number
  },
) {
  const { mediaItem, trackId, timelineStartTime, clipStart, clipEnd } = params
  if (mediaItem.mediaType === 'unknown') throw new Error('素材类型未确定')
  const duration = clipEnd - clipStart
  const timelineEndTime = timelineStartTime + duration

  let originalResolution: { width: number; height: number } | null = null
  if (mediaItem.mediaType === 'video') {
    originalResolution = store.getVideoOriginalResolution(mediaItem.id) || null
  } else if (mediaItem.mediaType === 'image') {
    originalResolution = store.getImageOriginalResolution(mediaItem.id) || null
  }

  return {
    id: generateTimelineItemId(),
    itemKind: 'media',
    mediaItemId: mediaItem.id,
    trackId,
    mediaType: mediaItem.mediaType,
    timeRange: {
      timelineStartTime,
      timelineEndTime,
      clipStartTime: clipStart,
      clipEndTime: clipEnd,
    },
    baseRenderConfig: createDefaultTimelineItemConfig(mediaItem.mediaType, originalResolution),
    timelineStatus: 'loading' as const,
    runtime: {
      // 插入后立即可编辑，避免异步初始化时将裁切区间重置为整段。
      isInitialized: true,
    },
  } satisfies UnifiedTimelineItemData
}

function createDefaultTimelineItemConfig(
  mediaType: Exclude<MediaType, 'unknown'>,
  originalResolution: { width: number; height: number } | null,
): VideoMediaConfig | ImageMediaConfig | AudioMediaConfig {
  if (mediaType === 'audio') {
    return {
      audio: {
        volume: 1,
        isMuted: false,
      },
    }
  }

  const width = originalResolution?.width || 1920
  const height = originalResolution?.height || 1080

  const visual = {
    x: 0,
    y: 0,
    width,
    height,
    rotation: 0,
    blendIntensity: 1,
    blendMode: DEFAULT_BLEND_MODE,
    proportionalScale: true,
  }

  if (mediaType === 'video') {
    return {
      visual,
      audio: {
        volume: 1,
        isMuted: false,
      },
    }
  }

  return {
    visual,
  }
}
