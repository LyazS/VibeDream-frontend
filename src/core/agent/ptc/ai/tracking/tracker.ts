import * as ort from 'onnxruntime-web/webgpu'
import type { OnnxModelRunner } from '@/core/agent/ptc/ai/onnx'
import type { Box } from './track'
import { isTrackingTier, trackingTiers, type Tier } from './tiers'

export function clipBox(box: Box, height: number, width: number, margin = 0): Box {
  let [x1, y1, w, h] = box
  let x2 = x1 + w
  let y2 = y1 + h
  x1 = Math.min(Math.max(0, x1), width - margin)
  x2 = Math.min(Math.max(margin, x2), width)
  y1 = Math.min(Math.max(0, y1), height - margin)
  y2 = Math.min(Math.max(margin, y2), height)
  w = Math.max(margin, x2 - x1)
  h = Math.max(margin, y2 - y1)
  return [x1, y1, w, h]
}

/** Python's round() is round-half-to-even; JS Math.round is not. */
export function pythonRound(value: number): number {
  const floor = Math.floor(value)
  const diff = value - floor
  if (diff < 0.5) return floor
  if (diff > 0.5) return floor + 1
  return floor % 2 === 0 ? floor : floor + 1
}

const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]
function clamp(value: number, low: number, high: number) {
  return Math.min(high, Math.max(low, value))
}

function sampleChannel(frame: ImageData, gx: number, gy: number, channel: number): number {
  if (gx < 0 || gy < 0 || gx >= frame.width || gy >= frame.height) return 0
  return frame.data[(gy * frame.width + gx) * 4 + channel]
}

type TrackerImage =
  | ImageData
  | {
      width: number
      height: number
      region: (
        x: number,
        y: number,
        size: number,
      ) => { pixels: ImageData; left: number; top: number }
    }

/**
 * SiamFC square crop + bilinear resize. Keep RGB bytes in the 500-frame
 * memory bank so B384 uses ~53 MiB instead of ~422 MiB for stored crops.
 *
 * `crop_sz = ceil(sqrt(w*h) * factor)`, with the same rounded crop center as
 * the official TGTrack `sample_target()`. Out-of-frame pixels are black pads.
 */
function cropRgb(image: TrackerImage, box: Box, factor: number, outSize: number): Uint8Array {
  const [x, y, w, h] = box
  const cropSize = Math.max(1, Math.ceil(Math.sqrt(Math.max(1e-6, w * h)) * factor))
  const originX = pythonRound(x + 0.5 * w - 0.5 * cropSize)
  const originY = pythonRound(y + 0.5 * h - 0.5 * cropSize)
  const {
    pixels: frame,
    left,
    top,
  } = 'region' in image
    ? image.region(originX, originY, cropSize)
    : { pixels: image, left: 0, top: 0 }
  const x1 = originX - left
  const y1 = originY - top
  const out = new Uint8Array(3 * outSize * outSize)
  const plane = outSize * outSize
  const sourceStep = cropSize / outSize

  for (let oy = 0; oy < outSize; oy++) {
    const sy = clamp((oy + 0.5) * sourceStep - 0.5, 0, cropSize - 1)
    const iy0 = Math.floor(sy)
    const iy1 = Math.min(cropSize - 1, iy0 + 1)
    const fy = sy - iy0
    const gy0 = y1 + iy0
    const gy1 = y1 + iy1
    for (let ox = 0; ox < outSize; ox++) {
      const sx = clamp((ox + 0.5) * sourceStep - 0.5, 0, cropSize - 1)
      const ix0 = Math.floor(sx)
      const ix1 = Math.min(cropSize - 1, ix0 + 1)
      const fx = sx - ix0
      const gx0 = x1 + ix0
      const gx1 = x1 + ix1

      const w00 = (1 - fy) * (1 - fx)
      const w01 = (1 - fy) * fx
      const w10 = fy * (1 - fx)
      const w11 = fy * fx
      const index = oy * outSize + ox

      for (let c = 0; c < 3; c++) {
        const value =
          sampleChannel(frame, gx0, gy0, c) * w00 +
          sampleChannel(frame, gx1, gy0, c) * w01 +
          sampleChannel(frame, gx0, gy1, c) * w10 +
          sampleChannel(frame, gx1, gy1, c) * w11
        // cv2.resize returns uint8; round to the nearest 8-bit value before
        // normalising so browser crops stay numerically close to PyTorch.
        out[c * plane + index] = clamp(Math.round(value), 0, 255)
      }
    }
  }
  return out
}

// TGTrack consumes two copies of the same ImageNet-normalized RGB planes.
function normalize(rgb: Uint8Array) {
  const out = new Float32Array(2 * rgb.length)
  const plane = rgb.length / 3
  for (let c = 0; c < 3; c++) {
    for (let i = c * plane; i < (c + 1) * plane; i++) {
      out[i] = (rgb[i] / 255 - MEAN[c]) / STD[c]
    }
  }
  out.copyWithin(rgb.length, 0, rgb.length)
  return out
}

export class SubjectTracker {
  private readonly tier: (typeof trackingTiers)[Tier]
  private readonly templates: Float32Array
  private memory: Uint8Array[] = []
  private state?: Box
  private step = 0

  constructor(private session: OnnxModelRunner) {
    if (!isTrackingTier(session.modelId)) throw new Error('Unsupported tracking model')
    this.tier = trackingTiers[session.modelId]
    this.templates = new Float32Array(5 * 6 * this.tier.templateSize ** 2)
  }

  initialize(image: TrackerImage, box: Box) {
    this.state = clipBox(box, image.height, image.width, 2)
    this.step = 0
    const crop = cropRgb(image, this.state, 2, this.tier.templateSize)
    this.memory = Array(5).fill(crop)
    const template = normalize(crop)
    for (let i = 0; i < 5; i++) this.templates.set(template, i * template.length)
  }

  async track(image: TrackerImage) {
    if (!this.state) throw new Error('Missing tracking seed')
    const [x, y, w, h] = this.state
    const { searchSize, templateSize, updateThreshold, updateInterval } = this.tier
    const search = normalize(cropRgb(image, this.state, 4, searchSize))
    const result = await this.session.run({
      templates: new ort.Tensor('float32', this.templates, [1, 5, 6, templateSize, templateSize]),
      search: new ort.Tensor('float32', search, [1, 6, searchSize, searchSize]),
    })
    const [cx, cy, bw, bh] = result.box.data as Float32Array
    const score = (result.score.data as Float32Array)[0]
    if (![cx, cy, bw, bh, score].every(Number.isFinite) || bw <= 0 || bh <= 0)
      throw new Error('Invalid tracking output')
    const size = Math.ceil(Math.sqrt(w * h) * 4)
    this.state = clipBox(
      [
        x + w / 2 + (cx - 0.5 - bw / 2) * size,
        y + h / 2 + (cy - 0.5 - bh / 2) * size,
        bw * size,
        bh * size,
      ],
      image.height,
      image.width,
      Math.min(10, image.width, image.height),
    )
    if (score > updateThreshold) {
      this.memory.push(cropRgb(image, this.state, 2, templateSize))
      if (this.memory.length > 500) this.memory.shift()
    }
    if (++this.step % updateInterval === 0) {
      const stride = Math.floor(this.memory.length / 5)
      for (let i = 1; i < 5; i++) {
        const template = normalize(this.memory[stride * i])
        this.templates.set(template, i * template.length)
      }
    }
    return { box: this.state, score }
  }
}
