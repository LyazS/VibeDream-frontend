import { describe, expect, it } from 'vitest'
import { createDoodleHistory } from '@/core/agent/doodle/history'
import {
  contour,
  defaultBrush,
  fit,
  sample,
  TapPair,
  toImage,
  type Stroke,
} from '@/core/agent/doodle/ink'
import {
  createLayout,
  createView,
  adjustPicture,
  adjustTime,
  finalizeDoodle,
  locate,
  pictureRect,
  setPanels,
  type Row,
} from '@/core/agent/doodle/location'
import { libraryGrid, type LibrarySnapshot } from '@/core/agent/doodle/library'
import { describeDoodle } from '@/core/agent/session/modelHistory'

describe('doodle input', () => {
  it('pairs only two short taps of the same kind within the time and distance thresholds', () => {
    const pair = new TapPair()
    const p = { x: 1, y: 1 }
    expect(pair.tap('keyboard', 0, 10, p)).toBe(false)
    expect(pair.tap('pointer', 100, 110, p)).toBe(false)
    expect(pair.tap('pointer', 420, 430, { ...p, x: 8 })).toBe(true)
    expect(pair.tap('pointer', 450, 460, p)).toBe(false)
    expect(pair.tap('pointer', 500, 510, { ...p, x: 9 })).toBe(false)
    expect(pair.tap('pointer', 550, 900, p)).toBe(false)
    expect(pair.tap('keyboard', 910, 920)).toBe(false)
    expect(pair.tap('keyboard', 1231, 1240)).toBe(false)
    pair.reset()
    expect(pair.tap('keyboard', 1300, 1400)).toBe(false)
  })

  it('tapers even two-point strokes, preserves the release point and uses pen pressure over speed', () => {
    function line(interval: number, pressure?: number) {
      const stroke: Stroke = { ...defaultBrush, points: [] }
      for (const x of [10, 16]) sample(stroke, { x, y: 3 }, interval, pressure)
      const path = contour(stroke)
      expect(path[0]).toEqual({ x: 10, y: 3, radius: 0 })
      expect(path.at(-1)).toEqual({ x: 16, y: 3, radius: 0 })
      return Math.max(...path.map((p) => p.radius))
    }
    expect(line(24)).toBeGreaterThan(line(2))
    expect(line(2, 0.8)).toBeGreaterThan(line(24, 0.2))
    expect(line(2, 0.8)).toBe(line(24, 0.8))
  })

  it('shares immutable strokes across independent clear, edit, delete, undo and redo operations', () => {
    const history = createDoodleHistory()
    const first = { id: 1, text: 'first', x: 3, y: 4 }
    history.updateNote(first)
    history.updateNote({ ...first, id: 2, text: 'second' })
    history.updateNote({ ...first, text: 'edited' })
    history.updateNote(first, true)
    expect(history.nextId()).toBe(3)
    const stroke: Stroke = {
      ...defaultBrush,
      points: [
        { x: 1, y: 2, pressure: 1 },
        { x: 5, y: 6, pressure: 0.7 },
      ],
    }
    history.addStroke(stroke)
    history.clear()
    expect(history.hasContent.value).toBe(false)
    history.step(true)
    expect(history.drawing.value.strokes[0]).toBe(stroke)
    history.step(true)
    history.step(true)
    expect(history.drawing.value.notes[0]?.text).toBe('edited')
    history.step(true)
    expect(history.drawing.value.notes[0]?.text).toBe('first')
    history.step(false)
    history.updateNote({ ...first, id: 2 }, true)
    expect(history.canRedo.value).toBe(false)
    expect(history.nextId()).toBe(2)
  })
})

