import { describe, expect, it } from 'vitest'
import { buildToolException } from '@/core/agent/tools/utils/result'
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
      musicAnalysis: {
        schemaVersion: 2,
        pipelineVersion: 'allinone-web-v2',
        analyzedAt: '2026-10-15T00:00:00.000Z',
        input: { durationSeconds: 120, sampleRate: 44_100 },
        bpm: 120,
        meter: 4,
        beats: [0, 0.5],
        downbeats: [0],
        beatPositions: [1, 2],
        segments: [{ start: 0, end: 120, label: 'verse' }],
        editingAnchors: [
          {
            id: 'anchor-1',
            time: 0,
            eventLabel: 'section_entry',
            roles: ['section_entry'],
            strength: 1,
          },
        ],
      },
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

describe('tool exception responses', () => {
  it.each([
    [new Error('failed'), 'failed'],
    ['failed', 'failed'],
    [null, 'null'],
  ])('serializes thrown values without requiring an Error object %#', (error, message) => {
    const result = buildToolException('update_item', error)
    expect(result.success).toBe(false)
    expect(result.error).toBe(message)
    expect(JSON.parse(result.output)).toEqual({
      tool: 'update_item',
      error: message,
      code: 'internal_error',
    })
  })

  it('preserves a domain error code and details while retaining the error string', () => {
    const details = {
      current: { itemId: 'media_take01', name: '镜头', parentDirId: 'dir_root' },
    }
    const error = Object.assign(new Error('项目状态已变化'), {
      toolCode: 'state_mismatch',
      toolDetails: details,
    })
    const result = buildToolException('rename_library_item', error)
    expect(result.success).toBe(false)
    expect(result.error).toBe('项目状态已变化')
    expect(JSON.parse(result.output)).toEqual({
      tool: 'rename_library_item',
      error: '项目状态已变化',
      code: 'state_mismatch',
      details,
    })
  })
})