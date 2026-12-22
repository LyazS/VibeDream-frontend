import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 ai.detectScenes。 */
export const detectScenesDefinition: ModelTool = {
  name: 'detect_scenes',
  description: `只读检测一个已就绪的时间轴视频片段内的镜头切换点。用于智能分镜、统计镜头或查找候选切点。不会切分片段。
返回 {"splitTimes":["00:00:03+15","00:00:08+10"]}，按升序列出原素材从文件起点计算的绝对时间码 HH:MM:SS+FF，仅含当前片段 clipStart 与 clipEnd 之间的内部切点。无切点返回 {"splitTimes":[]}。
可直接用这些时间查看 view_media。只有用户要求实际切分时，才在取得非空结果后调用 split_clip，传 timeBase="source" 和原样的 splitTimes。`,
  parameters: {
    type: 'object',
    properties: {
      clipId: {
        type: 'string',
        minLength: 1,
        description: '通过 read_tracks 或 read_item 确认的时间轴视频片段 ID。',
      },
    },
    required: ['clipId'],
    additionalProperties: false,
  },
}
