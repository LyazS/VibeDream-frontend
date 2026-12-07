<template>
  <div class="media-grid" :class="{ 'drag-over': isDragOver }">
    <LibraryBreadcrumb />
    <div ref="mediaGridScrollViewport" class="media-grid__scroll-viewport">
      <n-scrollbar
        ref="libraryScrollbar"
        class="media-grid__scrollbar"
        @dragover="handleDragOver"
        @dragleave="handleDragLeave"
        @drop="handleDrop"
        @contextmenu="handleContextMenu"
        @click="handleContainerClick"
      >
        <div
          ref="librarySelectionSurface"
          class="media-grid__selection-surface"
          :class="{ 'is-marquee-pointer-active': isLibraryMarqueePointerActive }"
          :style="{ minHeight: `${librarySelectionSurfaceMinHeight}px` }"
          @pointerdown="handleLibraryMarqueePointerDown"
          @pointermove="handleLibraryMarqueePointerMove"
          @pointerup="handleLibraryMarqueePointerUp"
          @pointercancel="handleLibraryMarqueePointerCancel"
          @lostpointercapture="handleLibraryMarqueeLostPointerCapture"
        >
          <!-- 空状态 -->
          <div v-if="displayItems.length === 0" class="empty-state">
            <component :is="IconComponents.FOLDER_OPEN" size="32px" />
            <p>{{ currentDir ? t('media.folderEmpty') : t('media.selectFolder') }}</p>
            <p class="hint">{{ t('media.dragOrImportHint') }}</p>
          </div>

          <!-- 内容项列表 - 图标视图 -->
          <div
            v-else-if="unifiedStore.viewMode !== 'list'"
            class="content-list"
            :class="`view-${unifiedStore.viewMode}`"
          >
            <div
              v-for="item in displayItems"
              :key="item.id"
              class="content-item"
              :class="{
                'directory-item': item.type === 'directory',
                'media-item': item.type === 'asset',
                'is-revealed': item.type === 'asset' && revealedAssetId === item.id,
                selected: isItemSelected(item),
                'is-cut': isItemCut(item),
                'drag-over-folder':
                  item.type === 'directory' && folderDragState[item.id]?.isDragOver,
                'can-drop-folder': item.type === 'directory' && folderDragState[item.id]?.canDrop,
                'cannot-drop-folder':
                  item.type === 'directory' &&
                  folderDragState[item.id]?.isDragOver &&
                  !folderDragState[item.id]?.canDrop,
              }"
              :data-library-asset-id="item.type === 'asset' ? item.id : undefined"
              :data-library-item-id="item.id"
            >
              <!-- 可拖拽和点击的图标区域 -->
              <div
                class="item-draggable-area"
                @dblclick="onItemDoubleClick(item)"
                @click="onItemClick(item, $event)"
                @contextmenu="onItemContextMenu(item, $event)"
                @dragstart="handleItemDragStart($event, item)"
                @dragend="handleItemDragEnd"
                @dragenter="
                  item.type === 'directory' ? handleFolderDragEnter($event, item.id) : null
                "
                @dragover="item.type === 'directory' ? handleFolderDragOver($event, item.id) : null"
                @dragleave="
                  item.type === 'directory' ? handleFolderDragLeave($event, item.id) : null
                "
                @drop="item.type === 'directory' ? handleFolderDrop($event, item.id) : null"
                :draggable="isDraggable(item)"
              >
                <!-- 文件夹项目 -->
                <template v-if="item.type === 'directory'">
                  <div class="item-icon directory-icon">
                    <component
                      v-if="isCustomEffectDirectory(item.id)"
                      :is="IconComponents.MAGIC"
                      :size="getIconSize()"
                    />
                    <FolderIcon v-else :size="getIconSize()" :is-list-view="false" />
                  </div>
                </template>

                <!-- 资产项目 -->
                <template v-else>
                  <div class="item-icon media-icon">
                    <AssetThumbnail :asset-id="item.id" />
                  </div>
                </template>
              </div>

              <!-- 文件名区域（不可拖拽） -->
              <div
                class="item-name"
                @mouseenter="showFileNameTooltip(item, $event)"
                @mouseleave="hideFileNameTooltip"
              >
                <span class="item-name__label">{{ getItemName(item) }}</span>
              </div>
              <button
                v-if="getLinkedIssue(item.id)"
                class="linked-media-status"
                type="button"
                :disabled="linkedRecoveryBusy"
                :title="getLinkedIssue(item.id)"
                :aria-label="getLinkedRecoveryLabel(item.id)"
                @click.stop="recoverLinkedFile(item.id)"
              >
                {{ getLinkedIssue(item.id) }}
              </button>
            </div>
          </div>

          <!-- 内容项列表 - 列表视图 -->
          <div v-else class="content-list-view">
            <div
              v-for="item in displayItems"
              :key="item.id"
              class="list-item"
              :class="{
                'directory-item': item.type === 'directory',
                'media-item': item.type === 'asset',
                'is-revealed': item.type === 'asset' && revealedAssetId === item.id,
                selected: isItemSelected(item),
                'is-cut': isItemCut(item),
                'drag-over-folder':
                  item.type === 'directory' && folderDragState[item.id]?.isDragOver,
                'can-drop-folder': item.type === 'directory' && folderDragState[item.id]?.canDrop,
                'cannot-drop-folder':
                  item.type === 'directory' &&
                  folderDragState[item.id]?.isDragOver &&
                  !folderDragState[item.id]?.canDrop,
              }"
              :data-library-asset-id="item.type === 'asset' ? item.id : undefined"
              :data-library-item-id="item.id"
              @dblclick="onItemDoubleClick(item)"
              @click="onItemClick(item, $event)"
              @contextmenu="onItemContextMenu(item, $event)"
              @dragstart="handleItemDragStart($event, item)"
              @dragend="handleItemDragEnd"
              @dragenter="item.type === 'directory' ? handleFolderDragEnter($event, item.id) : null"
              @dragover="item.type === 'directory' ? handleFolderDragOver($event, item.id) : null"
              @dragleave="item.type === 'directory' ? handleFolderDragLeave($event, item.id) : null"
              @drop="item.type === 'directory' ? handleFolderDrop($event, item.id) : null"
              :draggable="isDraggable(item)"
            >
              <!-- 图标列 -->
              <div class="list-item-icon">
                <template v-if="item.type === 'directory'">
                  <component
                    v-if="isCustomEffectDirectory(item.id)"
                    :is="IconComponents.MAGIC"
                    size="20px"
                  />
                  <FolderIcon v-else size="20px" :is-list-view="true" />
                </template>
                <template v-else>
                  <AssetThumbnail :asset-id="item.id" compact />
                </template>
              </div>

              <!-- 名称列 -->
              <div class="list-item-name">
                {{ getItemName(item) }}
              </div>

              <!-- 类型列 -->
              <div class="list-item-type">
                <button
                  v-if="getLinkedIssue(item.id)"
                  class="linked-media-status"
                  type="button"
                  :disabled="linkedRecoveryBusy"
                  :title="getLinkedIssue(item.id)"
                  :aria-label="getLinkedRecoveryLabel(item.id)"
                  @click.stop="recoverLinkedFile(item.id)"
                >
                  {{ getLinkedIssue(item.id) }}
                </button>
                <template v-else>{{
                  item.type === 'directory'
                    ? isCustomEffectDirectory(item.id)
                      ? t('media.customEffect')
                      : t('media.folder')
                    : getAssetTypeLabel(item.id)
                }}</template>
              </div>
            </div>
          </div>
          <div
            v-if="libraryMarqueeRect"
            class="library-media-marquee-selection"
            :style="libraryMarqueeStyle"
          ></div>
        </div>

        <!-- 右键菜单 -->
        <ContextMenu v-model:show="showContextMenu" :options="contextMenuOptions">
          <template v-for="(item, index) in currentMenuItems" :key="index">
            <ContextMenuSeparator v-if="'type' in item && item.type === 'separator'" />
            <ContextMenuItem
              v-else-if="'label' in item && 'onClick' in item && !('children' in item)"
              :label="item.label"
              :disabled="item.disabled"
              @click="item.onClick"
            >
              <template #icon>
                <component
                  :is="item.icon"
                  size="16px"
                  :style="{ color: item.icon === IconComponents.DELETE ? '#ff6b6b' : undefined }"
                />
              </template>
            </ContextMenuItem>
            <ContextMenuGroup v-else-if="'label' in item && 'children' in item" :label="item.label">
              <template #icon>
                <component :is="item.icon" size="16px" />
              </template>
              <template v-for="(childItem, childIndex) in item.children" :key="childIndex">
                <ContextMenuSeparator
                  v-if="'type' in childItem && childItem.type === 'separator'"
                />
                <ContextMenuItem
                  v-else-if="'label' in childItem"
                  :label="childItem.label"
                  :disabled="childItem.disabled"
                  @click="childItem.onClick"
                >
                  <template #icon>
                    <component
                      :is="childItem.icon"
                      size="16px"
                      :style="{
                        color: childItem.icon === IconComponents.DELETE ? '#ff6b6b' : undefined,
                      }"
                    />
                  </template>
                </ContextMenuItem>
              </template>
            </ContextMenuGroup>
          </template>
        </ContextMenu>

        <!-- 创建文件夹对话框 -->
        <CreateFolderModal
          :show="showCreateDirModal"
          @close="showCreateDirModal = false"
          @confirm="handleCreateFolder"
        />

        <CreateCustomEffectModal
          :show="showCreateCustomEffectModal"
          @close="showCreateCustomEffectModal = false"
          @confirm="handleCreateCustomEffect"
        />

        <!-- 创建文本文件对话框 -->
        <CreateTextFileModal
          :show="showCreateTextModal"
          :current-directory-id="currentDir?.id || ''"
          @close="showCreateTextModal = false"
          @confirm="handleCreateTextFile"
        />

        <!-- 文本编辑器 -->
        <TextAssetEditorModal
          :show="Boolean(textEditorAssetId)"
          :asset-id="textEditorAssetId"
          @close="unifiedStore.closeTextEditor()"
        />

        <!-- 重命名对话框 -->
        <RenameModal
          :show="showRenameModal"
          :current-name="renameCurrentName"
          @close="handleRenameClose"
          @confirm="handleRenameConfirm"
        />

        <!-- 媒体预览模态框 -->
        <MediaPreviewModal
          :show="showMediaPreviewModal"
          :media-item-id="previewMediaItemId"
          @update:show="showMediaPreviewModal = $event"
          @close="showMediaPreviewModal = false"
        />

        <!-- 隐藏的文件输入 -->
        <input
          ref="fileInput"
          type="file"
          multiple
          accept="video/*,image/*,audio/*,.ttf,.otf,.cube"
          style="display: none"
          @change="handleFileSelect"
        />
      </n-scrollbar>
    </div>
    <LinkedMediaImportProgressModal
      :visible="Boolean(linkedImportProgress)"
      :stage="linkedImportProgressLabel"
      :percentage="linkedImportPercentage"
      :stopping="linkedImportStopping"
      @cancel="stopLinkedOperation"
    />

    <Teleport to="body">
      <Transition name="file-name-tooltip">
        <div
          v-if="fileNameTooltip.visible"
          class="library-media-name-tooltip"
          :class="{ 'is-above': fileNameTooltip.isAbove }"
          :style="{ left: `${fileNameTooltip.x}px`, top: `${fileNameTooltip.y}px` }"
          role="tooltip"
        >
          {{ fileNameTooltip.name }}
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onBeforeUnmount, onMounted, watch, type Component } from 'vue'
import { NScrollbar, type ScrollbarInst } from 'naive-ui'
import { useAppI18n } from '@/core/composables/useI18n'
import { useMarqueeSelection } from '@/core/composables/useMarqueeSelection'
import { useMusicStructureAnalysis } from '@/core/composables/useMusicStructureAnalysis'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { DisplayItem, VirtualDirectory, ClipboardItem, SortBy } from '@/core/directory/types'
import { CUSTOM_EFFECT_DIRECTORY_TYPE } from '@/core/custom-effects/types'
import {
  DragSourceType,
  DropTargetType,
  type AssetDragParams,
  type FolderDragParams,
  type DropTargetInfo,
} from '@/core/types/drag'
import type { UnifiedMediaItemData } from '@/core'
import type { UnifiedLibraryAssetData } from '@/core/asset/types'
import {
  isBinaryAsset,
  isFontAsset,
  isInvalidAsset,
  isMediaAsset,
  isTextAsset,
  isUnsupportedAsset,
} from '@/core/asset/types'
import { assetPersistenceService } from '@/core/asset/persistence'
import { createAssetFileInput } from '@/core/asset/registry'
import { assetRegistry } from '@/core/asset/registryInstance'
import { IconComponents } from '@/constants/iconComponents'
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuGroup,
} from '@imengyu/vue3-context-menu'
import LinkedMediaImportProgressModal from '@/components/modals/LinkedMediaImportProgressModal.vue'
import CreateFolderModal from '@/components/modals/CreateFolderModal.vue'
import CreateCustomEffectModal from '@/components/modals/CreateCustomEffectModal.vue'
import CreateTextFileModal from '@/components/modals/CreateTextFileModal.vue'
import TextAssetEditorModal from '@/components/modals/TextAssetEditorModal.vue'
import RenameModal from '@/components/modals/RenameModal.vue'
import AssetThumbnail from '@/components/panels/AssetThumbnail.vue'
import MediaPreviewModal from '@/components/modals/MediaPreviewModal.vue'
import FolderIcon from '@/components/utils/FolderIcon.vue'
import LibraryBreadcrumb from './LibraryBreadcrumb.vue'
import {
  MUSIC_ANALYSIS_MAX_DURATION_SECONDS,
  MUSIC_ANALYSIS_MIN_DURATION_SECONDS,
} from '@/core/utils/music-analysis'
import {
  captureDroppedLinkedRoots,
  createExternalMediaImportService,
  createMediaFileImportService,
  type DirectoryImportSummary,
  type ExternalImportRoot,
} from '@/core/media-import'

