export const RENDERER_FPS = 30
// 写入 WebM 轨道名称，工程重开或改名后仍能识别固定帧率和原始灰度语义。
export const VIDEO_TRACK_30 = 'LightCut Video 30fps'
export const GRAY_TRACK_30 = 'LightCut Gray8 30fps'
// ==================== 音频相关常量 ====================

/** 音频提前调度时间（秒） - 确保音频能够连续播放 */
export const AUDIO_SCHEDULE_AHEAD = 0.1

/** 时间异常检测阈值（秒） - 超过此值需要重新 seek */
export const AUDIO_ANOMALY_THRESHOLD = 0.1

// ==================== 视频相关常量 ====================

/** 时间跳跃检测阈值（秒） - 超过此值需要重新 seek */
export const VIDEO_SEEK_THRESHOLD = 1.0

// ==================== 音频系统相关常量 ====================

/** 默认采样率（Hz） */
export const AUDIO_DEFAULT_SAMPLE_RATE = 48000
