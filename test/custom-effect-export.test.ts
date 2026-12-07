import { describe, expect, it } from 'vitest'
import { calculateExportTotalFrames } from '@/core/utils/exportDuration'
import { RENDERER_FPS } from '@/core/mediabunny/constant'

function range(start: number, end: number) {
  return {
    timeRange: {
      timelineStartTime: start,
      timelineEndTime: end,
    },
  }
}

describe('calculateExportTotalFrames', () => {
  it('uses the later custom effect end', () => {
    expect(calculateExportTotalFrames([range(0, 30)], [range(30, 90)], RENDERER_FPS)).toBe(90)
  })

  it('exports an effect-only timeline', () => {
    expect(calculateExportTotalFrames([], [range(0, 90)], RENDERER_FPS)).toBe(90)
  })

  it('keeps the media duration when effects end earlier', () => {
    expect(calculateExportTotalFrames([range(0, 90)], [range(0, 30)], RENDERER_FPS)).toBe(90)
  })

  it('converts timeline frames to the target frame rate', () => {
    expect(calculateExportTotalFrames([], [range(0, 90)], 60)).toBe(180)
  })

  it('returns zero when there is no visual content', () => {
    expect(calculateExportTotalFrames([], [], RENDERER_FPS)).toBe(0)
  })
})