import type { LinkedFileSourceData } from '@/core/datasource/providers/linked-file/LinkedFileSource'
import {
  withProjectLibraryLock,
  type LinkedHandle,
} from '@/core/datasource/providers/linked-file/LinkedMediaBindings'
import {
  importLinkedMedia,
  type LinkedImportProgress,
} from '@/core/media-import/LinkedMediaImportService'
import {
  reauthorizeLinkedMedia,
  relinkMediaFromPicker,
  type LinkedRecoveryProgress,
} from '@/core/datasource/providers/linked-file/LinkedMediaRecovery'
import {
  LinkedMediaError,
  toLinkedMediaError,
} from '@/core/datasource/providers/linked-file/LinkedMediaReader'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import {
  getTextFileTypeLabelKey,
  validateTextAssetFileName,
  type TextFileExtension,
} from '@/core/text-assets/textFileDefinitions'

const unifiedStore = useUnifiedStore()
const mediaFileImportService = createMediaFileImportService(unifiedStore)
const { t } = useAppI18n()
const { analyzeMusicStructure } = useMusicStructureAnalysis()
const fileNameTooltip = ref({
  visible: false,
  name: '',
  x: 0,
  y: 0,
  isAbove: false,
})

// 检查是否为外部文件拖拽（区分内部项目拖拽）
function isFileDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types || []

  // 如果包含内部拖拽标记，则不是外部文件拖拽
  if (types.includes('application/x-unified-drag')) {
    return false
  }

  // 只有 Files 类型且没有内部拖拽标记，才是外部文件拖拽
  return types.includes('Files')
}

// 组件状态
const isDragOver = ref(false)
const fileInput = ref<HTMLInputElement>()
type ExternalImportKind = 'directory' | 'file'
type LinkedRecoveryAction = 'authorize' | ExternalImportKind
const linkedRecoveryActions = {
  authorize: { label: 'media.linked.authorize', icon: IconComponents.EDIT },
  file: { label: 'media.linked.relinkFile', icon: IconComponents.UPLOAD },
  directory: { label: 'media.linked.relinkFolder', icon: IconComponents.FOLDER_OPEN },
} as const
let mediaImportAbortController: AbortController | null = null
let librarySession = new AbortController()
let linkedImportStop: AbortController | undefined
let linkedRecoveryStop: AbortController | undefined
let linkedImportStarting = false
const linkedImportProgress = ref<LinkedImportProgress>()
const linkedImportStopping = ref(false)
const linkedRecoveryBusy = ref(false)
const linkedImportProgressLabel = computed(() => {
  const progress = linkedImportProgress.value
  return progress
    ? t(
        `media.linked.${progress.phase}`,
        { current: progress.current, total: progress.total },
        progress.current,
      )
    : ''
})

const linkedImportPercentage = computed(() => {
  const progress = linkedImportProgress.value
  if (!progress?.total) return undefined
  return (progress.current / progress.total) * 100
})

watch(
  () => unifiedStore.projectId,
  () => {
    librarySession.abort()
    librarySession = new AbortController()
    linkedImportProgress.value = undefined
    mediaImportAbortController?.abort()
    linkedRecoveryStop?.abort()
  },
  { flush: 'sync' },
)

const showCreateDirModal = ref(false)
const showCreateTextModal = ref(false)
const showCreateCustomEffectModal = ref(false)
const textEditorAssetId = computed(() => unifiedStore.textEditorAssetId)
const libraryScrollbar = ref<ScrollbarInst | null>(null)
const mediaGridScrollViewport = ref<HTMLElement>()
const librarySelectionSurface = ref<HTMLElement>()
const librarySelectionSurfaceMinHeight = ref(0)
let librarySelectionSurfaceResizeObserver: ResizeObserver | undefined

function syncLibrarySelectionSurfaceHeight(): void {
  librarySelectionSurfaceMinHeight.value = mediaGridScrollViewport.value?.clientHeight ?? 0
}

onMounted(() => {
  const viewport = mediaGridScrollViewport.value
  if (!viewport) return

  syncLibrarySelectionSurfaceHeight()
  librarySelectionSurfaceResizeObserver = new ResizeObserver(syncLibrarySelectionSurfaceHeight)
  librarySelectionSurfaceResizeObserver.observe(viewport)
})

const LIBRARY_AUTO_SCROLL_EDGE = 32
const LIBRARY_AUTO_SCROLL_SPEED = 12
let libraryAutoScrollFrame: number | undefined
let libraryAutoScrollDirection = 0

// 重命名状态
const showRenameModal = ref(false)
const renameCurrentName = ref('')
const renameTarget = ref<DisplayItem | null>(null)

// 预览模态框状态
const showMediaPreviewModal = ref(false)
const previewMediaItemId = ref<string>('')

// 文件夹拖拽状态（每个文件夹独立状态）
const folderDragState = ref<Record<string, { isDragOver: boolean; canDrop: boolean }>>({})

// 右键菜单状态
const showContextMenu = ref(false)
const contextMenuTarget = ref<DisplayItem | null>(null)
const contextMenuOptions = ref({
  x: 0,
  y: 0,
  theme: 'mac dark',
  zIndex: 1000,
})

// 菜单项类型定义
type MenuItem =
  | {
      label: string
      icon: Component
      onClick?: () => void
      disabled?: boolean
      children?: MenuItem[]
    }
  | {
      type: 'separator'
    }

// 从 store 获取状态
const currentDir = computed(() => unifiedStore.currentDir)
const externalMediaImportService = createExternalMediaImportService({
  getDirectory: (directoryId) => unifiedStore.getDirectory(directoryId),
  getAllDirectories: () => unifiedStore.getAllDirectories(),
  getSiblingItemNames: (parentDirectoryId) => unifiedStore.getSiblingItemNames(parentDirectoryId),
  withLibraryLock: (run) =>
    withProjectLibraryLock(
      { projectId: unifiedStore.projectId, workspaceKey: fileSystemService.workspaceKey },
      run,
    ),
  createDirectory: (name, parentDirectoryId) =>
    unifiedStore.createDirectory(name, parentDirectoryId),
  importMedia: addMediaItem,
})
const revealedAssetId = ref<string | null>(null)
let revealedAssetTimer: ReturnType<typeof setTimeout> | null = null

watch(
  () => unifiedStore.libraryRevealRequest,
  async (request) => {
    if (!request) return

    // 等待标签页切换和列表渲染完成后再寻找目标元素。
    await nextTick()
    await nextTick()

    const targetElement = Array.from(
      document.querySelectorAll<HTMLElement>('[data-library-asset-id]'),
    ).find((element) => element.dataset.libraryAssetId === request.assetId)
    if (!targetElement) return

    targetElement.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
    revealedAssetId.value = request.assetId
    if (revealedAssetTimer) clearTimeout(revealedAssetTimer)
    revealedAssetTimer = setTimeout(() => {
      revealedAssetId.value = null
      revealedAssetTimer = null
    }, 1200)
  },
  { flush: 'post', immediate: true },
)

onBeforeUnmount(() => {
  librarySession.abort()
  mediaImportAbortController?.abort()
  linkedRecoveryStop?.abort()
  if (revealedAssetTimer) clearTimeout(revealedAssetTimer)
  librarySelectionSurfaceResizeObserver?.disconnect()
  stopLibraryAutoScroll()
})

// 剪贴板状态
const clipboardState = computed(() => unifiedStore.clipboardState)
const isClipboardEmpty = computed(() => clipboardState.value.items.length === 0)
const canPasteHere = computed(() => {
  if (!currentDir.value) return false
  return unifiedStore.canPaste(currentDir.value.id)
})

// 在组件内部计算剪切项ID列表
const cutItemIds = computed(() => {
  return clipboardState.value.items.map((item: ClipboardItem) => item.id)
})

// 检查项目是否被剪切
function isItemCut(item: DisplayItem): boolean {
  return cutItemIds.value.includes(item.id)
}

// 当前目录的显示项列表（带排序）
const displayItems = computed(() => {
  if (!currentDir.value) return []
  const items = unifiedStore.getDirectoryContent(currentDir.value.id)
  return sortItems(items)
})

const {
  marqueeRect: libraryMarqueeRect,
  marqueeStyle: libraryMarqueeStyle,
  isPointerActive: isLibraryMarqueePointerActive,
  isSelecting: isLibraryMarqueeSelecting,
  handlePointerDown: handleLibraryMarqueePointerDown,
  handlePointerMove: handleLibraryMarqueePointerMoveInternal,
  handlePointerUp: handleLibraryMarqueePointerUpInternal,
  handlePointerCancel: handleLibraryMarqueePointerCancelInternal,
  handleLostPointerCapture: handleLibraryMarqueeLostPointerCaptureInternal,
  refreshPointerPosition: refreshLibraryMarqueePointerPosition,
  consumeClick: consumeLibraryMarqueeClick,
} = useMarqueeSelection<string>({
  root: librarySelectionSurface,
  getCandidateElements: (surface) =>
    Array.from(surface.querySelectorAll<HTMLElement>('[data-library-item-id]')),
  getCandidateId: (element) => element.dataset.libraryItemId || null,
  getSelectedIds: () => unifiedStore.selectedLibraryAssetIds,
  applySelection: (ids) => unifiedStore.selectLibraryAssets(ids, 'replace'),
  canStart: (event) => !(event.target as Element).closest('[data-library-item-id]'),
})

