import { labelMap } from './catalog'
import type {
  Detection,
  FaceLandmarkerResult,
  HolisticLandmarkerResult,
  HandLandmarkerResult,
  PoseLandmarkerResult,
  NormalizedLandmark,
  Landmark,
  Classifications,
} from '@mediapipe/tasks-vision'
import type {
  FaceHit,
  ObjectHit,
  FaceMesh,
  BodyPart,
  HandMesh,
  HolisticPerson,
  SubjectBox,
  VisionPoint,
} from '../agent/ptc/shared/sdk.generated'

type Size = { width: number; height: number }

function finite(value: number) {
  if (!Number.isFinite(value)) throw Error('无效的模型数值')
  return value
}

function boxOf({ boundingBox: box }: Detection, size: Size): SubjectBox | null {
  if (!box) return null
  const { originX, originY, width, height } = box
  if (![originX, originY, width, height].every(Number.isFinite)) return null
  const x = Math.max(0, originX)
  const y = Math.max(0, originY)
  const right = Math.min(size.width, originX + width)
  const bottom = Math.min(size.height, originY + height)
  return right > x && bottom > y ? [x, y, right - x, bottom - y] : null
}

export function detections(rows: Detection[], size: Size, face: boolean) {
  const faces: FaceHit[] = []
  const objects: ObjectHit[] = []
  for (const row of rows) {
    const box = boxOf(row, size)
    const category = row.categories[0]
    if (!box || !category) continue
    const score = finite(category.score)
    if (face)
      faces.push({
        box,
        score,
        keypoints: row.keypoints.map((p) => ({
          x: finite(p.x * size.width),
          y: finite(p.y * size.height),
        })),
      })
    else {
      // Web SDK 可能只给出标签名，并把类别索引置为 -1。
      const index = finite(category.index)
      const label = category.categoryName
      objects.push({
        box,
        score,
        category: label,
        index: index === -1 ? labelMap.indexOf(label) : index,
      })
    }
  }
  return (face ? faces : objects).sort((a, b) => b.score - a.score)
}

function points(data: NormalizedLandmark[], { width, height }: Size): VisionPoint[] {
  return data.map((p) => ({
    x: finite(p.x * width),
    y: finite(p.y * height),
    z: finite(p.z),
    ...(p.visibility !== undefined && { visibility: finite(p.visibility) }),
    ...(p.presence !== undefined && { presence: finite(p.presence) }),
  }))
}
function part(data: NormalizedLandmark[], size: Size, world?: Landmark[]): BodyPart {
  const body: BodyPart = { points: points(data, size) }
  if (world?.length)
    body.world = world.map((p) => ({ x: finite(p.x), y: finite(p.y), z: finite(p.z) }))
  return body
}
function face(data: NormalizedLandmark[], size: Size, shapes?: Classifications): FaceMesh {
  const mesh: FaceMesh = { points: points(data, size) }
  if (shapes?.categories.length)
    mesh.blendshapes = shapes.categories.map((c) => ({
      name: c.categoryName,
      score: finite(c.score),
    }))
  return mesh
}
export function faces(result: FaceLandmarkerResult, size: Size, shapes: boolean, matrix: boolean) {
  return result.faceLandmarks.map((data, i) => {
    const mesh = face(data, size, shapes ? result.faceBlendshapes?.[i] : undefined)
    const m = matrix && result.facialTransformationMatrixes?.[i]
    if (m)
      mesh.matrix = {
        rows: finite(m.rows),
        columns: finite(m.columns),
        data: Array.from(m.data, finite),
      }
    return mesh
  })
}
export function poses(result: PoseLandmarkerResult, size: Size, world: boolean) {
  return result.landmarks.map((data, i) =>
    part(data, size, world ? result.worldLandmarks[i] : undefined),
  )
}
export function hands(result: HandLandmarkerResult, size: Size, world: boolean): HandMesh[] {
  return result.landmarks.map((data, i) => {
    const category = result.handedness?.[i]?.[0]
    const label = category?.categoryName
    const side = label === 'Left' || label === 'Right' ? label : null
    return {
      ...part(data, size, world ? result.worldLandmarks[i] : undefined),
      side,
      sideScore: side && category ? finite(category.score) : null,
    }
  })
}
export function holistic(
  r: HolisticLandmarkerResult,
  size: Size,
  world: boolean,
  shapes: boolean,
): HolisticPerson[] {
  function body(data: NormalizedLandmark[][], global: Landmark[][]) {
    return data[0]?.length ? part(data[0], size, world ? global[0] : undefined) : null
  }
  const person = {
    face: r.faceLandmarks[0]?.length
      ? face(r.faceLandmarks[0], size, shapes ? r.faceBlendshapes?.[0] : undefined)
      : null,
    pose: body(r.poseLandmarks, r.poseWorldLandmarks),
    leftHand: body(r.leftHandLandmarks, r.leftHandWorldLandmarks),
    rightHand: body(r.rightHandLandmarks, r.rightHandWorldLandmarks),
  }
  return Object.values(person).some(Boolean) ? [person] : []
}
