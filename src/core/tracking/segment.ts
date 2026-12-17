import * as ort from 'onnxruntime-web/webgpu'
import type { OnnxModelRunner } from '@/core/onnx'
import type { Box } from './track'
const SIDE = 1024
const PLANE = SIDE * SIDE
const MASK_SIDE = 256
const MASK_PLANE = MASK_SIDE * MASK_SIDE
const IMAGE_MEAN = [0.485, 0.456, 0.406]
const IMAGE_STD = [0.229, 0.224, 0.225]

export type Sam2PromptPoint = { x: number; y: number; label: 0 | 1 }

function resizeAxis(inSize: number) {
  const lower = new Int32Array(SIDE)
  const upper = new Int32Array(SIDE)
  const weight = new Float32Array(SIDE)
  const scale = inSize / SIDE
  for (let out = 0; out < SIDE; out++) {
    // F.interpolate(..., mode="bilinear", align_corners=False) source index.
    // SAM2Transforms uses torchvision Resize(1024,1024) on a float tensor.
    let source = (out + 0.5) * scale - 0.5
    if (source < 0) source = 0
    if (source > inSize - 1) source = inSize - 1
    const lo = Math.floor(source)
    lower[out] = lo
    upper[out] = Math.min(inSize - 1, lo + 1)
    weight[out] = source - lo
  }
  return { lower, upper, weight }
}

/**
 * Match SAM2Transforms (torchvision Resize 1024x1024 + ImageNet normalise)
 * exactly for the usual upsampling case. SAM stretches to a square; it does
 * not letterbox. A manual bilinear resize avoids Chrome's canvas smoothing
 * differences: even a 0.004 mean input change flipped SAM's selected mask for
 * some ambiguous clicks, while this matches torchvision to ~1e-6.
 */
export function prepareSamInput(frame: ImageData): Float32Array {
  const xAxis = resizeAxis(frame.width)
  const yAxis = resizeAxis(frame.height)
  const input = new Float32Array(3 * PLANE)
  for (let y = 0; y < SIDE; y++) {
    const y0 = yAxis.lower[y]
    const y1 = yAxis.upper[y]
    const wy = yAxis.weight[y]
    for (let x = 0; x < SIDE; x++) {
      const x0 = xAxis.lower[x]
      const x1 = xAxis.upper[x]
      const wx = xAxis.weight[x]
      const i00 = (y0 * frame.width + x0) * 4
      const i01 = (y0 * frame.width + x1) * 4
      const i10 = (y1 * frame.width + x0) * 4
      const i11 = (y1 * frame.width + x1) * 4
      const w00 = (1 - wy) * (1 - wx)
      const w01 = (1 - wy) * wx
      const w10 = wy * (1 - wx)
      const w11 = wy * wx
      const out = y * SIDE + x
      for (let c = 0; c < 3; c++) {
        const value =
          frame.data[i00 + c] * w00 +
          frame.data[i01 + c] * w01 +
          frame.data[i10 + c] * w10 +
          frame.data[i11 + c] * w11
        input[c * PLANE + out] = (value / 255 - IMAGE_MEAN[c]) / IMAGE_STD[c]
      }
    }
  }
  return input
}

/**
 * Threshold the bilinear-upsampled best logits mask (align_corners=False, the
 * torchvision/SAM2 postprocess_masks path) and return area + bbox.
 */
