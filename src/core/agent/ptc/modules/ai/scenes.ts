import { sourceRef } from '../snapshots/clips'
import type { CallContext } from '../../runtime/execution'
import { sourceSceneCuts } from '@/core/utils/clipCut'
import { detectSceneCuts } from '../../ai/scenes/sceneDetection'
import { startSceneDetectionProgress } from './sceneDetectionProgress'
import type { SceneCuts } from '../../shared/sdk.generated'
import { sceneSource } from './source'
import { PtcError, type Request } from '../../shared/protocol'

export async function detect(ctx: CallContext, req: Request) {
  const { execution, assertActive } = ctx
  const { signal, toolCallId, snapshots } = execution
  const ref = req.refs[0] ?? 0
  const snapshot = sourceRef(snapshots, ref)
  const progress = startSceneDetectionProgress(toolCallId, signal)
  try {
    const { range, file } = await sceneSource(ctx, snapshot)
    const frames = await detectSceneCuts(range, file, {
      signal,
      assertActive,
      ...progress.callbacks,
    })
    assertActive()
    const value: SceneCuts = { timeBase: 'source', frames: sourceSceneCuts(range, frames) }
    // 分镜使用入口快照的时间映射。仅在真正切分时复核片段及素材。
    const next = snapshots.allocate()
    snapshots.scenes.set(next, ref)
    return { value, ref: next }
  } catch (error) {
    assertActive()
    if (error instanceof PtcError) throw error
    throw new PtcError('analysis_failed', '分镜检测失败')
  } finally {
    progress.dispose()
  }
}
