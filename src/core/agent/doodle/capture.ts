import type { useUnifiedStore } from '@/core/unifiedStore'
import { shallowReactive } from 'vue'
import { CUSTOM_EFFECT_DIRECTORY_TYPE } from '@/core/custom-effects/types'
import { isMediaAsset, isTextAsset } from '@/core/asset/types'
import type { TextFileExtension } from '@/core/text-assets/textFileDefinitions'
import { buildCanonicalDirectoryPath } from '@/core/directory/directoryPath'
import { RENDERER_FPS } from '@/core/mediabunny/constant'
import { buildClipSelectionId } from '@/core/types/timelineSelection'
import { AGENT_MAX_IMAGE_EDGE, DOODLE_BACKGROUND } from '../constants/visual'
import {
  createLayout,
  createView,
  type Clip,
  type Layout,
  type Row,
  type Rect,
  type PanelVisibility,
} from './location'
import { libraryGrid, type LibrarySnapshot } from './library'

type Store = ReturnType<typeof useUnifiedStore>

/** 复用 TextAssetThumbnail 的 SVG 和样式，每种后缀只在进入涂鸦时绘制一次。 */
function snapshotTextThumbnail(card: HTMLElement, scale: number) {
  const tile = card.querySelector<HTMLElement>('.text-asset-thumbnail')
  const svg = tile?.querySelector('svg')
  const badge = tile?.querySelector<HTMLElement>('.text-asset-badge')
  if (!tile || !svg || !badge) return
  const box = tile.getBoundingClientRect()
  const view = svg.viewBox.baseVal
  if (!box.width || !box.height || !view.width || !view.height) return

  const canvas = document.createElement('canvas')
  sizeCanvas(canvas, box, scale)
  const ctx = canvas.getContext('2d')!
  ctx.scale(canvas.width / box.width, canvas.height / box.height)
  const background = getComputedStyle(tile)
  ctx.fillStyle = background.backgroundColor
  ctx.beginPath()
  ctx.roundRect(0, 0, box.width, box.height, parseFloat(background.borderRadius))
  ctx.fill()

  const icon = svg.getBoundingClientRect()
  ctx.save()
  ctx.translate(icon.left - box.left, icon.top - box.top)
  ctx.scale(icon.width / view.width, icon.height / view.height)
  ctx.translate(-view.x, -view.y)
  for (const path of svg.querySelectorAll('path')) {
    ctx.fillStyle = getComputedStyle(path).fill
    ctx.fill(new Path2D(path.getAttribute('d') ?? ''))
  }
  ctx.restore()

  const style = getComputedStyle(badge)
  const { left, top, width, height } = badge.getBoundingClientRect()
  const x = left - box.left
  const y = top - box.top
  ctx.fillStyle = style.backgroundColor
  ctx.beginPath()
  ctx.roundRect(x, y, width, height, parseFloat(style.borderRadius))
  ctx.fill()
  ctx.fillStyle = style.color
  ctx.font = style.fontSize + ' ' + style.fontFamily
  ctx.letterSpacing = style.letterSpacing
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(badge.textContent ?? '', x + width / 2, y + height / 2)
  return canvas
}

/** 图标和列表共用 data-library-item-id，直接沿用当前目录的显示顺序和首个可见项。 */
function snapshotLibrary(store: Store, editor: HTMLElement, scale: number): LibrarySnapshot {
  const viewport = editor.querySelector<HTMLElement>(
    '.media-grid__scroll-viewport .n-scrollbar-container',
  )
  const cards = Array.from(viewport?.querySelectorAll<HTMLElement>('[data-library-item-id]') ?? [])
  const top = viewport?.getBoundingClientRect().top ?? 0
  const first = Math.max(
    0,
    cards.findIndex((card) => card.getBoundingClientRect().bottom > top),
  )
  const anchor = cards[first]?.getBoundingClientRect()
  const selected = new Set(store.selectedLibraryAssetIds)
  const dir = store.currentDir
  const textThumbnails = new Map<TextFileExtension, HTMLCanvasElement>()
  return {
    path: (dir && buildCanonicalDirectoryPath(dir.id, store.directories)) || '/',
    mode: store.viewMode,
    items: cards.map((card) => {
      const id = card.dataset.libraryItemId!
      const directory = !card.dataset.libraryAssetId
      const folder = directory ? store.getDirectory(id) : undefined
      const asset = directory ? undefined : store.getAsset(id)
      const media = isMediaAsset(asset) ? asset : undefined
      const text = isTextAsset(asset) ? asset : undefined
      if (text && !textThumbnails.has(text.ext)) {
        const thumbnail = snapshotTextThumbnail(card, scale)
        if (thumbnail) textThumbnails.set(text.ext, thumbnail)
      }
      return {
        directory,
        selected: selected.has(id),
        name: folder?.name ?? asset?.name ?? '',
        effect: folder?.type === CUSTOM_EFFECT_DIRECTORY_TYPE,
        thumbnail: text ? textThumbnails.get(text.ext) : media?.runtime.bunny?.thumbnailUrl,
        audio: media?.mediaType === 'audio',
        badge:
          directory || text
            ? undefined
            : card.querySelector('.duration-badge, .generic-asset-badge')?.textContent?.trim(),
      }
    }),
    first,
    fraction: anchor?.height && viewport?.scrollTop ? (top - anchor.top) / anchor.height : 0,
    bottom:
      !!viewport &&
      viewport.scrollTop > 0 &&
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 1,
  }
}

