import { sourceRef, current } from '../snapshots/clips'
import type { CallContext } from '../../runtime/execution'
import { sourceSceneCuts } from '@/core/utils/clipCut'
import { detectSceneCuts } from '@/core/utils/sceneDetection'
import { startSceneDetectionProgress } from './sceneDetectionProgress'
import type { SceneCuts } from '../../shared/sdk.generated'
import { check, PtcError, type Request } from '../../shared/protocol'

export async function detect({ execution, assertActive }: CallContext, req: Request) {
  const {
    store,
    signal,
    toolCallId,
    session: { snapshots },
  } = execution
  const ref = req.refs[0] ?? 0
  const snapshot = sourceRef(snapshots, ref)
  const item = current(store, snapshot)
  check(item.mediaType === 'video', '分镜仅支持视频', 'unsupported_clip_type')
  const progress = startSceneDetectionProgress(toolCallId, signal)
  try {
    const frames = await detectSceneCuts(item, store.getMediaItem(item.mediaItemId), {
      signal,
      ...progress.callbacks,
    })
    assertActive()
    current(store, snapshot)
    const value: SceneCuts = {
      timeBase: 'source',
      frames: sourceSceneCuts(snapshot.range, frames),
    }
    const next = snapshots.allocate()
    snapshots.scenes.set(next, ref)
    return { value, ref: next }
  } catch (error) {
    assertActive()
    current(store, snapshot)
    if (error instanceof PtcError) throw error
    throw new PtcError('analysis_failed', '分镜检测失败')
  } finally {
    progress.dispose()
  }
}
