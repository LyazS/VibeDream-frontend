import { describe, expect, it } from 'vitest'
import { getTimelineDivisions } from '@/core/utils/timelineDivisions'

describe('shared editor and doodle timeline divisions', () => {
  const viewport = { width: 900, totalDurationFrames: 1800, zoomLevel: 1, scrollOffset: 0 }

  it.each([
    // 每帧像素、主刻度、次刻度、网格间隔、第二个标签
    [0.5, 300, 30, 300, '00:10'],
    [1, 150, 15, 150, '00:05'],
    [2, 90, 9, 60, '00:03'],
    [5, 30, 3, 1, '00:01'],
    [10, 15, 3, 1, '00:00.15f'],
    [15, 10, 2, 1, '00:00.10f'],
    [30, 5, 1, 1, '00:00.05f'],
  ] as const)(
    'uses editor tick and label spacing at %s px/frame',
    (pixels, major, minor, gridStep, label) => {
      const { marks, grid } = getTimelineDivisions({ ...viewport, zoomLevel: pixels * 2 })
      expect(marks[1]).toMatchObject({ time: minor, position: minor * pixels, label: undefined })
      expect(marks.filter((m) => m.label)[1]).toEqual({
        time: major,
        position: major * pixels,
        label,
      })
      expect(grid[1]).toEqual({
        time: gridStep,
        position: gridStep * pixels,
        isFrame: gridStep === 1,
      })
    },
  )

  it('keeps labels and per-frame lines aligned under fractional scroll without duplicate lines', () => {
    const { marks, grid, position } = getTimelineDivisions({
      ...viewport,
      zoomLevel: 20,
      scrollOffset: 256.5,
    })
    expect(position(30)).toBe(43.5)
    expect(marks.find((m) => m.time === 30)).toMatchObject({ label: '00:01.00f', position: 43.5 })
    expect(grid.filter((line) => line.time === 30)).toEqual([
      { time: 30, position: 43.5, isFrame: false },
    ])
    expect(grid.find((line) => line.time === 31)).toMatchObject({ position: 53.5, isFrame: true })
  })

  it('keeps hour labels and stops the ruler at the visible limit', () => {
    const { marks } = getTimelineDivisions({
      ...viewport,
      totalDurationFrames: 216000,
      zoomLevel: 240,
      scrollOffset: 108000,
      maxVisibleDurationFrames: 108300,
    })
    expect(marks.filter((m) => m.label).map((m) => m.label)).toEqual([
      '01:00:00',
      '01:00:05',
      '01:00:10',
    ])
  })
})
