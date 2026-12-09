import { describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { adjustGroupKeyframesForDurationChange } from '@/core/animation/engine'
import { ApplyChangePlanCommand } from '@/core/modules/commands/ApplyChangePlanCommand'
import { resolveRenderConfigAtFrame } from '@/core/utils/animationInterpolation'
import type { ChangePlan } from '@/core/property-system'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'

vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => ({}) }))

type VideoItem = UnifiedTimelineItemData<'video'>

const DURATION_FRAMES = 600

/** store 里的时间轴条目是深响应式代理，这里用 reactive 复刻同样的引用行为。 */
function createReactiveItem(): VideoItem {
  return reactive({
    id: 'clip_1',
    mediaType: 'video',
    trackId: 'track_1',
    timeRange: {
      timelineStartTime: 0,
      timelineEndTime: DURATION_FRAMES,
      clipStartTime: 0,
      clipEndTime: DURATION_FRAMES,
    },
    baseRenderConfig: {
      visual: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0, blendIntensity: 1 },
      audio: { volume: 1 },
    },
    animation: { groups: {} },
    runtime: { isInitialized: false },
  }) as unknown as VideoItem
}

function createKeyframe(frame: number, x: number) {
  const value = { x, y: 0 }
  return {
    frame,
    cachedFrame: frame,
    position: frame / DURATION_FRAMES,
    value,
    properties: value,
    easing: { type: 'linear' as const },
  }
}

/** 复刻 write_clip_keyframe 生成的计划：三个创建操作，刷新帧取最后一个操作（片段末尾、末关键帧）。 */
function createKeyframePlan(item: VideoItem): ChangePlan {
  return {
    propertyId: 'visual.position',
    historyLabel: { description: '修改位置关键帧' },
    toolMode: true,
    operations: [
      {
        kind: 'animation-keyframe-create',
        timelineItemId: item.id,
        frame: 0,
        groupId: 'visual.position',
        relativeFrame: 0,
        keyframe: createKeyframe(0, 0),
      },
      {
        kind: 'animation-keyframe-create',
        timelineItemId: item.id,
        frame: 300,
        groupId: 'visual.position',
        relativeFrame: 300,
        keyframe: createKeyframe(300, -120),
      },
      {
        kind: 'animation-keyframe-create',
        timelineItemId: item.id,
        frame: 600,
        groupId: 'visual.position',
        relativeFrame: 600,
        keyframe: createKeyframe(600, -40),
      },
    ],
  } as unknown as ChangePlan
}

function createCommand(item: VideoItem) {
  return new ApplyChangePlanCommand(
    createKeyframePlan(item),
    { getTimelineItem: (id: string) => (id === item.id ? item : undefined) },
    { seekTo: /** 测试不关心播放头，仅记录调用。 */ () => {} },
  )
}

describe('keyframe animation on reactive timeline items', () => {
  it('在关键帧所在帧刷新动画配置时不会抛 DataCloneError', async () => {
    const item = createReactiveItem()

    await expect(createCommand(item).execute()).resolves.toBeUndefined()

    // 刷新帧是末关键帧，走 cloneValue 分支；此前 structuredClone 会抛 “could not be cloned”。
    expect(item.runtime.renderConfig?.visual).toMatchObject({ x: -40, y: 0 })
    expect(resolveRenderConfigAtFrame(item, 300).visual).toMatchObject({ x: -120, y: 0 })
    expect(resolveRenderConfigAtFrame(item, 0).visual).toMatchObject({ x: 0, y: 0 })
    expect(resolveRenderConfigAtFrame(item, 450).visual).toMatchObject({ x: -80, y: 0 })
  })

  it('调整片段时长时复制响应式关键帧值不会抛 DataCloneError', () => {
    const item = createReactiveItem()
    item.animation = {
      groups: {
        'visual.position': {
          groupId: 'visual.position',
          strategyKey: 'visual.position',
          keyframes: [createKeyframe(0, 0), createKeyframe(600, -40)],
        },
      },
    } as unknown as VideoItem['animation']

    expect(() => adjustGroupKeyframesForDurationChange(item, DURATION_FRAMES, 1200)).not.toThrow()
    expect(
      item.animation?.groups['visual.position']?.keyframes.map((entry) => entry.frame),
    ).toEqual([0, 1200])
  })
})
