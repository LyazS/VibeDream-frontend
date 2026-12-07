import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { TextFont } from '@/core/custom-effects/runtime/render-graph/text-layout'
import { fontWithGlyphIdCmap } from '@/core/custom-effects/runtime/render-graph/font-binary'

const fontData = readFileSync(new URL('../public/fonts/NotoSansSC-Regular.otf', import.meta.url))

const style = {
  size: 48,
  color: [1, 1, 1, 1] as [number, number, number, number],
  anchor: 'top-left' as const,
}

describe('custom effect text layout', () => {
  it('shapes Latin and CJK text into real glyph ids', () => {
    const font = new TextFont(fontData)
    const latin = font.layout('LightCut', style)
    const cjk = font.layout('文字字形', style)

    expect(latin.glyphs.length).toBeGreaterThan(0)
    expect(cjk.glyphs).toHaveLength(4)
    expect(latin.glyphs.every((glyph) => glyph.id > 0)).toBe(true)
    expect(cjk.glyphs.every((glyph) => glyph.id > 0)).toBe(true)
    expect(cjk.glyphs[1].x).toBeGreaterThan(cjk.glyphs[0].x)
  })
})

describe('msdf font binary guard', () => {
  it('stamps a synthetic cmap onto a real font file', () => {
    const result = fontWithGlyphIdCmap(fontData)
    expect(result.length).toBeGreaterThan(fontData.length)
  })

  it('rejects a stub that is not a standalone font', () => {
    expect(() => fontWithGlyphIdCmap(new Uint8Array([0, 1, 0, 0]))).toThrow(/standalone/)
  })

  it('rejects a table directory longer than the file', () => {
    const bytes = new Uint8Array(64)
    const view = new DataView(bytes.buffer)
    view.setUint32(0, 0x00010000)
    view.setUint16(4, 0xffff)
    expect(() => fontWithGlyphIdCmap(bytes)).toThrow(/truncated/)
  })

  it('rejects a table that points past the file end', () => {
    const bytes = new Uint8Array(fontData)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    view.setUint32(12 + 8, 0xfffffff0)
    expect(() => fontWithGlyphIdCmap(bytes)).toThrow(/past the file end/)
  })
})