/** 一次性读取时间轴和缓存。涂鸦只平移自己的视口，不参与播放、解码和工程历史。 */
export function snapshotBoard(store: Store, editor: HTMLElement, panels: PanelVisibility) {
  const clips = new Map<string, Clip[]>()
  const mediaClips = new Map<string, { clip: Clip; start: number; end: number }>()
  for (const track of store.tracks) clips.set(track.id, [])
  for (const item of store.timelineItems) {
    const media = store.getMediaItem(item.mediaItemId)
    const source = media?.runtime.bunny
    const { timelineStartTime, timelineEndTime, clipStartTime, clipEndTime } = item.timeRange
    const clip: Clip = {
      id: item.id,
      name: media?.name ?? '',
      start: timelineStartTime,
      end: timelineEndTime,
      selected: store.isTimelineSelectionSelected(buildClipSelectionId(item.id)),
    }
    if (item.mediaType === 'audio') {
      const levels = source?.waveformLOD?.levels
      const wave = levels?.get(4) ?? levels?.values().next().value
      if (wave)
        clip.audio = { wave, start: clipStartTime / RENDERER_FPS, end: clipEndTime / RENDERER_FPS }
    } else {
      if (source?.thumbnailUrl) clip.thumbnails = [{ fraction: 0, url: source.thumbnailUrl }]
      mediaClips.set(item.id, { clip, start: clipStartTime, end: clipEndTime })
    }
    clips.get(item.trackId)?.push(clip)
  }
  for (const thumbnail of store.cachedThumbnails()) {
    const entry = mediaClips.get(thumbnail.timelineItemId)
    if (!entry) continue
    const { clip } = entry
    const { clipStartTime, clipEndTime, framePosition, blobUrl } = thumbnail
    if (clipEndTime && (clipStartTime !== entry.start || clipEndTime !== entry.end)) continue
    const fraction = (framePosition - clipStartTime) / Math.max(1, clipEndTime - clipStartTime)
    clip.thumbnails ??= []
    clip.thumbnails.push({ fraction, url: blobUrl })
  }
  for (const { clip } of mediaClips.values())
    clip.thumbnails?.sort((a, b) => a.fraction - b.fraction)
  for (const item of store.customEffectItems) {
    clips.get(item.trackId)?.push({
      id: item.id,
      name: store.getDirectory(item.effectDirectoryId)?.name ?? item.effectDirectoryId,
      start: item.timeRange.timelineStartTime,
      end: item.timeRange.timelineEndTime,
      selected: store.isTimelineSelectionSelected(buildClipSelectionId(item.id)),
    })
  }
  const viewport = editor.querySelector('.timeline-scroll-viewport')?.getBoundingClientRect()
  const body = editor.querySelector('.timeline-body')?.getBoundingClientRect()
  let remaining = viewport && body ? viewport.top - body.top : 0
  const atBottom = viewport && body && remaining > 0 && body.bottom <= viewport.bottom + 1
  // 轨道高度不同，且涂鸦跳过空轨。按已滚过的非空行数（含行内比例）对齐。
  let rowOffset = 0
  const rows: Row[] = []
  for (const { id, name, type, height } of [...store.tracks].reverse()) {
    const items = clips.get(id)!
    if (items.length) {
      rows.push({ id, name, type, clips: items })
      if (remaining > 0) rowOffset += Math.min(1, remaining / height)
    }
    remaining -= height
  }
  const { width, height } = store.videoResolution
  const layout = shallowReactive(
    createLayout(
      innerWidth,
      innerHeight,
      { width, height },
      rows,
      store.currentFrame,
      Math.max(1, store.totalDurationFrames),
      Math.max(1, store.maxVisibleDurationFrames),
      panels,
    ),
  )
  const view = createView(
    layout,
    store.zoomLevel,
    store.scrollOffset,
    store.TimelineContentWidth,
    atBottom ? rows.length : rowOffset,
  )
  const scale = Math.min(
    Math.max(devicePixelRatio, 1),
    AGENT_MAX_IMAGE_EDGE / Math.max(layout.width, layout.height),
  )
  const library = snapshotLibrary(store, editor, scale)
  view.libraryTop = libraryGrid(library, layout.library).initial
  return { layout, view, scale, library, userId: store.currentUser!.id }
}

export type Board = ReturnType<typeof snapshotBoard>

export function sizeCanvas(
  canvas: HTMLCanvasElement,
  size: { width: number; height: number },
  scale: number,
) {
  canvas.width = Math.max(1, Math.round(size.width * scale))
  canvas.height = Math.max(1, Math.round(size.height * scale))
}

/** 只合成当前展开的面板和已确认墨迹。原编辑器、工具栏、光标、注释框均不参与。 */
export function composeImage(
  layout: Layout,
  preview: HTMLCanvasElement,
  library: HTMLCanvasElement,
  timeline: HTMLCanvasElement,
  paper: HTMLCanvasElement,
) {
  const canvas = document.createElement('canvas')
  canvas.width = paper.width
  canvas.height = paper.height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = DOODLE_BACKGROUND
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.save()
  ctx.scale(canvas.width / layout.width, canvas.height / layout.height)
  function drawPanel(source: HTMLCanvasElement, box: Rect, radius = 0) {
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(box.x, box.y, box.width, box.height, radius)
    ctx.clip()
    ctx.drawImage(source, box.x, box.y, box.width, box.height)
    ctx.restore()
  }
  drawPanel(preview, layout.preview)
  if (layout.panels.library) drawPanel(library, layout.library, 10)
  if (layout.panels.timeline) drawPanel(timeline, layout.timeline, 10)
  ctx.restore()
  ctx.drawImage(paper, 0, 0)
  return new Promise<File>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) return reject(Error('Failed to compose doodle'))
      resolve(new File([blob], 'LightCut-Doodle.png', { type: blob.type }))
    })
  })
}
