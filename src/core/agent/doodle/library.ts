import type { ViewMode } from '@/core/directory/types'
import type { DoodleData } from '../types'
import type { Rect } from './location'

type LibraryData = NonNullable<DoodleData['library']>

export type LibraryItem = LibraryData['items'][number] & {
  thumbnail?: string | HTMLCanvasElement
  badge?: string
  audio?: boolean
  effect?: boolean
}

export interface LibrarySnapshot {
  path: string
  items: LibraryItem[]
  mode: ViewMode
  first: number
  fraction: number
  bottom: boolean
}

const sizes = {
  'large-icon': { width: 140, icon: 120, gap: 12 },
  'medium-icon': { width: 100, icon: 80, gap: 8 },
  'small-icon': { width: 70, icon: 48, gap: 4 },
  list: { width: 0, icon: 32, gap: 2 },
}

/** 共用同一份格子边界，确保附件说明与画面中露出的素材严格对应。 */
export function libraryGrid(library: LibrarySnapshot, box: Rect) {
  const { mode, items } = library
  const list = mode === 'list'
  const { width, icon, gap } = sizes[mode]
  const padding = 8
  const header = 32
  const area = Math.max(1, box.width - 2 * padding)
  const columns = list ? 1 : Math.max(1, Math.floor((area + gap) / (width + gap)))
  const stride = (area + gap) / columns
  const cardWidth = list ? area : Math.min(width, area)
  const cardHeight = list ? 42 : icon + 38
  const step = cardHeight + gap
  const height = Math.max(0, Math.ceil(items.length / columns) * step - gap) + 2 * padding
  const maxTop = Math.max(0, height + header - box.height)
  const firstRow = Math.floor(library.first / columns)
  // 首行顶部也有内边距。滚动后只保留卡片本身被裁掉的比例，避免漏出上一排。
  const offset = firstRow * step + padding + library.fraction * cardHeight
  const scrolled = library.first > 0 || library.fraction !== 0
  const initial = library.bottom ? maxTop : scrolled ? Math.max(0, Math.min(maxTop, offset)) : 0

  function visible(offset: number) {
    const top = Math.min(maxTop, Math.max(0, offset))
    const cells = []
    const first = Math.max(0, Math.floor((top - padding) / step) * columns)
    for (let i = first; i < items.length; i++) {
      const y = header + padding + Math.floor(i / columns) * step - top
      if (y >= box.height) break
      if (y + cardHeight <= header) continue
      const x = padding + (i % columns) * stride + (stride - gap - cardWidth) / 2
      cells.push({ item: items[i]!, x, y, width: cardWidth, height: cardHeight })
    }
    return cells
  }
  return { list, header, icon, initial, maxTop, visible }
}

export function visibleLibrary(library: LibrarySnapshot, box: Rect, top: number): LibraryData {
  return {
    path: library.path,
    items: libraryGrid(library, box)
      .visible(top)
      .map(({ item }) => ({
        name: item.name,
        ...(item.directory && { directory: true }),
        ...(item.selected && { selected: true }),
      })),
  }
}
