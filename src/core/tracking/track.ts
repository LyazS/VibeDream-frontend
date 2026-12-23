/** x, y, width, height in upright source pixels. */
export type Box = [number, number, number, number]
export interface TrackFrame {
  box: Box
  score: number
}

export interface SubjectSample extends TrackFrame {
  frame: number
}

/** 从解码器读取的原素材画面参数。 */
export interface TrackSource {
  /** 原视频按正确方向显示时的画面宽度，单位为像素。 */
  width: number
  /** 原视频按正确方向显示时的画面高度，单位为像素。 */
  height: number
  /** 视频轨道标记的顺时针旋转角度，取值为 0、90、180 或 270 度。 */
  rotation: number
}

/** 原素材上的左闭右开帧区间，按 RENDERER_FPS 从素材开头的第 0 帧计数。 */
export interface Span {
  /** 起始帧索引，包含该帧。 */
  start: number
  /** 结束帧索引，不包含该帧。区间内最后一帧为 end - 1。 */
  end: number
}