// 排序函数
function sortItems(items: DisplayItem[]): DisplayItem[] {
  const sorted = [...items]

  sorted.sort((a, b) => {
    // 文件夹始终排在前面
    if (a.type === 'directory' && b.type !== 'directory') return -1
    if (a.type !== 'directory' && b.type === 'directory') return 1

    let comparison = 0

    switch (unifiedStore.sortBy) {
      case 'name': {
        const nameA =
          a.type === 'directory'
            ? (getDirectory(a.id)?.name || '').toLowerCase()
            : (getAsset(a.id)?.name || '').toLowerCase()
        const nameB =
          b.type === 'directory'
            ? (getDirectory(b.id)?.name || '').toLowerCase()
            : (getAsset(b.id)?.name || '').toLowerCase()
        comparison = nameA.localeCompare(nameB, 'zh-CN')
        break
      }

      case 'date': {
        const dateA =
          a.type === 'directory'
            ? getDirectory(a.id)?.createdAt || ''
            : getAsset(a.id)?.createdAt || ''
        const dateB =
          b.type === 'directory'
            ? getDirectory(b.id)?.createdAt || ''
            : getAsset(b.id)?.createdAt || ''
        comparison = dateA.localeCompare(dateB)
        break
      }

      case 'type': {
        if (a.type === 'directory' && b.type === 'directory') {
          // 两个都是文件夹，按名称排序
          const nameA = (getDirectory(a.id)?.name || '').toLowerCase()
          const nameB = (getDirectory(b.id)?.name || '').toLowerCase()
          comparison = nameA.localeCompare(nameB, 'zh-CN')
        } else if (a.type === 'asset' && b.type === 'asset') {
          const typeA = getAssetSortKey(a.id)
          const typeB = getAssetSortKey(b.id)
          comparison = typeA.localeCompare(typeB)
          // 如果类型相同，按名称排序
          if (comparison === 0) {
            const nameA = (getAsset(a.id)?.name || '').toLowerCase()
            const nameB = (getAsset(b.id)?.name || '').toLowerCase()
            comparison = nameA.localeCompare(nameB, 'zh-CN')
          }
        }
        break
      }
    }

    // 应用排序顺序
    return unifiedStore.sortOrder === 'asc' ? comparison : -comparison
  })

  return sorted
}

// 设置排序方式
function setSortBy(newSortBy: SortBy): void {
  unifiedStore.setSortBy(newSortBy)
  showContextMenu.value = false
}

// 动态菜单项配置
const currentMenuItems = computed((): MenuItem[] => {
  if (!contextMenuTarget.value) {
    // 空白区域菜单
    return [
      // 新建文件夹作为直接操作，避免只有一个有效创建项时还要多展开一级
      {
        label: t('media.newFolder'),
        icon: IconComponents.FOLDER_ADD,
        onClick: () => {
          showCreateDirModal.value = true
          showContextMenu.value = false
        },
      },
      {
        label: t('media.newCustomEffect'),
        icon: IconComponents.MAGIC,
        onClick: () => {
          showCreateCustomEffectModal.value = true
          showContextMenu.value = false
        },
      },
      {
        label: t('media.textFile.new'),
        icon: IconComponents.TEXT_FILE,
        onClick: () => {
          showCreateTextModal.value = true
          showContextMenu.value = false
        },
      },
      // 导入作为独立一级菜单，明确区分“创建文件夹”和“添加素材”
      {
        label: t('media.import'),
        icon: IconComponents.UPLOAD,
        children: [
          {
            label: t('media.importFiles'),
            icon: IconComponents.UPLOAD,
            onClick: () => {
              triggerFileInput()
              showContextMenu.value = false
            },
          },
          {
            label: t('media.importDirectory'),
            icon: IconComponents.FOLDER_OPEN,
            onClick: () => {
              void triggerDirectoryImport()
              showContextMenu.value = false
            },
          },
          { type: 'separator' },
          {
            label: t('media.linked.files'),
            icon: IconComponents.UPLOAD,
            onClick: () => {
              showContextMenu.value = false
              void triggerLinkedImport('file')
            },
          },
          {
            label: t('media.linked.directory'),
            icon: IconComponents.FOLDER_OPEN,
            onClick: () => {
              showContextMenu.value = false
              void triggerLinkedImport('directory')
            },
          },
          { type: 'separator' },
          {
            label: t('media.pasteImport'),
            icon: IconComponents.CLIPBOARD,
            onClick: handlePasteFromClipboard,
          },
        ],
      },
      // 查看子菜单
      {
        label: t('media.view'),
        icon: IconComponents.VISIBLE,
        children: [
          {
            label:
              unifiedStore.viewMode === 'large-icon'
                ? `✓ ${t('media.largeIcon')}`
                : t('media.largeIcon'),
            icon: IconComponents.IMAGE_LARGE,
            onClick: () => {
              unifiedStore.setViewMode('large-icon')
              showContextMenu.value = false
            },
          },
          {
            label:
              unifiedStore.viewMode === 'medium-icon'
                ? `✓ ${t('media.mediumIcon')}`
                : t('media.mediumIcon'),
            icon: IconComponents.IMAGE_LARGE,
            onClick: () => {
              unifiedStore.setViewMode('medium-icon')
              showContextMenu.value = false
            },
          },
          {
            label:
              unifiedStore.viewMode === 'small-icon'
                ? `✓ ${t('media.smallIcon')}`
                : t('media.smallIcon'),
            icon: IconComponents.IMAGE_LARGE,
            onClick: () => {
              unifiedStore.setViewMode('small-icon')
              showContextMenu.value = false
            },
          },
          {
            label: unifiedStore.viewMode === 'list' ? `✓ ${t('media.list')}` : t('media.list'),
            icon: IconComponents.LIST,
            onClick: () => {
              unifiedStore.setViewMode('list')
              showContextMenu.value = false
            },
          },
        ],
      },
      // 排序方式子菜单
      {
        label: t('media.sortBy'),
        icon: unifiedStore.sortOrder === 'asc' ? IconComponents.SORT_ASC : IconComponents.SORT_DESC,
        children: [
          {
            label:
              unifiedStore.sortBy === 'name'
                ? `✓ ${t('media.name')} ${unifiedStore.sortOrder === 'asc' ? '↑' : '↓'}`
                : t('media.name'),
            icon: IconComponents.TEXT_LINE,
            onClick: () => setSortBy('name'),
          },
          {
            label:
              unifiedStore.sortBy === 'date'
                ? `✓ ${t('media.dateModified')} ${unifiedStore.sortOrder === 'asc' ? '↑' : '↓'}`
                : t('media.dateModified'),
            icon: IconComponents.CALENDAR,
            onClick: () => setSortBy('date'),
          },
          {
            label:
              unifiedStore.sortBy === 'type'
                ? `✓ ${t('media.type')} ${unifiedStore.sortOrder === 'asc' ? '↑' : '↓'}`
                : t('media.type'),
            icon: IconComponents.FOLDER_3,
            onClick: () => setSortBy('type'),
          },
        ],
      },
      { type: 'separator' },
      {
        label: t('media.paste'),
        icon: IconComponents.CLIPBOARD,
        onClick: handlePaste,
        disabled: !canPasteHere.value,
      },
      {
        label: t('media.clearClipboard'),
        icon: IconComponents.CLEAR,
        onClick: handleClearClipboard,
        disabled: isClipboardEmpty.value,
      },
    ]
  }

  // 检查是否为多选状态
  if (unifiedStore.selectedLibraryAssetIds.size > 1) {
    // 多选状态菜单
    return [
      {
        label: t('media.cut'),
        icon: IconComponents.CUT,
        onClick: handleCut,
      },
      { type: 'separator' },
      {
        label: t('media.delete'),
        icon: IconComponents.DELETE,
        onClick: handleBatchDelete,
      },
    ]
  }

  const target = contextMenuTarget.value
  if (target.type === 'directory') {
    // 文件夹菜单
    return [
      {
        label: t('media.open'),
        icon: IconComponents.FOLDER_OPEN,
        onClick: () => {
          unifiedStore.navigateToDir(target.id)
          showContextMenu.value = false
        },
      },
      { type: 'separator' },
      {
        label: t('media.cut'),
        icon: IconComponents.CUT,
        onClick: handleCut,
      },
      {
        label: t('media.paste'),
        icon: IconComponents.CLIPBOARD,
        onClick: () => handlePasteToFolder(target.id),
        disabled: !unifiedStore.canPaste(target.id),
      },
      { type: 'separator' },
      {
        label: t('media.rename'),
        icon: IconComponents.EDIT,
        onClick: () => {
          startRename(target)
          showContextMenu.value = false
        },
      },
      { type: 'separator' },
      {
        label: t('media.delete'),
        icon: IconComponents.DELETE,
        onClick: () => {
          deleteFolder(target.id)
          showContextMenu.value = false
        },
      },
    ]
  } else {
    // 资产菜单
    const targetAsset = getAsset(target.id)
    if (isTextAsset(targetAsset)) {
      return [
        {
          label: t('media.textFile.edit'),
          icon: IconComponents.EDIT,
          onClick: () => {
            unifiedStore.openTextEditor(target.id)
            showContextMenu.value = false
          },
        },
        { type: 'separator' },
        {
          label: t('media.cut'),
          icon: IconComponents.CUT,
          onClick: handleCut,
        },
        {
          label: t('media.rename'),
          icon: IconComponents.EDIT,
          onClick: () => {
            startRename(target)
            showContextMenu.value = false
          },
        },
        { type: 'separator' },
        {
          label: t('media.delete'),
          icon: IconComponents.DELETE,
          onClick: () => {
            removeAssetItem(target.id)
            showContextMenu.value = false
          },
        },
      ]
    }
    if (isFontAsset(targetAsset) || isBinaryAsset(targetAsset) || isUnsupportedAsset(targetAsset)) {
      return [
        {
          label: t('media.cut'),
          icon: IconComponents.CUT,
          onClick: handleCut,
        },
        {
          label: t('media.rename'),
          icon: IconComponents.EDIT,
          onClick: () => {
            startRename(target)
            showContextMenu.value = false
          },
        },
        { type: 'separator' },
        {
          label: t('media.delete'),
          icon: IconComponents.DELETE,
          onClick: () => {
            removeAssetItem(target.id)
            showContextMenu.value = false
          },
        },
      ]
    }

    const linked = getMediaItem(target.id)?.source
    return [
      ...(linked?.type === 'linked-file' && linked.record
        ? [...linkedRecoveryMenu(target.id), { type: 'separator' as const }]
        : []),
      {
        label: t('media.cut'),
        icon: IconComponents.CUT,
        onClick: handleCut,
      },
      { type: 'separator' },
      {
        label: t('media.rename'),
        icon: IconComponents.EDIT,
        onClick: () => {
          startRename(target)
          showContextMenu.value = false
        },
      },
      ...(canStartMediaIndexing(target)
        ? ([
            { type: 'separator' as const },
            {
              label: t('media.startIndexing'),
              icon: IconComponents.SEARCH,
              onClick: handleStartMediaIndexing,
            },
          ] satisfies MenuItem[])
        : []),
      ...(canStartMusicStructureAnalysis(target)
        ? ([
            { type: 'separator' as const },
            {
              label: t('media.musicAnalysis'),
              icon: IconComponents.MUSIC,
              onClick: handleStartMusicStructureAnalysis,
            },
            {
              label: t('media.musicAnalysisCancel'),
              icon: IconComponents.CLOSE,
              onClick: handleCancelMusicStructureAnalysis,
              disabled: !canCancelMusicStructureAnalysis(target),
            },
          ] satisfies MenuItem[])
        : []),
      ...(getMediaItem(target.id)
        ? ([
            { type: 'separator' as const },
            {
              label: t('media.cancel'),
              icon: IconComponents.CLOSE,
              onClick: handleCancelTask,
              disabled: !canCancel(target),
            },
          ] satisfies MenuItem[])
        : []),
      { type: 'separator' },
      {
        label: t('media.delete'),
        icon: IconComponents.DELETE,
        onClick: () => {
          removeAssetItem(target.id)
          showContextMenu.value = false
        },
      },
    ]
  }
})

