import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 clip.split。 */
export const splitClipDefinition: ModelTool = {
  name: 'split_clip',
  description: `把一个时间轴媒体片段按一个或多个切点分割。先用 read_item 的 timeline 组确认片段和时间范围。裁掉首尾用 trim_clip。

按切点的来源选择 timeBase，一次调用只用一种坐标，工具负责裁剪偏移和变速换算。
- source：音视频原文件的绝对时间。直接使用 view_media 的素材时间或 detect_scenes 返回的 splitTimes，须严格位于 clipStart 与 clipEnd 之间。
- timeline：工程时间轴绝对时间。用于播放头、view_timeline、卡点或跨轨对齐，须严格位于 start 与 end 之间。图片仅支持 timeline。
两者都从各自的零点计算，不能传相对片段起点的偏移量。自定义效果不支持切分。

例如原素材 10–30 秒以 2 倍速放在时间轴 15–25 秒，要在原素材第 18 秒切开：
{"clipId":"clip_123","timeBase":"source","splitTimes":["00:00:18+00"]}
等价的时间轴调用为 {"clipId":"clip_123","timeBase":"timeline","splitTimes":["00:00:19+00"]}，二选一。

相同切点会去重并排序。输入帧保持精确，另一侧按最近整帧换算。越界或换算后与边界、其他切点重合时整次拒绝。
返回 {originalClipId, timeBase, splitTimes, newClips}。splitTimes 沿用输入坐标。newClips 按时间轴顺序列出新 clipId、时间轴 start/end，音视频另含源文件 clipStart/clipEnd。后续编辑使用新 ID。`,
  parameters: {
    type: 'object',
    properties: {
      clipId: {
        type: 'string',
        minLength: 1,
        description: '通过 read_tracks 或 read_item 确认的时间轴媒体片段 ID。',
      },
      timeBase: {
        type: 'string',
        enum: ['source', 'timeline'],
        description: 'source 为原素材绝对时间，timeline 为工程时间轴绝对时间。',
      },
      splitTimes: {
        type: 'array',
        description: '按 timeBase 指定的坐标传入片段内部切点，格式 HH:MM:SS+FF（30 fps）。',
        items: { type: 'string', pattern: '^\\d{2}:[0-5]\\d:[0-5]\\d\\+[0-2]\\d$' },
        minItems: 1,
      },
    },
    required: ['clipId', 'timeBase', 'splitTimes'],
    additionalProperties: false,
  },
}
