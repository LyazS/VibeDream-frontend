// Change the version with the solver or any of its tuning constants.
export const SMOOTHING_VERSION = 1
export const tuning = {
  minPixels: 0.5,
  relativePosition: 0.01,
  logSize: 0.015,
  confidence: 0.5,
  agreement: 3,
  outlier: 8,
  jump: 0.5,
  logJump: Math.log(1.6),
  turnStart: 3,
  turnRange: 5,
  processBase: 0.2,
  processBoost: 3.8,
  residualStart: 2,
  residualRange: 4,
  penalty: 3,
  initialVelocityVariance: 100,
} as const

export interface SmoothingSettings {
  positionSmoothing: number
  sizeSmoothing: number
}

export const INITIAL_SMOOTHING = { positionSmoothing: 60, sizeSmoothing: 70 } as const

export function strengths({ positionSmoothing, sizeSmoothing }: SmoothingSettings) {
  return { positionSmoothing, sizeSmoothing }
}

export function validStrength(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
}
