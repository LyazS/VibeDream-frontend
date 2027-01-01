export const TRANSNETV2_MODEL_ID = 'transnetv2'
export const TRANSNETV2_WINDOW_SIZE = 100
export const TRANSNETV2_INPUT_WIDTH = 48
export const TRANSNETV2_INPUT_HEIGHT = 27
export const TRANSNETV2_INPUT_CHANNELS = 3
export const TRANSNETV2_DEFAULT_THRESHOLD = 0.5
export const TRANSNETV2_DEFAULT_MIN_SHOT_FRAMES = 15

export interface TransNetV2Window {
  data: Float32Array
  validFrameCount: number
}
