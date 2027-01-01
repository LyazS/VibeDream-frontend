import { ref, computed, shallowRef, type Ref, type Component } from 'vue'
import { cloneCustomEffectTimelineItem } from '@/core/custom-effects/timelineItem'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import { useUnifiedStore } from '@/core/unifiedStore'
import { useAppI18n } from '@/core/composables/useI18n'
import {
  IconComponents,
  getTrackTypeIcon,
  getVisibilityIcon,
  getMuteIcon,
} from '@/constants/iconComponents'
import type { UnifiedTrackType, UnifiedTrackData } from '@/core/track/TrackTypes'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { canRevealTimelineSource } from '@/core/timelineitem/TimelineSourceReveal'

/**
 * 菜单项类型定义
 */
type MenuItem =
  | {
      label: string
      icon: Component
      onClick: () => void
    }
  | {
      label: string
      icon: Component
      children: MenuItem[]
    }
  | {
      type: 'separator'
    }

function appendMenuSeparator(menuItems: MenuItem[]): void {
  const previousItem = menuItems[menuItems.length - 1]
  if (!previousItem || ('type' in previousItem && previousItem.type === 'separator')) {
    return
  }

  menuItems.push({ type: 'separator' })
}

/**
 * 时间轴右键菜单模块
 * 提供时间轴右键菜单相关的功能，包括菜单项生成和菜单操作
 */