// ==================== 核心方法 ====================

// 获取目录
function getDirectory(id: string): VirtualDirectory | undefined {
  return unifiedStore.getDirectory(id)
}

function getMediaItem(id: string): UnifiedMediaItemData | undefined {
  return unifiedStore.getMediaItem(id)
}

function getAsset(id: string): UnifiedLibraryAssetData | undefined {
  return unifiedStore.getAsset(id)
}

function getTextAsset(id: string) {
  const asset = getAsset(id)
  return isTextAsset(asset) ? asset : undefined
}

function isTextAssetItem(id: string): boolean {
  return Boolean(getTextAsset(id))
}

function getItemName(item: DisplayItem): string {
  return item.type === 'directory'
    ? getDirectory(item.id)?.name || ''
    : getAsset(item.id)?.name || ''
}

function showFileNameTooltip(item: DisplayItem, event: MouseEvent): void {
  const target = event.currentTarget as HTMLElement
  const rect = target.getBoundingClientRect()
  const viewportInset = Math.min(156, Math.max(16, window.innerWidth / 2))
  const x = Math.min(
    Math.max(rect.left + rect.width / 2, viewportInset),
    window.innerWidth - viewportInset,
  )
  const isAbove = rect.bottom > window.innerHeight - 120

  fileNameTooltip.value = {
    visible: true,
    name: getItemName(item),
    x,
    y: isAbove ? rect.top - 4 : rect.bottom + 4,
    isAbove,
  }
}

function hideFileNameTooltip(): void {
  fileNameTooltip.value.visible = false
}

// 获取图标大小（返回像素值）
function getIconSize() {
  switch (unifiedStore.viewMode) {
    case 'large-icon':
      return '96px'
    case 'medium-icon':
      return '64px'
    case 'small-icon':
      return '48px'
    default:
      return '48px'
  }
}

function getAssetTypeLabel(assetId: string): string {
  const asset = getAsset(assetId)
  if (!asset) return t('media.unknown')
  if (isTextAsset(asset)) return t(getTextFileTypeLabelKey(asset.ext))
  if (isFontAsset(asset)) return t('media.font')
  if (isBinaryAsset(asset)) {
    return asset.format === 'binary.cube' ? t('media.lut') : t('media.binaryAsset')
  }
  if (isUnsupportedAsset(asset) || isInvalidAsset(asset)) return t('media.unsupportedAsset')

  switch (asset.mediaType) {
    case 'video':
      return t('media.video')
    case 'audio':
      return t('media.audio')
    case 'image':
      return t('media.image')
    default:
      return t('media.unknown')
  }
}

function getAssetSortKey(assetId: string): string {
  const asset = getAsset(assetId)
  if (!asset) return 'unknown'
  const subtype = isMediaAsset(asset)
    ? asset.mediaType
    : isTextAsset(asset)
      ? asset.ext
      : asset.content.extension
  return `${asset.family}-${subtype}`
}
// 检查媒体项是否可拖拽
function isMediaItemDraggable(mediaId: string): boolean {
  const mediaItem = getMediaItem(mediaId)
  if (!mediaItem) return false
  return mediaItem.mediaType !== 'unknown' && (mediaItem.duration || 0) > 0
}

function isDraggable(item: DisplayItem): boolean {
  if (item.type === 'directory') return true
  if (isTextAssetItem(item.id)) return true
  return isMediaItemDraggable(item.id)
}

function isCustomEffectDirectory(directoryId: string): boolean {
  return getDirectory(directoryId)?.type === CUSTOM_EFFECT_DIRECTORY_TYPE
}

// 检查项目是否被选中
function isItemSelected(item: DisplayItem): boolean {
  return unifiedStore.isLibraryAssetSelected(item.id)
}

// ==================== 交互处理 ====================

// 双击项目处理
function onItemDoubleClick(item: DisplayItem): void {
  if (item.type === 'directory') {
    unifiedStore.navigateToDir(item.id)
  } else if (isTextAssetItem(item.id)) {
    unifiedStore.openTextEditor(item.id)
  } else {
    const libraryAsset = getAsset(item.id)
    if (
      isFontAsset(libraryAsset) ||
      isBinaryAsset(libraryAsset) ||
      isUnsupportedAsset(libraryAsset)
    )
      return
    const asset = getMediaItem(item.id)
    if (!asset) {
      unifiedStore.messageError(t('media.mediaNotFound'))
      return
    }

    // 只有ready状态的媒体才能预览
    if (asset.mediaStatus !== 'ready') {
      unifiedStore.messageWarning(t('media.previewNotReady', { name: asset.name }))
      return
    }

    // 打开媒体预览
    previewMediaItemId.value = item.id
    showMediaPreviewModal.value = true
  }
}

// 单击项目处理
function onItemClick(item: DisplayItem, event: MouseEvent): void {
  if (event.ctrlKey || event.metaKey) {
    // Ctrl+点击：切换选择状态
    unifiedStore.selectLibraryAssets([item.id], 'toggle')
  } else if (event.shiftKey) {
    // Shift+点击：范围选择
    unifiedStore.selectLibraryAssets([item.id], 'range')
  } else {
    // 普通点击：单选
    unifiedStore.selectLibraryAssets([item.id], 'replace')
  }
}

// 项目右键菜单
function onItemContextMenu(item: DisplayItem, event: MouseEvent): void {
  event.preventDefault()
  event.stopPropagation()

  // 如果右键的项目不在选中列表中，则将其设为唯一选中项
  if (!isItemSelected(item)) {
    unifiedStore.selectLibraryAssets([item.id], 'replace')
  }

  contextMenuOptions.value.x = event.clientX
  contextMenuOptions.value.y = event.clientY
  contextMenuTarget.value = item
  showContextMenu.value = true
}

// 右键菜单处理
function handleContextMenu(event: MouseEvent): void {
  event.preventDefault()

  contextMenuOptions.value.x = event.clientX
  contextMenuOptions.value.y = event.clientY
  contextMenuTarget.value = null
  showContextMenu.value = true
}

function handleLibraryMarqueePointerMove(event: PointerEvent): void {
  handleLibraryMarqueePointerMoveInternal(event)
  updateLibraryAutoScroll(event)
}

function handleLibraryMarqueePointerUp(event: PointerEvent): void {
  handleLibraryMarqueePointerUpInternal(event)
  stopLibraryAutoScroll()
}

function handleLibraryMarqueePointerCancel(event: PointerEvent): void {
  handleLibraryMarqueePointerCancelInternal(event)
  stopLibraryAutoScroll()
}

function handleLibraryMarqueeLostPointerCapture(event: PointerEvent): void {
  handleLibraryMarqueeLostPointerCaptureInternal(event)
  stopLibraryAutoScroll()
}

function updateLibraryAutoScroll(event: PointerEvent): void {
  const viewport = mediaGridScrollViewport.value
  if (!isLibraryMarqueeSelecting.value || !viewport) {
    stopLibraryAutoScroll()
    return
  }

  const viewportRect = viewport.getBoundingClientRect()
  let direction = 0
  if (event.clientY < viewportRect.top + LIBRARY_AUTO_SCROLL_EDGE) {
    direction = -1
  } else if (event.clientY > viewportRect.bottom - LIBRARY_AUTO_SCROLL_EDGE) {
    direction = 1
  }

  if (direction === libraryAutoScrollDirection) {
    return
  }

  libraryAutoScrollDirection = direction
  if (direction === 0) {
    stopLibraryAutoScroll()
    return
  }

  startLibraryAutoScroll()
}

function startLibraryAutoScroll(): void {
  if (libraryAutoScrollFrame !== undefined) {
    return
  }

  const scroll = () => {
    if (!isLibraryMarqueeSelecting.value || libraryAutoScrollDirection === 0) {
      libraryAutoScrollFrame = undefined
      return
    }

    libraryScrollbar.value?.scrollBy({
      top: libraryAutoScrollDirection * LIBRARY_AUTO_SCROLL_SPEED,
    })
    refreshLibraryMarqueePointerPosition()
    libraryAutoScrollFrame = window.requestAnimationFrame(scroll)
  }

  libraryAutoScrollFrame = window.requestAnimationFrame(scroll)
}

function stopLibraryAutoScroll(): void {
  libraryAutoScrollDirection = 0
  if (libraryAutoScrollFrame === undefined) {
    return
  }

  window.cancelAnimationFrame(libraryAutoScrollFrame)
  libraryAutoScrollFrame = undefined
}

// 点击空白区域
function handleContainerClick(event: MouseEvent): void {
  if (consumeLibraryMarqueeClick()) {
    event.preventDefault()
    event.stopPropagation()
    return
  }

  if (!event.target) {
    unifiedStore.clearLibraryAssetSelection()
    return
  }

  const target = event.target as Element
  if (!target.closest('.content-item') && !target.closest('.list-item')) {
    unifiedStore.clearLibraryAssetSelection()
  }
}

// ==================== 拖拽处理 ====================

// 拖拽开始（使用新的统一拖拽架构）
function handleItemDragStart(event: DragEvent, item: DisplayItem): void {
  // 根据项目类型选择不同的处理器
  if (item.type === 'asset') {
    handleAssetDrag(event, item)
  } else if (item.type === 'directory') {
    handleFolderDrag(event, item)
  }
}

// 处理素材项拖拽（所有 Family 统一携带 family 与资产 ID）
function handleAssetDrag(event: DragEvent, item: DisplayItem): void {
  const asset = getAsset(item.id)
  if (!asset) return

  // 获取源处理器
  const sourceHandler = unifiedStore.getSourceHandler(DragSourceType.ASSET)
  if (!sourceHandler) {
    console.warn('⚠️ [LibraryMediaGrid] 未找到 MediaItem 源处理器')
    return
  }

  const selectedAssetIds = isItemSelected(item)
    ? Array.from(unifiedStore.selectedLibraryAssetIds).filter((id) => Boolean(getAsset(id)))
    : undefined

  // 准备拖拽参数
  const params: AssetDragParams = {
    assetId: item.id,
    selectedAssetIds,
  }

  try {
    // 创建拖拽数据
    const dragData = sourceHandler.createDragData(event.currentTarget as HTMLElement, event, params)

    // 开始拖拽
    unifiedStore.startDrag(event, dragData)

    console.log('🎯 [LibraryMediaGrid] 素材项拖拽开始 - 完整拖拽数据:', dragData)
  } catch (error) {
    console.error('❌ [LibraryMediaGrid] 素材项拖拽启动失败:', error)
  }
}

// 处理文件夹拖拽
function handleFolderDrag(event: DragEvent, item: DisplayItem): void {
  const folder = getDirectory(item.id)
  if (!folder) return

  // 获取源处理器
  const sourceHandler = unifiedStore.getSourceHandler(DragSourceType.FOLDER)
  if (!sourceHandler) {
    console.warn('⚠️ [LibraryMediaGrid] 未找到 Folder 源处理器')
    return
  }

  // 准备拖拽参数
  const params: FolderDragParams = {
    folderId: item.id,
  }

  try {
    // 创建拖拽数据
    const dragData = sourceHandler.createDragData(event.currentTarget as HTMLElement, event, params)

    // 开始拖拽
    unifiedStore.startDrag(event, dragData)

    console.log('🎯 [LibraryMediaGrid] 文件夹拖拽开始 - 完整拖拽数据:', dragData)
  } catch (error) {
    console.error('❌ [LibraryMediaGrid] 文件夹拖拽启动失败:', error)
  }
}

// 拖拽结束
function handleItemDragEnd(): void {
  unifiedStore.endDrag()
  // 清空所有文件夹的拖拽状态
  folderDragState.value = {}
  console.log('🏁 [LibraryMediaGrid] 拖拽结束')
}

