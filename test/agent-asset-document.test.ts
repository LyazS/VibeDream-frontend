/** Asset Doc v1 模板：字段顺序、异常资产诊断与身份隐藏。 */

import { it, expect, vi } from 'vitest'
import { generateAssetDocument } from '@/core/agent/services/assetDocument'
import { createLibraryFixture, type LibraryFixture } from './helpers/library-fixture'

const hoisted = vi.hoisted(() => ({ store: null as unknown }))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => hoisted.store }))

let fixture: LibraryFixture = createLibraryFixture()
hoisted.store = fixture

function docOf(asset: unknown): string {
  return generateAssetDocument(asset as never).document
}

it('renders video, image and audio media fields in a stable order', () => {
  fixture = createLibraryFixture()
  hoisted.store = fixture
  const video = fixture.addMediaAsset('开场.mp4', fixture.root.id, 'video', {
    duration: 375,
    width: 3840,
    height: 2160,
  })
  const videoDoc = docOf(video)
  expect(videoDoc.indexOf('docVersion: 1')).toBeLessThan(videoDoc.indexOf('docKind: media'))
  expect(videoDoc).toContain('mediaType: video')
  expect(videoDoc).toContain('mediaStatus: ready')
  expect(videoDoc).toContain('duration: 00:00:12+15')
  expect(videoDoc).toContain('durationSeconds: 12.5')
  expect(videoDoc).toContain('sourceType: user-selected')

  const image = fixture.addMediaAsset('封面.png', fixture.root.id, 'image', {
    width: 1920,
    height: 1080,
  })
  const imageDoc = docOf(image)
  expect(imageDoc).toContain('mediaType: image')
  expect(imageDoc).toContain('width: 1920')
  expect(imageDoc).toContain('duration: null')
  expect(imageDoc).toContain('durationSeconds: null')

  const audio = fixture.addMediaAsset('配乐.mp3', fixture.root.id, 'audio', { duration: 900 })
  const audioDoc = docOf(audio)
  expect(audioDoc).toContain('mediaType: audio')
  expect(audioDoc).toContain('width: null')
  expect(audioDoc).toContain('duration: 00:00:30+00')
})

it('keeps index artifacts, URLs and asset IDs out of generated documents', () => {
  fixture = createLibraryFixture()
  hoisted.store = fixture
  const media = fixture.addMediaAsset('开场.mp4', fixture.root.id, 'video', {
    duration: 30,
    width: 10,
    height: 10,
  })
  media.metadata = {
    indexing: {
      mediaKind: 'video',
      indexStatus: 'completed',
      indexedAt: '2026-12-01T00:00:00.000Z',
      summary: { title: '城市夜景', summary: '航拍' },
      segmentSummaries: [
        { segmentIndex: 0, startTimecode: '00:00:00+00', endTimecode: '00:00:01+00' },
      ],
    },
  }
  media.source = { type: 'user-selected', url: 'https://example.com/signed.mp4' }
  const document = docOf(media)
  expect(document).not.toContain('indexStatus')
  expect(document).not.toContain('indexedAt')
  expect(document).not.toContain('segmentSummaries')
  expect(document).not.toContain('城市夜景')
  expect(document).not.toContain('https://')
  expect(document).not.toContain(media.id)
})

it('renders font and binary metadata with用途 sections', () => {
  fixture = createLibraryFixture()
  hoisted.store = fixture
  const font = fixture.addFontAsset('思源黑体.ttf', fixture.root.id, {
    fontFamily: 'Source Han Sans',
    subfamily: 'Regular',
    weight: 400,
    style: 'normal',
    unitsPerEm: 1000,
    glyphCount: 65535,
  })
  const fontDoc = docOf(font)
  expect(fontDoc).toContain('docKind: font')
  expect(fontDoc).toContain('fontFamily: Source Han Sans')
  expect(fontDoc).toContain('unitsPerEm: 1000')
  expect(fontDoc).toContain('- 字形数：65535')
  expect(fontDoc).toContain('## 用途')

  const lut = fixture.addBinaryAsset('电影感.cube', fixture.root.id, {
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    lutType: '3D',
    size: 33,
    title: 'Film Look',
  })
  const lutDoc = docOf(lut)
  expect(lutDoc).toContain('docKind: binary')
  expect(lutDoc).toContain('domainMin: [0, 0, 0]')
  expect(lutDoc).toContain('domainMax: [1, 1, 1]')
  expect(lutDoc).toContain('- 尺寸：33³')
  expect(lutDoc).toContain('- 类型：3D')
})

it('renders diagnosting documents for unsupported and invalid assets', () => {
  fixture = createLibraryFixture()
  hoisted.store = fixture
  const base = {
    name: '旧效果.bin',
    parentDirectoryId: fixture.root.id,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    family: 'legacy',
    format: 'legacy.pack',
    content: { storageKind: 'binary', extension: '.bin', byteLength: 2048 },
  }
  const unsupported = docOf({
    ...base,
    id: 'unsupported_1',
    unsupported: true,
    reason: 'family_not_registered',
    meta: {},
  })
  expect(unsupported).toContain('docKind: unsupported')
  expect(unsupported).toContain('reason: family_not_registered')
  expect(unsupported).toContain('- 原因：资产族未注册')
  expect(unsupported).toContain('## 处理建议')
  expect(unsupported).not.toContain('unsupported_1')

  const invalid = docOf({
    ...base,
    id: 'invalid_1',
    invalid: true,
    reason: 'invalid_meta',
    errorCode: 'meta_invalid',
    errorMessage: 'Meta 缺少 family',
    meta: null,
    rawMeta: null,
    contentExists: true,
  })
  expect(invalid).toContain('docKind: invalid')
  expect(invalid).toContain('errorCode: meta_invalid')
  expect(invalid).toContain('- 错误：Meta 缺少 family')
  expect(invalid).not.toContain('invalid_1')
})
