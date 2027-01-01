import { expect, it } from 'vitest'
import type { HolisticLandmarkerResult } from '@mediapipe/tasks-vision'
import { detections, faces, hands, holistic } from '@/core/agent/ptc/ai/mediapipe/results'

const size = { width: 200, height: 100 }
const category = { categoryName: 'person', displayName: '', index: 0, score: 0.9 }
const detection = {
  categories: [category],
  keypoints: [{ x: 0.25, y: 0.5 }],
  boundingBox: { originX: -5, originY: 80, width: 55, height: 30, angle: 0 },
}
const points = [{ x: -0.25, y: 1.25, z: -0.2, visibility: 0.75, presence: 0.8 }]
const pixels = [{ x: -50, y: 125, z: -0.2, visibility: 0.75, presence: 0.8 }]
const world = [{ x: -0.25, y: 1.25, z: -0.2 }]

it('clips upright boxes, drops invalid ones, keeps category indices and orders scores', () => {
  const rows = [
    { ...detection, categories: [{ ...category, score: 0.6 }] },
    { ...detection, boundingBox: undefined },
    { ...detection, boundingBox: { ...detection.boundingBox, width: NaN } },
    { ...detection, boundingBox: { ...detection.boundingBox, originX: 200 } },
    detection,
  ]
  expect(detections(rows, size, false)).toEqual(
    [0.9, 0.6].map((score) => ({
      box: [0, 80, 50, 20],
      category: 'person',
      index: 0,
      score,
    })),
  )
  expect(detections([detection], size, true)).toEqual([
    { box: [0, 80, 50, 20], score: 0.9, keypoints: [{ x: 50, y: 50 }] },
  ])
})

it('preserves point order, out-of-frame coordinates and optional face data', () => {
  const matrix = { rows: 1, columns: 2, data: [1, 2] }
  const r = {
    faceLandmarks: [points, points],
    faceBlendshapes: [
      { headName: '', headIndex: 0, categories: [{ ...category, categoryName: 'eyeBlinkLeft' }] },
    ],
    facialTransformationMatrixes: [matrix],
  }
  expect(faces(r, size, true, true)).toEqual([
    { points: pixels, matrix, blendshapes: [{ name: 'eyeBlinkLeft', score: 0.9 }] },
    { points: pixels },
  ])
  expect(faces(r, size, false, false)[0]).toEqual({ points: pixels })
  expect(() =>
    faces({ ...r, faceLandmarks: [[{ ...points[0]!, z: Infinity }]] }, size, false, false),
  ).toThrow()
})

it('does not mix up left and right when one hand or its classification is absent', () => {
  const hand = { landmarks: [points], worldLandmarks: [points], handedness: [], handednesses: [] }
  expect(hands(hand, size, true)).toEqual([{ points: pixels, world, side: null, sideScore: null }])
  const result: HolisticLandmarkerResult = {
    faceLandmarks: [],
    poseLandmarks: [],
    poseWorldLandmarks: [],
    faceBlendshapes: [],
    poseSegmentationMasks: [],
    rightHandLandmarks: [points],
    rightHandWorldLandmarks: [points],
    leftHandLandmarks: [[]],
    leftHandWorldLandmarks: [],
  }
  expect(holistic(result, size, true, false)).toEqual([
    {
      face: null,
      pose: null,
      leftHand: null,
      rightHand: { points: pixels, world },
    },
  ])
  expect(holistic({ ...result, rightHandLandmarks: [] }, size, true, true)).toEqual([])
})

it('restores missing class indices from the pinned label map including unused slots', () => {
  const rows = [{ ...detection, categories: [{ ...category, categoryName: 'tie', index: -1 }] }]
  expect(detections(rows, size, false)).toMatchObject([{ category: 'tie', index: 31 }])
})