// ==================== 文件夹作为拖拽目标 ====================

// 文件夹拖拽进入
function handleFolderDragEnter(event: DragEvent, folderId: string): void {
  event.preventDefault()
  event.stopPropagation()

  // 初始化状态
  if (!folderDragState.value[folderId]) {
    folderDragState.value[folderId] = { isDragOver: false, canDrop: false }
  }

  folderDragState.value[folderId].isDragOver = true
}

// 文件夹拖拽悬停
function handleFolderDragOver(event: DragEvent, folderId: string): void {
  event.preventDefault()
  event.stopPropagation()

  // 外部文件和目录拖入文件夹时，按链接素材处理。
  if (isFileDrag(event)) {
    event.dataTransfer!.dropEffect = 'link'
    if (!folderDragState.value[folderId]) {
      folderDragState.value[folderId] = { isDragOver: true, canDrop: false }
    }
    folderDragState.value[folderId].canDrop = true
    return
  }

  // 创建目标信息
  const targetInfo: DropTargetInfo = {
    targetType: DropTargetType.FOLDER,
    targetId: folderId,
  }

  // 调用管理器判断是否允许放置
  const allowed = unifiedStore.handleDragOver(event, targetInfo)

  // 更新状态
  if (!folderDragState.value[folderId]) {
    folderDragState.value[folderId] = { isDragOver: true, canDrop: false }
  }
  folderDragState.value[folderId].canDrop = allowed
}

// 文件夹拖拽离开
function handleFolderDragLeave(event: DragEvent, folderId: string): void {
  event.stopPropagation()

  // 检查是否真的离开了元素（避免子元素触发）
  const currentTarget = event.currentTarget as Element
  const relatedTarget = event.relatedTarget as Node

  if (currentTarget && !currentTarget.contains(relatedTarget)) {
    // 重置状态
    if (folderDragState.value[folderId]) {
      folderDragState.value[folderId].isDragOver = false
      folderDragState.value[folderId].canDrop = false
    }
  }
}

// 文件夹拖拽放置
async function handleFolderDrop(event: DragEvent, folderId: string): Promise<void> {
  event.preventDefault()
  event.stopPropagation()
  isDragOver.value = false

  // 重置状态
  if (folderDragState.value[folderId]) {
    folderDragState.value[folderId].isDragOver = false
    folderDragState.value[folderId].canDrop = false
  }

  if (isFileDrag(event)) {
    const roots = captureDroppedLinkedRoots(event.dataTransfer?.items ?? [])
    void importCapturedLinkedRoots(roots, folderId)
    return
  }

  // 创建目标信息
  const targetInfo: DropTargetInfo = {
    targetType: DropTargetType.FOLDER,
    targetId: folderId,
  }

  // 调用管理器处理放置
  const result = await unifiedStore.handleDrop(event, targetInfo)

  if (result.success) {
    console.log('✅ [LibraryMediaGrid] 拖拽到文件夹成功:', folderId)
    unifiedStore.messageSuccess('移动成功')
  } else {
    console.error('❌ [LibraryMediaGrid] 拖拽到文件夹失败:', folderId)
    unifiedStore.messageError('移动失败')
  }
}

// 拖拽悬停
function handleDragOver(event: DragEvent): void {
  event.preventDefault()

  if (isFileDrag(event)) {
    event.dataTransfer!.dropEffect = 'link'
    isDragOver.value = true
  } else {
    event.dataTransfer!.dropEffect = 'none'
    isDragOver.value = false
  }
}

// 拖拽离开
function handleDragLeave(event: DragEvent): void {
  const currentTarget = event.currentTarget as Element
  const relatedTarget = event.relatedTarget as Node
  if (currentTarget && !currentTarget.contains(relatedTarget)) {
    isDragOver.value = false
  }
}

// 拖拽放置
function handleDrop(event: DragEvent): void {
  event.preventDefault()
  isDragOver.value = false

  if (isFileDrag(event)) {
    const targetDirectoryId = currentDir.value?.id
    if (!targetDirectoryId) {
      unifiedStore.messageError(t('media.selectDirectoryFirst'))
      return
    }

    const roots = captureDroppedLinkedRoots(event.dataTransfer?.items ?? [])
    void importCapturedLinkedRoots(roots, targetDirectoryId)
  }
}

// ==================== 文件夹操作 ====================

// 开始重命名
function startRename(item: DisplayItem): void {
  renameTarget.value = item

  if (item.type === 'directory') {
    const dir = getDirectory(item.id)
    renameCurrentName.value = dir?.name || ''
  } else {
    const textAsset = getTextAsset(item.id)
    if (textAsset) {
      renameCurrentName.value = textAsset.name
    } else {
      renameCurrentName.value = getMediaItem(item.id)?.name || ''
    }
  }

  showRenameModal.value = true
}

// 处理重命名关闭
function handleRenameClose(): void {
  showRenameModal.value = false
  renameTarget.value = null
  renameCurrentName.value = ''
}

// 处理重命名确认
async function handleRenameConfirm(newName: string): Promise<void> {
  if (!renameTarget.value) {
    return
  }

  const target = renameTarget.value

  try {
    if (target.type === 'directory') {
      // 重命名文件夹
      await unifiedStore.renameDirectoryWithHistory(target.id, newName)
      unifiedStore.messageSuccess(t('media.folderRenameSuccess'))
    } else {
      const textAsset = getTextAsset(target.id)
      let nameToApply = newName
      if (textAsset) {
        const validation = validateTextAssetFileName(newName, textAsset.ext)
        if (!validation.ok) {
          unifiedStore.messageError(
            validation.code === 'missing_extension'
              ? t('media.textFile.missingExtension', { ext: textAsset.ext })
              : validation.code === 'extension_mismatch'
                ? t('media.textFile.extensionMismatch')
                : t('media.textFile.invalidName'),
          )
          return
        }
        nameToApply = validation.name
      }

      await unifiedStore.renameAssetWithHistory(target.id, nameToApply)
      unifiedStore.messageSuccess(
        textAsset
          ? t('media.textFile.renamed', { name: nameToApply })
          : t('media.mediaRenameSuccess'),
      )
    }

    handleRenameClose()
  } catch (error) {
    console.error('重命名失败:', error)
    const toolCode =
      error && typeof error === 'object' && 'toolCode' in error
        ? (error as { toolCode?: string }).toolCode
        : undefined
    unifiedStore.messageError(
      toolCode === 'duplicate_name'
        ? t('media.duplicateName')
        : error instanceof Error && error.message
          ? error.message
          : t('media.renameFailed'),
    )
  }
}
// 处理创建文件夹
async function handleCreateFolder(folderName: string): Promise<void> {
  if (!currentDir.value) {
    unifiedStore.messageError(t('media.selectDirectoryFirst'))
    return
  }

  try {
    await unifiedStore.createDirectoryWithHistory(folderName, currentDir.value.id)
    showCreateDirModal.value = false
    unifiedStore.messageSuccess(t('media.folderCreateSuccess'))
  } catch (error) {
    console.error('创建文件夹失败:', error)
    const toolCode =
      error && typeof error === 'object' && 'toolCode' in error
        ? (error as { toolCode?: string }).toolCode
        : undefined
    unifiedStore.messageError(
      toolCode === 'duplicate_name'
        ? t('media.duplicateName')
        : error instanceof Error && error.message
          ? error.message
          : t('media.folderCreateFailed'),
    )
  }
}

async function handleCreateCustomEffect(value: { name: string; presetId: string }): Promise<void> {
  if (!currentDir.value) {
    unifiedStore.messageError(t('media.selectDirectoryFirst'))
    return
  }

  const result = await unifiedStore.createCustomEffect(
    value.name,
    currentDir.value.id,
    value.presetId,
  )
  if (!result.success) {
    unifiedStore.messageError(
      result.code === 'duplicate_name'
        ? t('media.duplicateName')
        : t('media.customEffectCreateFailed', { error: result.error }),
    )
    return
  }

  showCreateCustomEffectModal.value = false
  unifiedStore.messageSuccess(t('media.customEffectCreateSuccess'))
}

// 处理创建文本文件
async function handleCreateTextFile(value: {
  name: string
  ext: TextFileExtension
}): Promise<void> {
  if (!currentDir.value) return

  const result = await unifiedStore.createTextFile({
    name: value.name,
    ext: value.ext,
    parentDirectoryId: currentDir.value.id,
  })
  if (!result.success) {
    unifiedStore.messageError(
      result.code === 'duplicate_name'
        ? t('media.duplicateName')
        : t('media.textFile.createFailed', { error: result.error }),
    )
    return
  }

  showCreateTextModal.value = false
  unifiedStore.messageSuccess(t('media.textFile.createSuccess', { name: result.asset.name }))
}

// ==================== 文件导入 ====================

// 触发文件选择
function triggerFileInput(): void {
  if (!currentDir.value) {
    unifiedStore.messageError(t('media.selectDirectoryFirst'))
    return
  }
  fileInput.value?.click()
}

// 处理文件选择
function handleFileSelect(event: Event): void {
  const target = event.target as HTMLInputElement
  const files = Array.from(target.files || [])
  void processFiles(files)
  target.value = ''
}

// 处理文件
async function processFiles(files: File[]): Promise<void> {
  const directoryId = currentDir.value?.id
  if (!directoryId) {
    unifiedStore.messageError(t('media.selectDirectoryFirst'))
    return
  }

  let success = 0
  let failed = 0
  for (const file of files) {
    try {
      const resolved = await assetRegistry.resolveByFile(createAssetFileInput(file))
      if (resolved.status !== 'resolved') {
        throw new Error(t('media.unsupportedAssetHint'))
      }
      if (resolved.value.family.family === 'media') {
        await mediaFileImportService.importFile(file, directoryId, {
          onBackgroundError: (error) =>
            console.error(t('media.fileProcessFailed', { name: file.name }), error),
        })
      } else {
        await assetPersistenceService.importFile({ file, targetDirectoryId: directoryId })
      }
      success += 1
    } catch (error) {
      failed += 1
      console.error(t('media.fileProcessFailed', { name: file.name }), error)
    }
  }

  if (success > 0) {
    unifiedStore.messageSuccess(t('media.fileProcessComplete', { success, failed }))
  } else if (failed > 0) {
    unifiedStore.messageError(t('media.allFilesProcessFailed'))
  }
}

function stopLinkedOperation() {
  const controller = linkedImportStop ?? linkedRecoveryStop
  if (!controller || controller.signal.aborted) return
  linkedImportStopping.value = true
  controller.abort()
}

function supportsLinkedPicker(kind: ExternalImportKind) {
  return Boolean(kind === 'file' ? window.showOpenFilePicker : window.showDirectoryPicker)
}

async function triggerLinkedImport(kind: ExternalImportKind) {
  const dir = currentDir.value
  if (!dir) return
  if (
    linkedRecoveryBusy.value ||
    linkedImportStarting ||
    linkedImportStop ||
    mediaImportAbortController
  ) {
    unifiedStore.messageWarning(t('media.linked.inProgress'))
    return
  }
  if (!supportsLinkedPicker(kind)) {
    unifiedStore.messageWarning(t('media.linked.unsupported'))
    return
  }

  linkedImportStarting = true
  try {
    const roots =
      kind === 'file'
        ? await window.showOpenFilePicker({ multiple: true })
        : [await window.showDirectoryPicker({ mode: 'read' })]
    const session = librarySession.signal
    const workspaceKey = fileSystemService.workspaceKey
    if (session.aborted || workspaceKey !== fileSystemService.workspaceKey || !roots.length) return
    linkedImportStarting = false
    await runLinkedImport(roots, dir.id)
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError')) {
      showLinkedOperationError(error, t('media.linked.importFailed'))
    }
  } finally {
    linkedImportStarting = false
  }
}

