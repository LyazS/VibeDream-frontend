import { expect, it, vi } from 'vitest'
import { modelManifest } from '@/generated/model-manifest'
import { loadBeatThisRunner } from '@/core/agent/ptc/ai/beatthis/modelRunner'
import { loadTransNetV2Runner } from '@/core/agent/ptc/ai/scenes/transnetv2/modelRunner'
import { loadTrackingModel } from '@/core/agent/ptc/ai/tracking/models'
import {
  loadDemucsRunner,
  MUSIC_ANALYSIS_HARMONIX_MODEL_IDS,
  runHarmonixFold,
} from '@/core/agent/ptc/ai/music-analysis/modelRunner'
import type { OnnxModelConfig } from '@/core/agent/ptc/ai/onnx'

const { load } = vi.hoisted(() => ({ load: vi.fn<(config: OnnxModelConfig) => Promise<never>>() }))
vi.mock('onnxruntime-web/webgpu', () => ({}))
vi.mock('@/core/agent/ptc/ai/onnx', () => ({ loadOnnxModel: load }))

it('passes the version, full digest and chunks of every inference model to the loader together', async () => {
  const stop = Error('stop before session initialization')
  load.mockRejectedValue(stop)
  const tracking = [
    'sam2.1-hiera-tiny-encoder',
    'sam2.1-hiera-tiny-decoder',
    'tgtrack-s224',
    'tgtrack-b384',
  ] as const
  const jobs = [
    loadBeatThisRunner(),
    loadTransNetV2Runner(),
    loadDemucsRunner(),
    ...MUSIC_ANALYSIS_HARMONIX_MODEL_IDS.map((id) => runHarmonixFold(id, new Float32Array(1), 1)),
    ...tracking.map((id) => loadTrackingModel(id, {})),
  ]
  await Promise.all(jobs.map((job) => expect(job).rejects.toBe(stop)))
  expect(new Set(load.mock.calls.map(([config]) => config.modelId))).toEqual(
    new Set([
      'beat_this_small0',
      'transnetv2',
      'htdemucs-core',
      ...MUSIC_ANALYSIS_HARMONIX_MODEL_IDS,
      ...tracking,
    ]),
  )
  for (const [config] of load.mock.calls) {
    const entry = modelManifest[config.modelId as keyof typeof modelManifest]
    expect(config.version).toBe(entry.version)
    expect(config.sha256).toBe(entry.sha256)
    expect(config.chunks).toEqual(entry.chunks)
  }
})
