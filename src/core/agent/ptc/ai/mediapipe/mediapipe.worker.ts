import { serveStream } from '../runtime/serve'
import {
  FaceDetector,
  FaceLandmarker,
  HandLandmarker,
  HolisticLandmarker,
  ObjectDetector,
  PoseLandmarker,
  type WasmFileset,
} from '@mediapipe/tasks-vision'
import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { RENDERER_FPS } from '@/core/mediabunny/constant'
import { drawUpright, readFrames } from '../tracking/reader'
import { detections, faces, hands, holistic, poses } from './results'
import type { Input, Items, VisionJob, Stage } from './protocol'

type Image = OffscreenCanvas | ImageData
let stage: Stage = '初始化'

function bind<Result>(
  task: {
    detect(image: Image): Result
    detectForVideo(image: Image, time: number): Result
    close(): void
  },
  convert: (result: Result, size: Image) => Items,
) {
  return {
    close: () => task.close(),
    detect(image: Image, frame?: number) {
      stage = '推理'
      const result =
        frame === undefined
          ? task.detect(image)
          : task.detectForVideo(image, Math.round((frame * 1000) / RENDERER_FPS))
      stage = '结果转换'
      return convert(result, image)
    },
  }
}

async function createTask(files: WasmFileset, modelAssetBuffer: Uint8Array, job: VisionJob) {
  const c = job.config
  const runningMode = 'image' in job.input ? 'IMAGE' : 'VIDEO'
  const options = {
    runningMode,
    baseOptions: { modelAssetBuffer, delegate: job.delegate },
  } as const
  switch (c.name) {
    case 'ai.detectFaces':
      return bind(
        await FaceDetector.createFromOptions(files, {
          ...options,
          minDetectionConfidence: c.minScore,
        }),
        (r, size) => detections(r.detections, size, true),
      )
    case 'ai.detectObjects':
      return bind(
        await ObjectDetector.createFromOptions(files, {
          ...options,
          scoreThreshold: c.minScore,
          maxResults: c.maxResults,
          categoryAllowlist: c.categories,
        }),
        (r, size) => detections(r.detections, size, false),
      )
    case 'ai.faceLandmarks':
      return bind(
        await FaceLandmarker.createFromOptions(files, {
          ...options,
          numFaces: c.maxFaces,
          outputFaceBlendshapes: c.blendshapes,
          outputFacialTransformationMatrixes: c.transformationMatrix,
        }),
        (r, size) => faces(r, size, c.blendshapes, c.transformationMatrix),
      )
    case 'ai.poseLandmarks':
      return bind(
        await PoseLandmarker.createFromOptions(files, {
          ...options,
          numPoses: c.maxPoses,
          outputSegmentationMasks: false,
        }),
        (r, size) => {
          try {
            return poses(r, size, c.world)
          } finally {
            r.close()
          }
        },
      )
    case 'ai.handLandmarks':
      return bind(
        await HandLandmarker.createFromOptions(files, {
          ...options,
          numHands: c.maxHands,
        }),
        (r, size) => hands(r, size, c.world),
      )
    case 'ai.holisticLandmarks':
      return bind(
        await HolisticLandmarker.createFromOptions(files, {
          ...options,
          outputFaceBlendshapes: c.blendshapes,
          outputPoseSegmentationMasks: false,
        }),
        (r, size) => holistic(r, size, c.world, c.blendshapes),
      )
  }
}

async function* frames(input: Input) {
  if ('image' in input) {
    yield { image: input.image, frame: undefined }
    return
  }
  const {
    file,
    source,
    range: { start, stop, step },
  } = input
  const media = new BunnyMedia(file)
  try {
    await media.ready
    const { width, height } = source
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')!
    ctx.globalCompositeOperation = 'copy'
    try {
      const signal = new AbortController().signal
      for await (const { image, index } of readFrames(
        media,
        source,
        start,
        stop - 1,
        signal,
        step,
      )) {
        drawUpright(ctx, source, image)
        yield { image: canvas, frame: index }
      }
    } finally {
      canvas.width = canvas.height = 0
    }
  } finally {
    await media.dispose()
  }
}

async function* execute(job: VisionJob) {
  const { resources } = job
  const files = {
    wasmLoaderPath: URL.createObjectURL(resources.loader),
    wasmBinaryPath: URL.createObjectURL(resources.wasm),
  }
  try {
    const task = await createTask(files, new Uint8Array(await resources.model.arrayBuffer()), job)
    try {
      stage = '解码'
      for await (const { image, frame } of frames(job.input)) {
        const items = task.detect(image, frame)
        yield { frame: frame ?? 0, items }
        stage = '解码'
      }
    } finally {
      task.close()
    }
  } finally {
    URL.revokeObjectURL(files.wasmLoaderPath)
    URL.revokeObjectURL(files.wasmBinaryPath)
  }
}

serveStream(execute, { error: () => stage })