function thresholdUpsampledMaskBox(
  logits: Float32Array,
  offset: number,
  width: number,
  height: number,
) {
  const overlay = new ImageData(width, height)
  const scaleX = MASK_SIDE / width
  const scaleY = MASK_SIDE / height
  let x1 = width
  let y1 = height
  let x2 = -1
  let y2 = -1
  let area = 0

  for (let y = 0; y < height; y++) {
    let sy = (y + 0.5) * scaleY - 0.5
    if (sy < 0) sy = 0
    if (sy > MASK_SIDE - 1) sy = MASK_SIDE - 1
    const iy = Math.floor(sy)
    const iy1 = Math.min(MASK_SIDE - 1, iy + 1)
    const fy = sy - iy
    for (let x = 0; x < width; x++) {
      let sx = (x + 0.5) * scaleX - 0.5
      if (sx < 0) sx = 0
      if (sx > MASK_SIDE - 1) sx = MASK_SIDE - 1
      const ix = Math.floor(sx)
      const ix1 = Math.min(MASK_SIDE - 1, ix + 1)
      const fx = sx - ix

      const row0 = offset + iy * MASK_SIDE
      const row1 = offset + iy1 * MASK_SIDE
      const top = logits[row0 + ix] * (1 - fx) + logits[row0 + ix1] * fx
      const bottom = logits[row1 + ix] * (1 - fx) + logits[row1 + ix1] * fx
      const value = top * (1 - fy) + bottom * fy
      if (value > 0) {
        overlay.data[(y * width + x) * 4 + 3] = 255
        area++
        if (x < x1) x1 = x
        if (x > x2) x2 = x
        if (y < y1) y1 = y
        if (y > y2) y2 = y
      }
    }
  }
  return { overlay, area, x1, y1, x2: x2 + 1, y2: y2 + 1 }
}

export class Segmenter {
  private image?: ImageData
  private features?: ort.InferenceSession.ReturnType
  constructor(
    private encoder: OnnxModelRunner,
    private decoder: OnnxModelRunner,
  ) {}

  async segment(frame: ImageData, prompts: Sam2PromptPoint[], signal: AbortSignal) {
    signal.throwIfAborted()
    if (this.image !== frame) {
      const features = await this.encoder.run({
        image: new ort.Tensor('float32', prepareSamInput(frame), [1, 3, SIDE, SIDE]),
      })
      signal.throwIfAborted()
      this.features = features
      this.image = frame
    }
    // PointBoxer.locate clips the click to the last image pixel before calling
    // SAM2ImagePredictor. SAM2Transforms.transform_coords then maps to 0..1024.
    const pointTensor = new Float32Array(prompts.length * 2)
    const labelTensor = new Float32Array(prompts.length)
    prompts.forEach((prompt, index) => {
      const x = Math.max(0, Math.min(frame.width - 1, prompt.x))
      const y = Math.max(0, Math.min(frame.height - 1, prompt.y))
      pointTensor[index * 2] = (x / frame.width) * SIDE
      pointTensor[index * 2 + 1] = (y / frame.height) * SIDE
      labelTensor[index] = prompt.label === 0 ? 0 : 1
    })
    const useMultimask = prompts.length === 1

    const decoded = await this.decoder.run({
      ...this.features,
      point: new ort.Tensor('float32', pointTensor, [1, prompts.length, 2]),
      point_labels: new ort.Tensor('float32', labelTensor, [1, prompts.length]),
    })

    signal.throwIfAborted()
    const iouPredictions = (useMultimask ? decoded.multimask_iou : decoded.single_iou)
      .data as Float32Array
    if (iouPredictions.length !== (useMultimask ? 3 : 1)) throw new Error('Invalid SAM scores')
    let best = 0
    for (let i = 1; i < iouPredictions.length; i++) {
      if (iouPredictions[i] > iouPredictions[best]) best = i
    }
    const logits = (useMultimask ? decoded.multimask_masks : decoded.single_masks)
      .data as Float32Array
    if (logits.length !== iouPredictions.length * MASK_PLANE) throw new Error('Invalid SAM masks')
    const mask = thresholdUpsampledMaskBox(logits, best * MASK_PLANE, frame.width, frame.height)

    const w = mask.x2 - mask.x1
    const h = mask.y2 - mask.y1
    if (
      mask.area < 24 ||
      w < 4 ||
      h < 4 ||
      w > frame.width * 0.92 ||
      h > frame.height * 0.92 ||
      !(iouPredictions[best] > 0)
    )
      return
    const pad = Math.max(2, Math.min(w, h) * 0.06)
    const x = Math.max(0, mask.x1 - pad)
    const y = Math.max(0, mask.y1 - pad)
    const box: Box = [
      x,
      y,
      Math.min(frame.width, mask.x2 + pad) - x,
      Math.min(frame.height, mask.y2 + pad) - y,
    ]
    return { box, mask: mask.overlay }
  }
}