async function importCapturedLinkedRoots(
  rootsPromise: Promise<LinkedHandle[]>,
  targetDirectoryId: string,
): Promise<void> {
  try {
    const roots = await rootsPromise
    if (!roots.length) {
      unifiedStore.messageWarning(t('media.linked.dropUnsupported'))
      return
    }
    await runLinkedImport(roots, targetDirectoryId)
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError')) {
      showLinkedOperationError(error, t('media.linked.importFailed'))
    }
  }
}

async function runLinkedImport(roots: LinkedHandle[], targetDirectoryId: string): Promise<void> {
  if (
    linkedRecoveryBusy.value ||
    linkedImportStarting ||
    linkedImportStop ||
    mediaImportAbortController
  ) {
    unifiedStore.messageWarning(t('media.linked.inProgress'))
    return
  }

  const session = librarySession.signal
  const workspaceKey = fileSystemService.workspaceKey
  const stop = new AbortController()
  linkedImportStop = stop
  try {
    const summary = await importLinkedMedia(unifiedStore, roots, targetDirectoryId, {
      signal: session,
      stop: stop.signal,
      onProgress: (progress) => {
        if (!session.aborted && workspaceKey === fileSystemService.workspaceKey) {
          linkedImportProgress.value = progress
        }
      },
    })
    if (session.aborted || workspaceKey !== fileSystemService.workspaceKey) return
    const count = (reason: string) =>
      summary.problems.filter((problem) => problem.reason === reason).length
    const message = t('media.linked.summary', {
      succeeded: summary.succeeded,
      failed: count('failed'),
      invalid: count('invalid') + count('unreadable-file'),
      protected: count('protected'),
      unreadable: count('unreadable-directory'),
      notStarted: summary.notStarted,
    })
    if (summary.problems.length) {
      console.warn('[LinkedMediaImport] Import problems:', summary.problems)
      const details = summary.problems.slice(0, 20).map((problem) => {
        if (problem.reason === 'invalid') {
          const { validation } = problem
          const reason = t(
            `media.linked.validation.${validation.code}`,
            validation.code === 'tooLarge'
              ? { size: validation.sizeMB, limit: validation.limitMB }
              : {},
          )
          return `${problem.path} — ${reason}`
        }
        const reason =
          problem.reason === 'protected'
            ? t('media.linked.issue.protected')
            : t(`media.linked.importProblem.${problem.reason}`)
        return `${problem.path} — ${reason}`
      })
      if (summary.problems.length > details.length)
        details.push(t('media.linked.moreItems', summary.problems.length - details.length))
      showLinkedReport(t('media.linked.importReport'), [message, ...details])
    } else {
      unifiedStore.messageInfo(message)
    }
  } catch (error) {
    if (!session.aborted && !(error instanceof Error && error.name === 'AbortError')) {
      showLinkedOperationError(error, t('media.linked.importFailed'))
    }
  } finally {
    linkedImportStop = undefined
    linkedImportStopping.value = false
    linkedImportProgress.value = undefined
  }
}

function showLinkedReport(title: string, lines: string[]) {
  unifiedStore.dialogWarning({
    title,
    content: lines.join('\n'),
    positiveText: t('common.confirm'),
    style: { whiteSpace: 'pre-line', overflowWrap: 'anywhere' },
  })
}

function showLinkedOperationError(error: unknown, fallback: string) {
  console.error('[LinkedMedia] Operation failed:', error)
  const issue = error instanceof DOMException ? toLinkedMediaError(error).issue : undefined
  if (
    issue === 'permission' ||
    (error instanceof LinkedMediaError && error.issue === 'permission')
  ) {
    unifiedStore.messageWarning(t('media.linked.permissionDenied'))
    return
  }
  if (error instanceof LinkedMediaError) {
    unifiedStore.messageWarning(t(`media.linked.issue.${error.issue}`))
    return
  }
  unifiedStore.messageError(fallback)
}

function getLinkedIssue(id: string) {
  const source = getMediaItem(id)?.source
  return source?.type === 'linked-file' && source.issue
    ? t(`media.linked.issue.${source.issue}`)
    : ''
}

function defaultLinkedRecoveryAction(
  source: LinkedFileSourceData,
): LinkedRecoveryAction | undefined {
  if (!source.record) return
  return source.issue === 'permission' && source.permissionHandle
    ? 'authorize'
    : source.record.handleKind
}

function getLinkedRecoveryLabel(id: string) {
  const source = getMediaItem(id)?.source
  const action = source?.type === 'linked-file' ? defaultLinkedRecoveryAction(source) : undefined
  return action ? t(linkedRecoveryActions[action].label) : getLinkedIssue(id)
}

function linkedRecoveryMenu(id: string): MenuItem[] {
  const source = getMediaItem(id)?.source
  if (source?.type !== 'linked-file' || !source.record) return []
  const actions: LinkedRecoveryAction[] = ['file']
  if (source.record.handleKind === 'directory') actions.push('directory')
  if (defaultLinkedRecoveryAction(source) === 'authorize') actions.unshift('authorize')
  return actions.map((action) => ({
    label: t(linkedRecoveryActions[action].label),
    icon: linkedRecoveryActions[action].icon,
    disabled: linkedRecoveryBusy.value,
    onClick: () => void recoverLinkedFile(id, action),
  }))
}