export function useTimelineContextMenu(
  addNewTrack: (type: UnifiedTrackType, afterTrackId?: string) => Promise<void>,
  toggleVisibility: (trackId: string) => Promise<void>,
  toggleMute: (trackId: string) => Promise<void>,
  autoArrangeTrack: (trackId: string) => Promise<void>,
  startRename: (track: { id: string; name: string }) => Promise<void>,
  removeTrack: (trackId: string) => Promise<void>,
  handleTimelineItemRemove: (timelineItemId: string) => Promise<void>,
  tracks: Ref<UnifiedTrackData[]>,
  getClipsForTrack: (trackId: string) => UnifiedTimelineItemData[],
) {
  const unifiedStore = useUnifiedStore()
  const { t } = useAppI18n()

  // 仅在当前工程的时间轴内复用快照，不影响素材库剪贴板。
  const copiedEffect = shallowRef<{ projectId: string; item: CustomEffectTimelineItemData }>()

  // 右键菜单相关
  const showContextMenu = ref(false)
  const contextMenuType = ref<'clip' | 'track' | 'empty'>('empty')
  const contextMenuTarget = ref<{
    clipId?: string
    trackId?: string
    element?: HTMLElement
  }>({})

  const contextMenuOptions = ref({
    x: 0,
    y: 0,
    theme: 'mac dark',
    zIndex: 1000,
  })

  // 计算当前菜单项
  const currentMenuItems = computed(() => {
    switch (contextMenuType.value) {
      case 'clip':
        return getClipMenuItems()
      case 'track':
        return getTrackMenuItems()
      case 'empty':
      default:
        return getEmptyMenuItems()
    }
  })

  /**
   * 获取空白区域菜单项
   */
  function getEmptyMenuItems(): MenuItem[] {
    return [
      {
        label: t('timeline.contextMenu.emptyArea.addVideoTrack'),
        icon: getTrackTypeIcon('video'),
        onClick: () => addNewTrack('video'),
      },
      {
        label: t('timeline.contextMenu.emptyArea.addAudioTrack'),
        icon: getTrackTypeIcon('audio'),
        onClick: () => addNewTrack('audio'),
      },
      {
        label: t('timeline.contextMenu.emptyArea.addEffectTrack'),
        icon: getTrackTypeIcon('effect'),
        onClick: () => addNewTrack('effect'),
      },
    ]
  }

  /**
   * 获取片段菜单项
   */
  function getClipMenuItems(): MenuItem[] {
    const clipId = contextMenuTarget.value.clipId
    if (!clipId) return []

    const timelineItem = unifiedStore.getTimelineItem(clipId)
    const customEffectItem = unifiedStore.getCustomEffectItem(clipId)
    if (!timelineItem && !customEffectItem) return []

    if (customEffectItem) {
      return [
        {
          label: t('timeline.contextMenu.clip.copyEffect'),
          icon: IconComponents.CLIPBOARD,
          onClick: () => {
            copiedEffect.value = {
              projectId: unifiedStore.projectId,
              item: cloneCustomEffectTimelineItem(customEffectItem),
            }
            showContextMenu.value = false
          },
        },
        {
          label: t('timeline.contextMenu.clip.duplicateClip'),
          icon: IconComponents.COPY,
          onClick: () => duplicateClip(),
        },
        {
          label: t('timeline.contextMenu.clip.deleteClip'),
          icon: IconComponents.DELETE,
          onClick: () => removeClip(),
        },
      ]
    }

    const menuItems: MenuItem[] = []

    // 定位不依赖片段是否就绪；只要它有真实源媒体即可反查所属文件夹。
    if (timelineItem && canRevealTimelineSource(timelineItem)) {
      menuItems.push({
        label: t('timeline.contextMenu.clip.revealInLibrary'),
        icon: IconComponents.FOLDER_OPEN,
        onClick: () => revealClipInLibrary(),
      })
      appendMenuSeparator(menuItems)
    }

    // 只有 ready 状态的 timelineItem 才有各种右键选项
    // 非 ready 状态（loading 或 error）只有删除选项
    if (timelineItem && timelineItem.timelineStatus === 'ready') {
      // 复制片段 - 所有类型都支持
      menuItems.push({
        label: t('timeline.contextMenu.clip.duplicateClip'),
        icon: IconComponents.COPY,
        onClick: () => duplicateClip(),
      })

      if (timelineItem.markers?.length) {
        menuItems.push({
          label: t('timeline.contextMenu.clip.clearManualMarkers'),
          icon: IconComponents.MARKER_OFF,
          onClick: () => clearClipMarkers(),
        })
      }

      appendMenuSeparator(menuItems)
    }

    // 删除片段 - 所有状态都支持
    menuItems.push({
      label: t('timeline.contextMenu.clip.deleteClip'),
      icon: IconComponents.DELETE,
      onClick: () => removeClip(),
    })

    return menuItems
  }

  function revealClipInLibrary(): void {
    const clipId = contextMenuTarget.value.clipId
    const timelineItem = clipId ? unifiedStore.getTimelineItem(clipId) : undefined
    if (!timelineItem?.mediaItemId) {
      unifiedStore.messageWarning(t('timeline.contextMenu.clip.revealInLibraryFailed'))
      showContextMenu.value = false
      return
    }

    const result = unifiedStore.revealMediaInLibrary(timelineItem.mediaItemId)
    if (!result.success) {
      unifiedStore.messageWarning(t('timeline.contextMenu.clip.revealInLibraryFailed'))
    }
    showContextMenu.value = false
  }

  /**
   * 获取轨道菜单项
   */
  function getTrackMenuItems(): MenuItem[] {
    const trackId = contextMenuTarget.value.trackId
    if (!trackId) return []

    const track = tracks.value.find((t) => t.id === trackId)
    if (!track) return []

    const hasClips =
      getClipsForTrack(trackId).length > 0 ||
      unifiedStore.getCustomEffectItemsByTrack(trackId).length > 0
    const canDelete = tracks.value.length > 1

    const menuItems: MenuItem[] = []

    const snapshot = copiedEffect.value
    if (
      track.type === 'effect' &&
      snapshot &&
      snapshot.projectId === unifiedStore.projectId &&
      unifiedStore.getDirectory(snapshot.item.effectDirectoryId)
    ) {
      menuItems.push({
        label: t('timeline.contextMenu.track.pasteEffect'),
        icon: IconComponents.CLIPBOARD,
        onClick: async () => {
          showContextMenu.value = false
          try {
            await unifiedStore.pasteCustomEffectItem(
              snapshot.item,
              trackId,
              unifiedStore.currentFrame,
            )
          } catch (error) {
            unifiedStore.messageError(
              t('timeline.contextMenu.clip.duplicateClipFailed', {
                error: error instanceof Error ? error.message : String(error),
              }),
            )
          }
        },
      })
    }

    menuItems.push({
      label: hasClips
        ? t('timeline.contextMenu.track.autoArrangeClips')
        : t('timeline.contextMenu.track.autoArrangeClipsEmpty'),
      icon: IconComponents.LAYOUT,
      onClick: hasClips ? () => autoArrangeTrack(trackId) : () => {},
    })
    menuItems.push({
      label: t('timeline.contextMenu.track.renameTrack'),
      icon: IconComponents.EDIT,
      onClick: () => renameTrack(),
    })

    // 可见性控制 - 音频轨道不显示
    if (track.type !== 'audio') {
      menuItems.push({
        label: track.isVisible
          ? t('timeline.contextMenu.track.hideTrack')
          : t('timeline.contextMenu.track.showTrack'),
        icon: getVisibilityIcon(track.isVisible),
        onClick: () => toggleVisibility(trackId),
      })
    }

    // 静音控制 - 效果轨道没有音频
    if (track.type !== 'effect') {
      menuItems.push({
        label: track.isMuted
          ? t('timeline.contextMenu.track.unmuteTrack')
          : t('timeline.contextMenu.track.muteTrack'),
        icon: getMuteIcon(track.isMuted),
        onClick: () => toggleMute(trackId),
      })
    }

    // 添加新轨道子菜单
    menuItems.push({ type: 'separator' } as MenuItem, {
      label: t('timeline.contextMenu.track.addNewTrack'),
      icon: IconComponents.ADD,
      children: [
        {
          label: t('timeline.contextMenu.track.addVideoTrack'),
          icon: getTrackTypeIcon('video'),
          onClick: () => addNewTrack('video', trackId),
        },
        {
          label: t('timeline.contextMenu.track.addAudioTrack'),
          icon: getTrackTypeIcon('audio'),
          onClick: () => addNewTrack('audio', trackId),
        },
        {
          label: t('timeline.contextMenu.track.addEffectTrack'),
          icon: getTrackTypeIcon('effect'),
          onClick: () => addNewTrack('effect', trackId),
        },
      ],
    })

    // 删除轨道选项
    if (canDelete) {
      menuItems.push({
        label: t('timeline.contextMenu.track.deleteTrack'),
        icon: IconComponents.DELETE,
        onClick: () => removeTrack(trackId),
      })
    }

    return menuItems
  }

  /**
   * 处理右键菜单
   * @param event 鼠标事件
   */
  function handleContextMenu(event: MouseEvent) {
    event.preventDefault()

    // 更新菜单位置
    contextMenuOptions.value.x = event.clientX
    contextMenuOptions.value.y = event.clientY

    // 判断右键点击的目标类型
    const target = event.target as HTMLElement

    // 查找最近的片段元素
    const clipElement = target.closest('[data-timeline-item-id]') as HTMLElement
    if (clipElement) {
      // 点击在片段上
      const clipId = clipElement.getAttribute('data-timeline-item-id')
      if (clipId) {
        contextMenuType.value = 'clip'
        contextMenuTarget.value = { clipId, element: clipElement }
        showContextMenu.value = true
        return
      }
    }

    // 查找最近的轨道控制元素
    const trackControlElement = target.closest('.track-controls') as HTMLElement
    if (trackControlElement) {
      // 点击在轨道控制区域
      const trackId = trackControlElement.dataset.trackId
      const track = trackId ? tracks.value.find((item) => item.id === trackId) : undefined
      if (track) {
        contextMenuType.value = 'track'
        contextMenuTarget.value = { trackId: track.id, element: trackControlElement }
        showContextMenu.value = true
        return
      }
    }

    // 查找轨道内容区域
    const trackContentElement = target.closest('.track-content') as HTMLElement
    if (trackContentElement) {
      // 点击在轨道内容区域（空白处）
      const trackId = trackContentElement.dataset.trackId
      const track = trackId ? tracks.value.find((item) => item.id === trackId) : undefined
      if (track) {
        contextMenuType.value = 'track'
        contextMenuTarget.value = { trackId: track.id, element: trackContentElement }
        showContextMenu.value = true
        return
      }
    }

    // 默认情况：点击在空白区域
    contextMenuType.value = 'empty'
    contextMenuTarget.value = { element: target }
    showContextMenu.value = true
  }

  /**
   * 处理时间轴项目右键菜单
   * @param event 鼠标事件
   * @param id 时间轴项目ID
   */
  function handleTimelineItemContextMenu(event: MouseEvent, id: string) {
    // 处理时间轴项目右键菜单
    event.preventDefault()
    contextMenuOptions.value.x = event.clientX
    contextMenuOptions.value.y = event.clientY
    contextMenuType.value = 'clip'
    contextMenuTarget.value = { clipId: id }
    showContextMenu.value = true
  }

  /**
   * 删除片段
   */
  async function removeClip() {
    if (contextMenuTarget.value.clipId) {
      await handleTimelineItemRemove(contextMenuTarget.value.clipId)
      showContextMenu.value = false
    }
  }

  /**
   * 复制片段
   */
  async function duplicateClip() {
    const clipId = contextMenuTarget.value.clipId
    if (!clipId) return

    try {
      if (unifiedStore.getCustomEffectItem(clipId)) {
        await unifiedStore.duplicateCustomEffectItem(clipId)
      } else {
        await unifiedStore.duplicateTimelineItemWithHistory(clipId)
      }
      console.log('✅ 时间轴项目复制成功')
    } catch (error) {
      console.error('❌ 复制时间轴项目时出错:', error)
      const message = error instanceof Error ? error.message : String(error)
      unifiedStore.messageError(
        t('timeline.contextMenu.clip.duplicateClipFailed', { error: message }),
      )
    }
    showContextMenu.value = false
  }

  async function clearClipMarkers() {
    const clipId = contextMenuTarget.value.clipId
    if (!clipId) return

    try {
      await unifiedStore.clearTimelineItemMarkersWithHistory(clipId)
    } finally {
      showContextMenu.value = false
    }
  }

  /**
   * 重命名轨道
   */
  function renameTrack() {
    if (contextMenuTarget.value.trackId) {
      const track = tracks.value.find((t) => t.id === contextMenuTarget.value.trackId)
      if (track) {
        startRename(track)
      }
      showContextMenu.value = false
    }
  }

  /**
   * 显示添加轨道菜单
   * @param event 鼠标事件（可选）
   */
  function showAddTrackMenu(event?: MouseEvent) {
    // 如果是点击按钮触发，获取按钮位置
    if (event) {
      const button = event.currentTarget as HTMLElement
      const rect = button.getBoundingClientRect()
      contextMenuOptions.value.x = rect.left
      contextMenuOptions.value.y = rect.bottom + 5
    } else {
      // 默认位置
      contextMenuOptions.value.x = 100
      contextMenuOptions.value.y = 100
    }

    contextMenuType.value = 'empty'
    contextMenuTarget.value = {}
    showContextMenu.value = true
  }

  return {
    // 状态
    showContextMenu,
    contextMenuType,
    contextMenuTarget,
    contextMenuOptions,
    currentMenuItems,

    // 方法
    handleContextMenu,
    handleTimelineItemContextMenu,
    removeClip,
    duplicateClip,
    renameTrack,
    showAddTrackMenu,
  }
}
