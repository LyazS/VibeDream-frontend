import type {
  BodyPart,
  FaceHit,
  FaceMesh,
  HandMesh,
  HolisticPerson,
  ObjectHit,
} from '../agent/ptc/shared/sdk.generated'
import type { TrackSource } from '../tracking/track'

export type Config =
  | { name: 'ai.detectFaces'; minScore: number }
  | { name: 'ai.detectObjects'; minScore: number; maxResults: number; categories?: string[] }
  | {
      name: 'ai.faceLandmarks'
      maxFaces: number
      blendshapes: boolean
      transformationMatrix: boolean
    }
  | { name: 'ai.poseLandmarks'; maxPoses: number; world: boolean }
  | { name: 'ai.handLandmarks'; maxHands: number; world: boolean }
  | { name: 'ai.holisticLandmarks'; world: boolean; blendshapes: boolean }

export type Items =
  | FaceHit[]
  | ObjectHit[]
  | FaceMesh[]
  | HandMesh[]
  | BodyPart[]
  | HolisticPerson[]
export type Delegate = 'CPU' | 'GPU'
export type Range = { start: number; stop: number; step: number }
export type Input = { image: ImageData } | { file: File; source: TrackSource; range: Range }

export type Job = { config: Config; input: Input; delegate: Delegate }
export type Resources = { model: Blob; loader: Blob; wasm: Blob }
export type Command = { type: 'start'; job: Job; resources: Resources } | { type: 'next' | 'close' }
export type Stage = '资源加载' | '初始化' | '解码' | '推理' | '结果转换' | 'Worker'
export type Reply =
  | { type: 'sample'; frame: number; items: Items }
  | { type: 'error'; stage: Stage }
  | { type: 'closed' }
