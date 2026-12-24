import { buildCanonicalDirectoryPath } from '@/core/directory/directoryPath'
import { MODULE_NAMES, type ModuleMap, type ModuleRegistry } from '@/core/modules/ModuleRegistry'
import { calculateVisibleFrameRange } from '@/core/utils/timelineScaleUtils'
import { MessagePartType, type BackgroundContextPart } from '../types'
import { pathText, playheadLine, selectedClipLine, timelineRangeLine } from './contextMarkdown'

/** 发送或入队时固定 Markdown，工具续轮和历史回放都复用这份快照。 */
export function captureBackgroundContext(registry: ModuleRegistry): BackgroundContextPart {
  const selection = registry.get<ModuleMap['selection']>(MODULE_NAMES.SELECTION)
  const directory = registry.get<ModuleMap['directory']>(MODULE_NAMES.DIRECTORY)
  const assets = registry.get<ModuleMap['asset']>(MODULE_NAMES.ASSET)
  const playback = registry.get<ModuleMap['playback']>(MODULE_NAMES.PLAYBACK)
  const viewport = registry.get<ModuleMap['viewport']>(MODULE_NAMES.VIEWPORT)
  const frame = playback.currentFrame.value
  const { startFrames, endFrames } = calculateVisibleFrameRange(
    viewport.TimelineContentWidth.value,
    viewport.totalDurationFrames.value,
    viewport.zoomLevel.value,
    viewport.scrollOffset.value,
    viewport.maxVisibleDurationFrames.value,
  )
  const path = (id: string) => buildCanonicalDirectoryPath(id, directory.directories.value)
  const current = directory.currentDir.value
  const lines = [
    '# 工程上下文',
    '',
    '以下是用户发送消息时的编辑器状态。',
    '',
    playheadLine(frame),
    timelineRangeLine(startFrames, endFrames),
    `- 资产库目录：${pathText(current ? path(current.id) : null)}`,
  ]

  const clipIds = selection.selectedClipTimelineItemIds.value
  const libraryIds = selection.selectedLibraryAssetIds.value
  if (clipIds.length) {
    const timeline = registry.get<ModuleMap['timeline']>(MODULE_NAMES.TIMELINE)
    lines.push('- 选中片段：')
    for (const id of clipIds) {
      const clip = timeline.getTimelineItem(id)
      const effect = clip ? undefined : timeline.getCustomEffectItem(id)
      const name = clip
        ? assets.getAsset(clip.mediaItemId)?.name
        : effect && directory.getDirectory(effect.effectDirectoryId)?.name
      lines.push(selectedClipLine(id, name))
    }
  } else if (libraryIds.size) {
    lines.push('- 选中资产：')
    for (const id of libraryIds) {
      const folder = directory.getDirectory(id)
      const asset = folder ? undefined : assets.getAsset(id)
      const parent = asset && path(asset.parentDirectoryId)
      const fullPath = folder ? path(id) : asset && parent ? parent + asset.name : null
      lines.push(`  - ${pathText(fullPath)}`)
    }
  } else {
    lines.push('- 当前选中：无')
  }

  return { type: MessagePartType.BACKGROUND_CONTEXT, text: lines.join('\n') }
}