describe('static annotation board', () => {
  const rows: Row[] = Array.from({ length: 8 }, (_, i) => ({
    id: 't' + i,
    name: 'V' + i,
    type: 'video',
    clips: [{ id: 'clip' + i, name: 'A', start: 0, end: 300 }],
  }))
  const resolution = { width: 1920, height: 1080 }
  const withoutLibrary = { library: false, timeline: true }
  const layout = createLayout(1200, 800, resolution, rows, 20, 600, 600, withoutLibrary)
  const { preview, timeline, header, ruler, rowHeight } = layout
  const mid = { x: preview.x + preview.width / 2, y: preview.y + preview.height / 2 }

  it('uses the full height behind both floating controls, even with overflowing tracks', () => {
    expect(preview.x).toBe(timeline.x)
    expect(preview.width).toBe(timeline.width)
    expect(preview.y).toBeCloseTo(12)
    expect(timeline.y + timeline.height).toBeCloseTo(layout.height - 12)
    expect(timeline.y - preview.y - preview.height).toBeCloseTo(16)
    expect(timeline.height).toBeCloseTo(layout.height * 0.29)
  })

  it('maps fractions of a track to the compact row height and clamps to the scrollable range', () => {
    const compact = createLayout(960, 540, resolution, rows, 20, 600)
    const view = createView(compact, 1, 0, 1000, 2.5)
    expect(view.time.top).toBe(2.5 * compact.rowHeight)
    const bottom = createView(compact, 1, 0, 1000, rows.length)
    adjustTime(compact, view, mid, 0, 1000, 1)
    expect(bottom.time.top).toBe(view.time.top)
    expect(bottom.time.top + compact.timeline.height).toBeCloseTo(
      compact.ruler + rows.length * compact.rowHeight + 6,
    )
    const short = createLayout(960, 540, resolution, rows.slice(0, 2), 20, 600)
    expect(createView(short, 1, 0, 1000, 1.5).time.top).toBe(0)
  })

  it.each([
    [1080, 1920],
    [1920, 1080],
    [2520, 1080],
  ])(
    'fits a %s × %s frame and excludes letterboxing from the project pixel bounds',
    (width, height) => {
      const board = createLayout(1200, 800, { width, height }, rows, 20, 600, 600, withoutLibrary)
      expect(board.preview).toEqual(preview)
      const view = createView(board, 1, 0, 1000)
      const initial = pictureRect(board, view)
      expect(initial.width / initial.height).toBeCloseTo(width / height)
      expect(finalizeDoodle(board, view, []).canvas.visible).toEqual([0, 0, width, height])
      expect(initial.x * 2 + initial.width).toBeCloseTo(preview.width)
      expect(initial.y * 2 + initial.height).toBeCloseTo(preview.height)
      const edge = initial.x > 1 ? { ...mid, x: preview.x + 8 } : { ...mid, y: preview.y + 8 }
      expect(locate(board, view, edge)).toBeUndefined()
      expect(locate(board, view, mid)?.region).toBe('picture')
      adjustPicture(board, view, mid, 0, 0, 4)
      expect(locate(board, view, edge)?.region).toBe('picture')
      adjustPicture(board, view, mid, 99999, 99999, 1)
      const moved = pictureRect(board, view)
      expect(moved.x + moved.width).toBeCloseTo(preview.width)
      expect(moved.y + moved.height).toBeCloseTo(preview.height)
      const bounds = finalizeDoodle(board, view, []).canvas.visible
      expect(bounds.every(Number.isInteger)).toBe(true)
      expect(bounds.slice(2)).toEqual([width, height])
      adjustPicture(board, view, edge, 0, 0, 0.1)
      expect(pictureRect(board, view)).toEqual(initial)
    },
  )

  it('preserves the editor range beyond the last clip and the scale while panning at maximum zoom', () => {
    const long = createLayout(1200, 800, resolution, rows, 20, 1800, 7200)
    const view = createView(long, 0.5, 500, 1000)
    expect(view.time).toMatchObject({ start: 1800, span: 3600 })
    adjustTime(long, view, mid, 0, 0, 500)
    expect(view.time.span).toBe(18)
    adjustTime(long, view, mid, 200, 0, 1)
    expect(view.time.span).toBe(18)
    adjustTime(long, view, mid, 0, 0, 0.001)
    expect(view.time).toMatchObject({ start: 0, span: 7200 })
  })

  it('leaves the paper fixed when the viewport is resized or the underlying picture is moved', () => {
    const view = createView(layout, 1, 0, 1000)
    const note = { ...mid, text: 'a', id: 3 }
    expect(toImage({ x: mid.x / 2, y: mid.y / 2 + 100 }, fit(layout, 600, 600))).toEqual(mid)
    const original = finalizeDoodle(layout, view, [note])
    adjustPicture(layout, view, mid, 0, 0, 2)
    adjustPicture(layout, view, mid, layout.fittedPicture.width / 4, 0, 1)
    const result = finalizeDoodle(layout, view, [note])
    expect(result.annotations).toEqual([{ number: 3, text: 'a' }])
    expect(result.annotations).toEqual(original.annotations)
    expect(original.canvas.visible).toEqual([0, 0, 1920, 1080])
    // 面板比原画幅宽，放大两倍后横向仍可见 1154 px，中心移至原画布 x=1200。
    expect(result.canvas.visible).toEqual([623, 270, 1777, 810])
    expect(result.frame).toBe(20)
    expect(result).not.toHaveProperty('strokes')
    expect(finalizeDoodle(layout, view, []).annotations).toEqual([])
  })

  it('matches the visible panels, asset order and frozen names in the Markdown', () => {
    const board = createLayout(1200, 800, resolution, rows, 20, 600)
    const view = createView(board, 2, 140, 1000)
    const library: LibrarySnapshot = {
      mode: 'medium-icon',
      path: '/球赛/',
      first: 0,
      fraction: 0,
      bottom: false,
      items: Array.from({ length: 50 }, (_, i) => ({
        name: '镜头' + i,
        thumbnail: 'blob:private',
      })),
    }
    const note = { x: 120, y: 100, text: '用这个', id: 2 }
    library.items[2]!.selected = true
    library.items[3]!.directory = true
    expect(locate(board, view, note)?.region).toBe('library')
    view.libraryTop = 126
    const data = finalizeDoodle(board, view, [note], library)
    library.items[2]!.name = '改名'
    expect(data.library?.items[0]).toEqual({ name: '镜头2', selected: true })
    expect(data.library?.items[1]).toEqual({ name: '镜头3', directory: true })
    expect(JSON.stringify(data)).not.toContain('blob:')
    const text = describeDoodle(data, 'attached')
    expect(text).toContain('上图为用户在资产库、画面和时间轴上的涂鸦')
    expect(text).toContain('资产库目录：`/球赛/`')
    expect(text).toContain('  - `镜头2`（已选中）\n  - `镜头3/`\n')
    expect(text).not.toContain('镜头49')
    expect(text.indexOf('镜头3/')).toBeLessThan(text.indexOf('## 标记注释'))
    const time = { ...view.time }
    const { width, height } = board.preview
    setPanels(board, view, { library: true, timeline: false })
    expect(board.preview.height).toBeGreaterThan(height)
    expect(board.preview.width).toBe(width)
    const assetsOnly = finalizeDoodle(board, view, [note], library)
    expect(assetsOnly.timeline).toBeNull()
    const assetsText = describeDoodle(assetsOnly, 'attached')
    expect(assetsText).toContain('上图为用户在资产库和画面上的涂鸦')
    expect(assetsText).not.toMatch(/时间轴|选中片段/)
    setPanels(board, view, { library: false, timeline: false })
    expect(board.preview.width).toBe(board.timeline.width)
    expect(board.preview.height).toBe(board.height - 24)
    expect(locate(board, view, note)?.region).not.toBe('library')
    const picture = finalizeDoodle(board, view, [note], library)
    expect(picture).not.toHaveProperty('library')
    expect(picture.annotations).toEqual(data.annotations)
    const pictureText = describeDoodle(picture, 'attached')
    expect(pictureText).toContain('上图为用户在画面上的涂鸦')
    expect(pictureText).not.toMatch(/资产|时间轴|选中片段|镜头/)
    setPanels(board, view, { library: false, timeline: true })
    const timelineText = describeDoodle(finalizeDoodle(board, view, [note], library), 'attached')
    expect(timelineText).toContain('上图为用户在画面和时间轴上的涂鸦')
    expect(timelineText).toContain('时间轴可视范围')
    expect(timelineText).not.toMatch(/资产|镜头/)
    setPanels(board, view, { library: true, timeline: true })
    expect(view.time).toEqual(time)
    expect(view.libraryTop).toBe(126)
  })

  it('keeps backticks inside doodle paths and selection labels outside them', () => {
    const view = createView(layout, 1, 0, 1000)
    const data = finalizeDoodle(layout, view, [])
    const library = {
      path: '/比`赛/',
      items: [
        { name: '片``段.mp4', selected: true },
        { name: '备`选', directory: true },
      ],
    }
    const text = describeDoodle({ ...data, library }, 'attached')
    expect(text).toContain('- 资产库目录：`` /比`赛/ ``')
    expect(text).toContain('  - ``` 片``段.mp4 ```（已选中）\n  - `` 备`选/ ``')
    expect(text).not.toContain('标记注释')
  })

  it.each(['list', 'small-icon', 'medium-icon', 'large-icon'] as const)(
    'aligns the %s library with its first visible item, fractional row and end',
    (mode) => {
      const library: LibrarySnapshot = {
        mode,
        path: '/',
        first: 19,
        fraction: 0.5,
        bottom: false,
        items: Array.from({ length: 73 }, (_, i) => ({ name: String(i) })),
      }
      const box = { x: 0, y: 0, width: 340, height: 290 }
      const grid = libraryGrid(library, box)
      const visible = grid.visible(grid.initial)
      expect(visible.map(({ item }) => item.name)).toContain('19')
      expect(visible[0]!.y).toBeLessThan(grid.header)
      expect(
        visible.every((cell) => cell.y + cell.height > grid.header && cell.y < box.height),
      ).toBe(true)
      const end = libraryGrid({ ...library, bottom: true }, box)
      expect(end.visible(end.initial).at(-1)?.item.name).toBe('72')
      expect(end.visible(end.initial + 500)).toEqual(end.visible(end.initial))
    },
  )

  it('freezes the final time range and selected clip names without per-marker targets', () => {
    const selected = { id: 'selected', name: '淡出', selected: true, start: 0, end: 10 }
    const board = createLayout(
      1200,
      800,
      resolution,
      [
        { ...rows[0]!, clips: [selected, ...rows[0]!.clips] },
        { ...rows[1]!, clips: [{ ...selected, id: 'other', name: '街景.mp4' }] },
      ],
      375,
      600,
    )
    const view = createView(board, 2, 100, 1000)
    view.time.start = 12.25
    view.time.span = 135.5
    const snapshot = finalizeDoodle(board, view, [])
    selected.name = '更名'
    selected.selected = false
    adjustTime(board, view, mid, 100, 0, 3)
    expect(snapshot.timeline).toEqual({ start: 12, end: 148 })
    expect(snapshot.selectedClips).toEqual([
      { id: 'selected', name: '淡出' },
      { id: 'other', name: '街景.mp4' },
    ])
  })

  it('updates the local position hint after pan, anchored zoom and vertical scroll', () => {
    const view = createView(layout, 2, 100, 1000)
    const width = timeline.width - header
    const anchor = { x: timeline.x + header + width / 2, y: timeline.y + ruler + rowHeight / 2 }
    expect(locate(layout, view, anchor)).toMatchObject({
      frame: 180,
      trackId: 't0',
    })
    adjustTime(layout, view, anchor, 0, 0, 2)
    expect(locate(layout, view, anchor)).toMatchObject({ frame: 180, trackId: 't0' })
    adjustTime(layout, view, anchor, width / 2, rowHeight * 2, 1)
    expect(locate(layout, view, anchor)).toMatchObject({
      frame: 255,
      trackId: 't2',
    })
    expect(locate(layout, view, { ...anchor, y: timeline.y + 5 })).toMatchObject({
      frame: 255,
      trackId: undefined,
    })
    expect(locate(layout, view, { x: 0, y: 0 })).toBeUndefined()
    expect(locate(layout, view, mid)?.region).toBe('picture')
    adjustTime(layout, view, anchor, 99999, 99999, 1)
    expect(view.time.start + view.time.span).toBe(600)
    expect(locate(layout, view, anchor)?.region).toBe('timeline')
  })
})