async function recoverLinkedFile(id: string, action?: LinkedRecoveryAction) {
  const item = getMediaItem(id)
  const source = item?.source
  if (!item || source?.type !== 'linked-file' || linkedRecoveryBusy.value) return
  if (linkedImportStarting || linkedImportStop || mediaImportAbortController) {
    unifiedStore.messageWarning(t('media.linked.inProgress'))
    return
  }
  const defaultAction = defaultLinkedRecoveryAction(source)
  if (!defaultAction) {
    unifiedStore.messageWarning(t('media.linked.issue.damaged'))
    return
  }
  action ??= defaultAction
  if (action !== 'authorize' && !supportsLinkedPicker(action)) {
    unifiedStore.messageWarning(t('media.linked.unsupported'))
    return
  }
  showContextMenu.value = false
  linkedRecoveryBusy.value = true
  const session = librarySession.signal
  const stop = new AbortController()
  linkedRecoveryStop = stop
  const abortRecovery = () => stop.abort()
  session.addEventListener('abort', abortRecovery, { once: true })
  const onProgress = ({ current, total }: LinkedRecoveryProgress) => {
    if (!session.aborted && !stop.signal.aborted) {
      linkedImportProgress.value = { phase: 'processing', current, total }
    }
  }
  try {
    if (action === 'file') {
      unifiedStore.messageInfo(t('media.linked.chooseOriginal', { name: item.name }))
    }
    const results =
      action === 'authorize'
        ? await reauthorizeLinkedMedia(unifiedStore, item, stop.signal, onProgress)
        : await relinkMediaFromPicker(unifiedStore, item, action, stop.signal, onProgress)
    if (stop.signal.aborted || results.length === 0) return
    const failures = results.flatMap(({ name, issue }) =>
      issue ? [`${name} — ${t(`media.linked.issue.${issue}`)}`] : [],
    )
    const recovered = results.length - failures.length
    const message = t(
      'media.linked.recoveryReport',
      { count: recovered, failed: failures.length },
      recovered,
    )
    if (failures.length) showLinkedReport(message, failures)
    else unifiedStore.messageSuccess(message)
  } catch (error) {
    if (stop.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return
    showLinkedOperationError(error, t('media.linked.issue.recoveryFailed'))
  } finally {
    session.removeEventListener('abort', abortRecovery)
    if (linkedRecoveryStop === stop) linkedRecoveryStop = undefined
    linkedRecoveryBusy.value = false
    if (!linkedImportStop) {
      linkedImportProgress.value = undefined
      linkedImportStopping.value = false
    }
  }
}

async function triggerDirectoryImport(): Promise<void> {
  const targetDirectoryId = currentDir.value?.id
  if (!targetDirectoryId) {
    unifiedStore.messageError(t('media.selectDirectoryFirst'))
    return
  }

  if (!('showDirectoryPicker' in window)) {
    unifiedStore.messageError(t('media.directoryImportNotSupported'))
    return
  }

  try {
    const handle = await window.showDirectoryPicker()
    await importExternalRoots([{ kind: 'directory', handle }], targetDirectoryId, 'directory')
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return

    console.error('选择导入目录失败:', error)
    unifiedStore.messageError(
      t('media.directoryImportFailed', {
        error: error instanceof Error ? error.message : t('media.unknown'),
      }),
    )
  }
}

async function importExternalRoots(
  roots: ExternalImportRoot[],
  targetDirectoryId: string,
  kind: ExternalImportKind,
): Promise<void> {
  if (mediaImportAbortController) {
    unifiedStore.messageWarning(t('media.directoryImportInProgress'))
    return
  }

  const abortController = new AbortController()
  mediaImportAbortController = abortController

  try {
    const summary = await externalMediaImportService.importExternalMedia(roots, targetDirectoryId, {
      signal: abortController.signal,
      concurrency: 2,
    })
    reportMediaImportSummary(summary, kind)
  } catch (error) {
    console.error('导入素材失败:', error)
    unifiedStore.messageError(
      t('media.directoryImportFailed', {
        error: error instanceof Error ? error.message : t('media.unknown'),
      }),
    )
  } finally {
    if (mediaImportAbortController === abortController) {
      mediaImportAbortController = null
    }
  }
}

function reportMediaImportSummary(summary: DirectoryImportSummary, kind: ExternalImportKind): void {
  if (summary.cancelled) {
    unifiedStore.messageInfo(t('media.directoryImportCancelled'))
    return
  }

  if (summary.queued === 0) {
    if (summary.started === 0) {
      unifiedStore.messageWarning(
        kind === 'directory' ? t('media.directoryImportNoMedia') : t('media.allFilesProcessFailed'),
      )
    } else {
      unifiedStore.messageError(t('media.allFilesProcessFailed'))
    }
    return
  }

  if (kind === 'directory') {
    unifiedStore.messageSuccess(
      t('media.directoryImportComplete', {
        queued: summary.queued,
        skipped: summary.skipped.length,
      }),
    )
  } else {
    unifiedStore.messageSuccess(
      t('media.fileProcessComplete', {
        success: summary.queued,
        failed: summary.skipped.length,
      }),
    )
  }

  if (summary.skipped.length > 0) {
    console.warn('素材导入跳过的项目:', summary.skipped)
  }
}

// 从系统剪贴板粘贴图片
async function handlePasteFromClipboard(): Promise<void> {
  if (!currentDir.value) {
    unifiedStore.messageError(t('media.selectDirectoryFirst'))
    return
  }

  showContextMenu.value = false

  try {
    // 检查浏览器是否支持 Clipboard API
    if (!navigator.clipboard || !navigator.clipboard.read) {
      unifiedStore.messageError(t('media.pasteImportNotSupported'))
      return
    }

    // 读取剪贴板内容
    const clipboardItems = await navigator.clipboard.read()
    const imageFiles: File[] = []

    // 遍历剪贴板项目
    for (const item of clipboardItems) {
      // 查找图片类型
      const imageType = item.types.find((type) => type.startsWith('image/'))

      if (imageType) {
        // 获取图片 Blob
        const blob = await item.getType(imageType)

        // 生成文件名
        const timestamp = Date.now()
        const extension = imageType.split('/')[1] || 'png'
        const fileName = `Clipboard_Image_${timestamp}.${extension}`

        // 将 Blob 转换为 File
        const file = new File([blob], fileName, { type: imageType })
        imageFiles.push(file)
      }
    }

    // 检查是否找到图片
    if (imageFiles.length === 0) {
      unifiedStore.messageWarning(t('media.pasteImportNoImage'))
      return
    }

    // 处理图片文件
    await processFiles(imageFiles)
    unifiedStore.messageSuccess(t('media.pasteImportSuccess', { count: imageFiles.length }))
  } catch (error) {
    console.error('从剪贴板粘贴图片失败:', error)
    unifiedStore.messageError(
      t('media.pasteImportFailed', {
        error: error instanceof Error ? error.message : '未知错误',
      }),
    )
  }
}

// 添加媒体项
async function addMediaItem(
  file: File,
  targetDirectoryId: string,
  allocatedName?: string,
): Promise<void> {
  try {
    await mediaFileImportService.importFile(file, targetDirectoryId, {
      allocatedName,
      onBackgroundError: (error) =>
        console.error(t('media.fileProcessFailed', { name: file.name }), error),
    })

    console.log(t('media.fileProcessStarted', { name: file.name }))
  } catch (error) {
    console.error(t('media.fileProcessFailed', { name: file.name }), error)
    throw error
  }
}

// ==================== 取消功能 ====================

/**
 * 判断素材是否可以取消
 * 仅媒体处理链路的根任务支持取消；索引任务单独走 indexStatus，不在这里混用。
 */
function canCancel(item: DisplayItem): boolean {
  if (item.type !== 'asset') return false

  const mediaItem = getMediaItem(item.id)
  if (!mediaItem) return false

  return (
    ['pending', 'asyncprocessing', 'decoding'].includes(mediaItem.mediaStatus) &&
    Boolean(unifiedStore.findMediaProcessingTaskView(mediaItem.id))
  )
}

/**
 * 处理取消操作
 */
async function handleCancelTask(): Promise<void> {
  if (!contextMenuTarget.value || contextMenuTarget.value.type !== 'asset') return

  const mediaItem = getMediaItem(contextMenuTarget.value.id)
  if (!mediaItem) return

  showContextMenu.value = false

  const taskView = unifiedStore.findMediaProcessingTaskView(mediaItem.id)

  if (taskView) {
    try {
      const success = await unifiedStore.cancelJobTask(taskView.rootResourceId)
      if (success) {
        unifiedStore.messageSuccess(t('media.cancelSuccess', { name: mediaItem.name }))
      } else {
        unifiedStore.messageWarning(t('media.cancelFailed', { name: mediaItem.name }))
      }
    } catch (error) {
      console.error('取消媒体资源失败:', error)
      unifiedStore.messageError(t('media.cancelFailed', { name: mediaItem.name }))
    }
  } else {
    unifiedStore.messageWarning(t('media.cancelFailed', { name: mediaItem.name }))
  }
}

function canStartMediaIndexing(item: DisplayItem): boolean {
  if (item.type !== 'asset') {
    return false
  }

  const mediaItem = getMediaItem(item.id)
  return Boolean(
    mediaItem &&
      (mediaItem.mediaType === 'video' || mediaItem.mediaType === 'image') &&
      mediaItem.mediaStatus === 'ready',
  )
}

async function handleStartMediaIndexing(): Promise<void> {
  if (!contextMenuTarget.value || contextMenuTarget.value.type !== 'asset') return

  const mediaItem = getMediaItem(contextMenuTarget.value.id)
  if (!mediaItem || (mediaItem.mediaType !== 'video' && mediaItem.mediaType !== 'image')) {
    return
  }

  showContextMenu.value = false
  unifiedStore.messageSuccess(t('media.startIndexingStarted', { name: mediaItem.name }))

  try {
    await unifiedStore.ensureMediaIndexing(mediaItem.id)
    const status = mediaItem.metadata?.indexing?.indexStatus
    unifiedStore.messageSuccess(
      t(
        status === 'partial_failed'
          ? 'media.startIndexingPartialSuccess'
          : 'media.startIndexingSuccess',
        { name: mediaItem.name },
      ),
    )
  } catch (error) {
    console.error('素材索引失败:', error)
    unifiedStore.messageError(
      t('media.startIndexingFailed', {
        name: mediaItem.name,
        error: error instanceof Error ? error.message : t('media.unknown'),
      }),
    )
  }
}

function getMusicAnalysisDurationSeconds(mediaItem: UnifiedMediaItemData): number | null {
  const duration = mediaItem.runtime.bunny?.bunnyMedia?.duration
  return typeof duration === 'number' && Number.isFinite(duration) ? duration : null
}

function canStartMusicStructureAnalysis(item: DisplayItem): boolean {
  if (item.type !== 'asset') return false

  const mediaItem = getMediaItem(item.id)
  if (
    !mediaItem ||
    mediaItem.mediaStatus !== 'ready' ||
    (mediaItem.mediaType !== 'audio' && mediaItem.mediaType !== 'video')
  ) {
    return false
  }

  const duration = getMusicAnalysisDurationSeconds(mediaItem)
  return (
    duration !== null &&
    Boolean(mediaItem.runtime.bunny?.bunnyMedia?.getAudioTrackInfo()) &&
    duration >= MUSIC_ANALYSIS_MIN_DURATION_SECONDS &&
    duration <= MUSIC_ANALYSIS_MAX_DURATION_SECONDS
  )
}

function canCancelMusicStructureAnalysis(item: DisplayItem): boolean {
  if (item.type !== 'asset') return false

  const task = unifiedStore.jobTaskViews.find(
    (candidate) =>
      candidate.rootResourceId === `music-structure-analysis:${item.id}` &&
      candidate.actions.canCancel,
  )
  return Boolean(task)
}

async function handleStartMusicStructureAnalysis(): Promise<void> {
  if (!contextMenuTarget.value || contextMenuTarget.value.type !== 'asset') return

  const mediaItem = getMediaItem(contextMenuTarget.value.id)
  if (!mediaItem || !canStartMusicStructureAnalysis(contextMenuTarget.value)) return

  showContextMenu.value = false
  await analyzeMusicStructure(mediaItem.id, true)
}

async function handleCancelMusicStructureAnalysis(): Promise<void> {
  if (!contextMenuTarget.value || contextMenuTarget.value.type !== 'asset') return

  const mediaItem = getMediaItem(contextMenuTarget.value.id)
  if (!mediaItem) return

  showContextMenu.value = false
  const cancelled = await unifiedStore.cancelMusicStructureAnalysis(mediaItem.id)
  if (cancelled) {
    unifiedStore.messageSuccess(t('media.musicAnalysisCancelSuccess', { name: mediaItem.name }))
  } else {
    unifiedStore.messageWarning(t('media.musicAnalysisCancelFailed', { name: mediaItem.name }))
  }
}

// 移除资产（考虑引用计数）
function removeAssetItem(mediaId: string): void {
  if (!currentDir.value) return

  const asset = getAsset(mediaId)

  // 如果资产不存在，直接移除无效引用
  if (!asset) {
    unifiedStore.dialogWarning({
      title: t('media.deleteMedia'),
      content: t('media.deleteInvalidMedia', { id: mediaId }),
      positiveText: t('media.confirm'),
      negativeText: t('media.cancel'),
      draggable: true,
      onPositiveClick: async () => {
        try {
          const result = await unifiedStore.deleteAssetItem(mediaId, currentDir.value!.id)
          if (result.success) {
            unifiedStore.messageSuccess(t('media.invalidMediaRemoved'))
          } else {
            unifiedStore.messageError(t('media.deleteFailed'))
          }
        } catch (error) {
          console.error(`❌ 删除无效媒体失败: ${mediaId}`, error)
          unifiedStore.messageError(t('media.deleteFailed'))
        }
      },
    })
    return
  }

  const isText = isTextAsset(asset)
  const isLinked = isMediaAsset(asset) && asset.source.type === 'linked-file'
  const confirmContent = isText
    ? t('media.textFile.deleteConfirm', { name: asset.name })
    : isLinked
      ? t('media.linked.deleteConfirm', {
          name: asset.name,
          count: unifiedStore.timelineItems.filter((clip) => clip.mediaItemId === mediaId).length,
        })
      : t('media.deleteMediaSingleRef', { name: asset.name })

  unifiedStore.dialogWarning({
    title: isText ? t('media.textFile.delete') : t('media.deleteMedia'),
    content: confirmContent,
    positiveText: t('media.confirm'),
    negativeText: t('media.cancel'),
    draggable: true,
    onPositiveClick: async () => {
      try {
        const result = await unifiedStore.deleteAssetItem(mediaId, currentDir.value!.id)

        if (result.success) {
          if (isText) {
            unifiedStore.messageSuccess(t('media.textFile.deleted', { name: asset.name }))
          } else if (isLinked) {
            unifiedStore.messageSuccess(t('media.linked.deleted', { name: asset.name }))
          } else if (result.deletedFile) {
            unifiedStore.messageSuccess(t('media.mediaDeletedWithFile', { name: asset.name }))
          } else {
            unifiedStore.messageSuccess(t('media.mediaRemovedFromFolder', { name: asset.name }))
          }
        } else {
          unifiedStore.messageError(t('media.deleteFailed', { name: asset.name }))
        }
      } catch (error) {
        console.error(`❌ 删除素材失败: ${asset.name}`, error)
        unifiedStore.messageError(t('media.deleteFailed', { name: asset.name }))
      }
    },
  })
}

// 删除文件夹
async function deleteFolder(folderId: string): Promise<void> {
  const folder = getDirectory(folderId)
  if (!folder) return

  const isEmpty = unifiedStore.isDirectoryEmpty(folderId)

  unifiedStore.dialogWarning({
    title: t('media.deleteFolder'),
    content: t(isEmpty ? 'media.deleteEmptyFolderConfirm' : 'media.deleteFolderConfirm', {
      name: folder.name,
    }),
    positiveText: t('media.confirm'),
    negativeText: t('media.cancel'),
    draggable: true,
    onPositiveClick: async () => {
      try {
        if (isEmpty) {
          await unifiedStore.deleteEmptyDirectoryWithHistory(folderId)
          unifiedStore.messageSuccess(t('media.folderDeleted', { name: folder.name }))
          return
        }

        const result = await unifiedStore.deleteDirectory(folderId)

        if (result.success) {
          const message =
            result.deletedMediaIds.length > 0
              ? t('media.folderDeletedWithMedia', {
                  name: folder.name,
                  count: result.deletedMediaIds.length,
                })
              : t('media.folderDeleted', { name: folder.name })

          unifiedStore.messageSuccess(message)

          // 如果当前标签页显示的是被删除的文件夹，切换到父文件夹
          if (currentDir.value?.id === folderId) {
            const parentId = folder.parentId
            if (parentId) {
              unifiedStore.navigateToDir(parentId)
            }
          }

          // 保存项目配置（目录结构已变更）
          await unifiedStore.saveCurrentProject({ directoryChanged: true })
        } else {
          unifiedStore.messageError(
            t('media.deleteFolderFailedWithReason', { name: folder.name, error: result.error }),
          )
        }
      } catch (error) {
        unifiedStore.messageError(
          t('media.deleteFolderFailedWithReason', {
            name: folder.name,
            error: error instanceof Error ? error.message : t('media.unknown'),
          }),
        )
      }
    },
  })
}

// ==================== 剪贴板操作 ====================

// 获取选中的显示项列表
function getSelectedDisplayItems(): DisplayItem[] {
  const selectedIds = Array.from(unifiedStore.selectedLibraryAssetIds)
  return displayItems.value.filter((item) => selectedIds.includes(item.id))
}

// 剪切操作
function handleCut(): void {
  const selectedItems = getSelectedDisplayItems()
  if (selectedItems.length === 0) return
  unifiedStore.cut(selectedItems)
  showContextMenu.value = false
}

// 粘贴操作
async function handlePaste(): Promise<void> {
  if (!currentDir.value) return

  showContextMenu.value = false

  const result = await unifiedStore.pasteLibraryItemsWithHistory(currentDir.value.id)

  if (result.success) {
    unifiedStore.messageSuccess(t('media.pasteSuccess', { count: result.successCount }))
  } else {
    unifiedStore.messageError(
      t('media.pasteFailed', { error: result.errors[0]?.error || '未知错误' }),
    )
  }

  // 清空选择
  unifiedStore.clearLibraryAssetSelection()
}

// 粘贴到指定文件夹
async function handlePasteToFolder(folderId: string): Promise<void> {
  showContextMenu.value = false

  const result = await unifiedStore.pasteLibraryItemsWithHistory(folderId)

  if (result.success) {
    unifiedStore.messageSuccess(t('media.pasteSuccess', { count: result.successCount }))
  } else {
    unifiedStore.messageError(
      t('media.pasteFailed', { error: result.errors[0]?.error || '未知错误' }),
    )
  }
}

// 清空剪贴板
function handleClearClipboard(): void {
  showContextMenu.value = false
  unifiedStore.clearClipboard()
  unifiedStore.messageSuccess(t('media.clipboardCleared'))
}

// ==================== 批量删除功能 ====================

// 批量删除处理
async function handleBatchDelete(): Promise<void> {
  showContextMenu.value = false
  const selectedItems = getSelectedDisplayItems()
  if (selectedItems.length === 0) return

  const itemCount = selectedItems.length

  unifiedStore.dialogWarning({
    title: t('media.batchDelete'),
    content: t('media.batchDeleteConfirmation', { count: itemCount }),
    positiveText: t('media.confirm'),
    negativeText: t('media.cancel'),
    draggable: true,
    onPositiveClick: async () => {
      let successCount = 0
      let failedCount = 0
      let hasDirectoryDeleted = false

      // 复制选中项列表
      const itemsToDelete = [...selectedItems]

      for (const item of itemsToDelete) {
        try {
          if (item.type === 'directory') {
            // 删除文件夹
            const result = await unifiedStore.deleteDirectory(item.id)
            if (result.success) {
              successCount++
              hasDirectoryDeleted = true
            } else {
              failedCount++
              console.error(`删除文件夹失败: ${item.id}`, result.error)
            }
          } else {
            // 删除媒体项
            if (currentDir.value) {
              const result = await unifiedStore.deleteMediaItem(item.id, currentDir.value.id)
              if (result.success) {
                successCount++
              } else {
                failedCount++
                console.error(`删除媒体项失败: ${item.id}`, result.error)
              }
            } else {
              failedCount++
              console.error(`删除媒体项失败: ${item.id}`, '当前目录不存在')
            }
          }
        } catch (error) {
          console.error(`删除项目失败: ${item.id}`, error)
          failedCount++
        }
      }

      // 清空选择
      unifiedStore.clearLibraryAssetSelection()

      // 显示结果消息
      if (failedCount === 0) {
        unifiedStore.messageSuccess(t('media.deleteComplete', { success: successCount, failed: 0 }))
      } else if (successCount === 0) {
        unifiedStore.messageError(t('media.deleteComplete', { success: 0, failed: failedCount }))
      } else {
        unifiedStore.messageWarning(
          t('media.deleteComplete', { success: successCount, failed: failedCount }),
        )
      }

      // 如果有目录被删除，保存项目配置
      if (hasDirectoryDeleted) {
        await unifiedStore.saveCurrentProject({ directoryChanged: true })
      }
    },
  })
}

// ==================== AI 描述分析功能 ====================
</script>

<style scoped>
/* 媒体网格样式 */
.media-grid {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  transition: background-color var(--transition-fast);
}

.linked-media-status {
  font: inherit;
  font-size: 11px;
  border: 0;
  border-radius: 4px;
  color: var(--color-warning);
  background: transparent;
  cursor: pointer;
  white-space: nowrap;
  padding: 4px 6px;
}

.linked-media-status:hover:not(:disabled) {
  text-decoration: underline;
}

.media-grid__scroll-viewport {
  flex: 1;
  min-height: 0;
}

.media-grid__scrollbar {
  height: 100%;
}

.media-grid__selection-surface {
  position: relative;
}

.media-grid__selection-surface.is-marquee-pointer-active {
  -webkit-user-select: none;
  user-select: none;
}

.library-media-marquee-selection {
  position: absolute;
  z-index: 20;
  border: 1px solid rgba(96, 165, 250, 0.95);
  border-radius: 2px;
  background-color: rgba(96, 165, 250, 0.16);
  box-shadow: inset 0 0 0 1px rgba(191, 219, 254, 0.18);
  pointer-events: none;
}

.media-grid.drag-over {
  background-color: var(--color-bg-hover);
  border: 1px dashed var(--color-accent-primary);
}

/* 空状态样式 */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--color-text-secondary);
  text-align: center;
}

