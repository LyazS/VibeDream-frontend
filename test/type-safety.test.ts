import { describe, expect, it } from 'vitest'
import { parseAssetMetaFile } from '@/core/asset/meta'

describe('asset meta envelope', () => {
  const meta = {
    kind: 'asset',
    schemaVersion: 1,
    id: 'media_music',
    name: 'music.wav',
    parentDirectoryId: 'root',
    createdAt: '2026-10-15T00:00:00.000Z',
    updatedAt: '2026-10-15T00:00:00.000Z',
    family: 'media',
    format: 'media.wav',
    content: {
      storageKind: 'binary',
      extension: '.wav',
      mimeType: 'audio/wav',
      byteLength: 2048,
    },
    metadata: {
      mediaType: 'audio',
      source: { type: 'user-selected' },
      duration: 3600,
      info: { seconds: 120, frames: 3600, hasAudio: true },
    },
  }

  it('retains family metadata in the unified envelope', () => {
    expect(parseAssetMetaFile(meta)).toEqual(meta)
  })

  it.each([undefined, null, 0, 2, '1'])(
    'rejects unsupported schemaVersion %j without migration',
    (schemaVersion) => {
      expect(() => parseAssetMetaFile({ ...meta, schemaVersion })).toThrow()
    },
  )

  it.each([undefined, null, 1, 'wav', '.WAV', '.', '../wav', '.wav/meta', '.wav.meta'])(
    'rejects a missing or invalid content extension %j',
    (extension) => {
      expect(() =>
        parseAssetMetaFile({
          ...meta,
          content: { ...meta.content, extension },
        }),
      ).toThrow()
    },
  )

  it('preserves an empty content extension independently of the display name', () => {
    const extensionless = { ...meta, content: { ...meta.content, extension: '' } }
    expect(parseAssetMetaFile(extensionless)).toEqual(extensionless)
  })

  it('rejects an old assetKind meta instead of migrating it', () => {
    const { kind: _kind, schemaVersion: _schemaVersion, ...oldMeta } = meta
    expect(() =>
      parseAssetMetaFile({ ...oldMeta, version: '4.0.0', assetKind: 'media', ext: '.wav' }),
    ).toThrow()
  })
})
