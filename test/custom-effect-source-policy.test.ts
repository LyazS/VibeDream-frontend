import { describe, expect, it } from 'vitest'
import {
  assertAllowedAssetSource,
  isAbsoluteSource,
  isRuntimeOwnedSource,
} from '@/core/custom-effects/runtime/assetSourcePolicy'

describe('custom effect asset source policy', () => {
  it('keeps package paths and runtime-owned URLs usable', () => {
    expect(assertAllowedAssetSource('blob:https://app.local/1', 'SVG 图片', 'image')).toBe(
      'blob:https://app.local/1',
    )
    expect(assertAllowedAssetSource('data:image/png;base64,AAAA', '字体', 'font')).toBe(
      'data:image/png;base64,AAAA',
    )
    expect(assertAllowedAssetSource('assets/font.otf', '字体', 'font')).toBe('assets/font.otf')
  })

  it('rejects image sources that would be resolved against the page URL', () => {
    expect(() => assertAllowedAssetSource('assets/icon.png', 'SVG 图片', 'image')).toThrow(
      /包内图片/,
    )
    expect(() => assertAllowedAssetSource('../../api/admin/export', 'SVG 图片', 'image')).toThrow(
      /包内图片/,
    )
  })

  it.each([
    'https://cdn.example.com/font.otf',
    'http://cdn.example.com/font.otf',
    '//cdn.example.com/font.otf',
    'file:///etc/passwd',
    'javascript:alert(1)',
  ])('rejects remote font source %s', (source) => {
    expect(() => assertAllowedAssetSource(source, '字体 remote', 'font')).toThrow()
  })

  it('rejects every http(s) image source, including same-origin', () => {
    expect(() => assertAllowedAssetSource('https://app.local/x.png', 'SVG 图片', 'image')).toThrow(
      /只支持包内图片/,
    )
  })

  it('classifies absolute and runtime-owned sources', () => {
    expect(isAbsoluteSource('/assets/x.png')).toBe(true)
    expect(isAbsoluteSource('data:image/png;base64,AAAA')).toBe(true)
    expect(isAbsoluteSource('assets/x.png')).toBe(false)
    expect(isRuntimeOwnedSource('data:image/png;base64,AAAA')).toBe(true)
    expect(isRuntimeOwnedSource('blob:https://app.local/1')).toBe(true)
    expect(isRuntimeOwnedSource('https://app.local/x.png')).toBe(false)
  })
})
