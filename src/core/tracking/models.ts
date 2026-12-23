import {
  loadOnnxModel,
  type OnnxModelLoadOptions,
  type OnnxTensorMetadataExpectation,
} from '@/core/onnx'
import { modelManifest } from '@/generated/model-manifest'
import { isTrackingTier, trackingTiers, type Tier } from './tiers'

const tensor = (
  name: string,
  ...shape: OnnxTensorMetadataExpectation['shape']
): OnnxTensorMetadataExpectation => ({ name, tensorType: 'float32', shape })
// The exported encoder reports symbolic channel counts. The decoder inputs
// retain the concrete feature sizes.
const features = [
  tensor('image_embed', 1, 256, 64, 64),
  tensor('high_res_0', 1, 32, 256, 256),
  tensor('high_res_1', 1, 64, 128, 128),
]

function trackerIO(id: Tier) {
  const { templateSize, searchSize } = trackingTiers[id]
  return {
    inputs: [
      tensor('templates', 1, 5, 6, templateSize, templateSize),
      tensor('search', 1, 6, searchSize, searchSize),
    ],
    outputs: [tensor('box', 'any', 4), tensor('score', 1, 1)],
  }
}

export function loadTrackingModel(
  modelId: Tier | 'sam2.1-hiera-tiny-encoder' | 'sam2.1-hiera-tiny-decoder',
  options: OnnxModelLoadOptions,
  backend?: 'wasm' | 'webgpu',
) {
  const { version, chunks } = modelManifest[modelId]
  const sam = !isTrackingTier(modelId)
  const io = !sam
    ? trackerIO(modelId)
    : modelId.endsWith('encoder')
      ? {
          inputs: [tensor('image', 1, 3, 1024, 1024)],
          outputs: features.map((feature) => ({
            ...feature,
            shape: [1, 'any', ...feature.shape.slice(2)] as const,
          })),
        }
      : {
          inputs: [...features, tensor('point', 1, 'any', 2), tensor('point_labels', 1, 'any')],
          outputs: [
            tensor('multimask_masks', 'any', 'any', 'any', 'any'),
            tensor('multimask_iou', 'any', 'any'),
            tensor('single_masks', 'any', 'any', 'any', 'any'),
            tensor('single_iou', 'any', 'any'),
          ],
        }
  // Metal graph fusion collapses TGTrack's size branch. SAM also needs
  // optimization disabled on WASM to avoid an invalid shape merge.
  return loadOnnxModel(
    {
      modelId,
      version,
      chunks,
      ...io,
      executionProviders: backend === 'wasm' ? ['wasm'] : ['webgpu', 'wasm'],
      graphOptimizationLevel: 'disabled',
      wasmGraphOptimizationLevel: sam ? 'disabled' : 'all',
    },
    options,
  )
}
