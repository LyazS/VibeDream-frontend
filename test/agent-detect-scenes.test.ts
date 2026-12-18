import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createToolRuntime } from '@/core/agent/runtime/ToolRuntime'
import { getSceneDetectionProgress } from '@/core/agent/tools/sceneDetectionProgress'
import { detectSceneTransNetV2 } from '@/core/utils/scene-detector-transnetv2'
import { detectSceneAdv } from '@/core/utils/scene-detector-adv'

vi.mock('@/core/utils/scene-detector-transnetv2', () => ({ detectSceneTransNetV2: vi.fn() }))
vi.mock('@/core/utils/scene-detector-adv', () => ({ detectSceneAdv: vi.fn() }))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => store }))
vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))

const runtime = createToolRuntime()
const call = { id: 'call', name: 'detect_scenes', args: { clipId: 'clip' } }
const file = new File([], 'source.mp4')
function videoClip() {
  return {
    id: 'clip',
    mediaItemId: 'video',
    mediaType: 'video',
    timelineStatus: 'ready',
    timeRange: {
      timelineStartTime: 300,
      timelineEndTime: 600,
      clipStartTime: 60,
      clipEndTime: 210,
    },
  }
}
let clip: ReturnType<typeof videoClip>
let controller: AbortController
const store = {
  projectId: 'project',
  getTimelineItem: (id: string) => (id === clip.id ? clip : undefined),
  getCustomEffectItem: (id: string) => (id === 'effect' ? { id } : undefined),
  getMediaItem: () => ({ runtime: { bunny: { bunnyMedia: { getOriFile: () => file } } } }),
}

async function run(clipId = 'clip') {
  const result = await runtime.execute(
    { ...call, args: { clipId } },
    {
      toolCallId: call.id,
      userId: 'user',
      projectId: 'project',
      sessionId: 'session',
      modelCallId: 'model',
      signal: controller.signal,
      isCurrent: () => !controller.signal.aborted,
    },
  )
  return { success: result.success, data: JSON.parse(result.output) }
}

describe('detect_scenes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    controller = new AbortController()
    clip = videoClip()
  })

  it('returns only source splitTimes for a trimmed, retimed clip without editing it', async () => {
    vi.mocked(detectSceneTransNetV2).mockResolvedValue([600n, 451n, 300n, 345n, 346n, 599n])
    expect(await run()).toEqual({
      success: true,
      data: { splitTimes: ['00:00:02+23', '00:00:04+16'] },
    })
    expect(detectSceneTransNetV2).toHaveBeenCalledWith(
      clip,
      file,
      expect.objectContaining({
        signal: controller.signal,
      }),
    )
    expect(clip).toEqual(videoClip())
    expect(detectSceneAdv).not.toHaveBeenCalled()
  })

  it('returns an empty array for a continuous shot', async () => {
    vi.mocked(detectSceneTransNetV2).mockResolvedValue([])
    expect(await run()).toEqual({ success: true, data: { splitTimes: [] } })
    expect(detectSceneAdv).not.toHaveBeenCalled()
  })

  it('rejects extra parameters including split mode', () => {
    expect(() => runtime.validate({ ...call, args: { ...call.args, mode: 'split' } })).toThrow(
      'TOOL_ARGUMENTS_INVALID',
    )
  })

  it('uses the same fallback as the timeline menu', async () => {
    const progress = () => getSceneDetectionProgress(call.id)
    const onLoading = vi.fn()
    vi.mocked(detectSceneTransNetV2).mockImplementation(async (_clip, _file, config) => {
      config?.onProgress?.({ stage: 'checking-cache', current: 2, total: 100 })
      onLoading({ ...progress() })
      throw new Error('model unavailable')
    })
    vi.mocked(detectSceneAdv).mockImplementation(async (_clip, config) => {
      expect(progress()?.percent).toBe(0)
      config?.onProgress?.(90, 300, '90/300')
      expect(progress()?.percent).toBe(30)
      config?.onProgress?.(300, 300, 'done')
      config?.onProgress?.(60, 299, 'peak')
      expect(progress()?.percent).toBe(100)
      return [360n]
    })
    expect(await run()).toEqual({ success: true, data: { splitTimes: ['00:00:03+00'] } })
    expect(onLoading).toHaveBeenCalledWith({ percent: 2 })
    expect(progress()).toBeUndefined()
    expect(detectSceneAdv).toHaveBeenCalledWith(
      clip,
      expect.objectContaining({
        signal: controller.signal,
      }),
    )
  })

  it('removes live progress when both detectors fail', async () => {
    vi.mocked(detectSceneTransNetV2).mockRejectedValue(new Error('model unavailable'))
    vi.mocked(detectSceneAdv).mockRejectedValue(new Error('decode failed'))
    expect(await run()).toMatchObject({ success: false, data: { error: 'decode failed' } })
    expect(getSceneDetectionProgress(call.id)).toBeUndefined()
  })

  it('does not start a fallback after cancellation', async () => {
    vi.mocked(detectSceneTransNetV2).mockImplementation(async () => {
      controller.abort()
      throw new Error('stopped')
    })
    expect(await run()).toMatchObject({ success: false, data: { code: 'cancelled' } })
    expect(detectSceneAdv).not.toHaveBeenCalled()
  })

  it('discards results when the source range changes during detection', async () => {
    vi.mocked(detectSceneTransNetV2).mockImplementation(async () => {
      clip.timeRange.clipStartTime++
      return [345n]
    })
    expect(await run()).toMatchObject({ success: false, data: { code: 'clip_changed' } })
  })

  it('rejects missing, unsupported and unready clips before analysis', async () => {
    expect(await run('missing')).toMatchObject({ data: { code: 'clip_not_found' } })
    expect(await run('effect')).toMatchObject({ data: { code: 'unsupported_clip_type' } })
    clip.timelineStatus = 'loading'
    expect(await run()).toMatchObject({ data: { code: 'clip_not_ready' } })
    clip.mediaType = 'image'
    expect(await run()).toMatchObject({ data: { code: 'unsupported_clip_type' } })
    expect(detectSceneTransNetV2).not.toHaveBeenCalled()
    expect(detectSceneAdv).not.toHaveBeenCalled()
  })
})