.empty-state p {
  margin: var(--spacing-sm) 0;
  font-size: var(--font-size-md);
}

.empty-state .hint {
  font-size: var(--font-size-sm);
  color: var(--color-text-muted);
}

/* 内容列表样式 - 图标视图 */
.content-list {
  display: grid;
  gap: var(--spacing-sm);
  padding: var(--spacing-sm);
}

/* 大图标视图 */
.content-list.view-large-icon {
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: var(--spacing-md);
}

.content-list.view-large-icon .content-item {
  width: 140px;
}

.content-list.view-large-icon .item-draggable-area {
  width: 120px;
  height: 120px;
}

.content-list.view-large-icon .item-name {
  max-width: 130px;
  font-size: var(--font-size-sm);
}

/* 中等图标视图（默认） */
.content-list.view-medium-icon {
  grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));
  gap: var(--spacing-sm);
}

.content-list.view-medium-icon .content-item {
  width: 100px;
}

.content-list.view-medium-icon .item-draggable-area {
  width: 80px;
  height: 80px;
}

.content-list.view-medium-icon .item-name {
  max-width: 90px;
}

/* 小图标视图 */
.content-list.view-small-icon {
  grid-template-columns: repeat(auto-fill, minmax(70px, 1fr));
  gap: var(--spacing-xs);
}

.content-list.view-small-icon .content-item {
  width: 70px;
}

.content-list.view-small-icon .item-draggable-area {
  width: 48px;
  height: 48px;
}

.content-list.view-small-icon .item-name {
  max-width: 60px;
  font-size: var(--font-size-xs);
}

.content-item {
  align-self: start;
  background-color: transparent;
  border: 1px solid transparent;
  border-radius: var(--border-radius-small);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-self: center;
  max-width: 100%;
  transition-property: background-color, border-color, opacity;
  transition-duration: var(--transition-fast);
  transition-timing-function: ease;
  position: relative;
  padding: 4px;
}

.content-item.selected {
  background-color: rgba(59, 130, 246, 0.1);
  border: 1px dashed var(--color-accent-primary);
  border-radius: var(--border-radius-small);
}

.content-item:hover:not(.selected) {
  border-color: var(--color-border-hover);
}

.item-draggable-area {
  width: 64px;
  height: 64px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 4px;
  border-radius: 8px;
  overflow: hidden;
  cursor: pointer;
  transition-property: transform;
  transition-duration: var(--transition-fast);
  transition-timing-function: ease;
  background-color: transparent;
}

.item-icon {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  overflow: hidden;
}

.directory-icon {
  background-color: transparent;
  color: var(--color-accent-primary);
  border-radius: 8px;
}

.media-icon {
  background-color: transparent;
  border-radius: 8px;
}

.item-name {
  font-size: var(--font-size-xs);
  color: var(--color-text-primary);
  text-align: center;
  width: 100%;
  max-width: 90px;
  line-height: 1.2;
  cursor: default;
  height: calc(2.4em + 4px);
  padding: 2px;
  position: relative;
}

.item-name__label {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}

.library-media-name-tooltip {
  position: fixed;
  z-index: 3000;
  width: max-content;
  max-width: min(280px, calc(100vw - 32px));
  padding: 6px 8px;
  border-radius: var(--border-radius-small);
  background-color: var(--color-bg-tertiary);
  box-shadow:
    0 2px 8px rgba(0, 0, 0, 0.3),
    0 8px 20px rgba(0, 0, 0, 0.2);
  color: var(--color-text-primary);
  line-height: 1.35;
  overflow-wrap: anywhere;
  pointer-events: none;
  transform: translateX(-50%);
}

.library-media-name-tooltip.is-above {
  transform: translate(-50%, -100%);
}

.file-name-tooltip-enter-active,
.file-name-tooltip-leave-active {
  transition-property: opacity, transform;
  transition-duration: 160ms;
  transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
}

.file-name-tooltip-enter-from,
.file-name-tooltip-leave-to {
  opacity: 0;
  transform: translate(-50%, 4px);
}

.library-media-name-tooltip.is-above.file-name-tooltip-enter-from,
.library-media-name-tooltip.is-above.file-name-tooltip-leave-to {
  transform: translate(-50%, calc(-100% + 4px));
}

/* 剪切状态样式 */
.content-item.is-cut {
  opacity: 0.5;
  position: relative;
}

.content-item.is-cut .item-draggable-area::after {
  content: '✂️';
  position: absolute;
  top: 2px;
  right: 2px;
  font-size: 12px;
  z-index: 1;
}

.content-item.is-revealed,
.list-item.is-revealed {
  animation: library-item-reveal 1.2s ease-out;
}

@keyframes library-item-reveal {
  0% {
    box-shadow: 0 0 0 0 rgba(45, 212, 191, 0.75);
  }
  100% {
    box-shadow: 0 0 0 8px rgba(45, 212, 191, 0);
  }
}

/* 文件夹拖拽目标样式 */
.content-item.drag-over-folder {
  background-color: rgba(59, 130, 246, 0.05);
}

.content-item.drag-over-folder .item-draggable-area {
  transform: scale(1.05);
}

.content-item.can-drop-folder {
  border: 1px solid #28a745;
  background-color: rgba(40, 167, 69, 0.1);
}

.content-item.cannot-drop-folder {
  border: 1px solid #dc3545;
  background-color: rgba(220, 53, 69, 0.1);
}

.content-item.can-drop-folder .directory-icon {
  color: #28a745;
  animation: pulse 1s ease-in-out infinite;
}

.content-item.cannot-drop-folder .directory-icon {
  color: #dc3545;
}

@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.6;
  }
}

/* 列表视图样式 */
.content-list-view {
  display: flex;
  flex-direction: column;
  padding: var(--spacing-sm);
  gap: 2px;
}

.list-item {
  display: grid;
  grid-template-columns: 48px 1fr 50px;
  gap: var(--spacing-md);
  align-items: center;
  padding: var(--spacing-xs) var(--spacing-sm);
  border-radius: var(--border-radius-small);
  transition-property: background-color, border-color;
  transition-duration: var(--transition-fast);
  transition-timing-function: ease;
  cursor: pointer;
  border: 1px solid transparent;
}

.list-item:hover {
  background-color: rgba(255, 255, 255, 0.05);
}

.list-item:hover:not(.selected) {
  border-color: var(--color-border-hover);
}

.list-item.selected {
  background-color: rgba(59, 130, 246, 0.1);
  border: 1px solid var(--color-accent-primary);
}

.list-item.is-cut {
  opacity: 0.5;
}

.list-item.is-cut::before {
  content: '✂️';
  position: absolute;
  left: 8px;
  font-size: 12px;
}

.list-item.drag-over-folder {
  background-color: rgba(59, 130, 246, 0.05);
}

.list-item.can-drop-folder {
  border: 1px solid #28a745;
  background-color: rgba(40, 167, 69, 0.1);
}

.list-item.cannot-drop-folder {
  border: 1px solid #dc3545;
  background-color: rgba(220, 53, 69, 0.1);
}

.list-item-icon {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  overflow: hidden;
  flex-shrink: 0;
}

.list-item-name {
  font-size: var(--font-size-base);
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: left;
}

.list-item-type {
  font-size: var(--font-size-base);
  color: var(--color-text-secondary);
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
