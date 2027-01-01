import type { Project } from '../../shared/sdk.generated'
import type { TrackSnapshot } from '../tracks'
import type { ClipDetail } from './clips'

/** 每个 VM 共享一个编号空间。脚本只持有不可复制的 WeakMap 关联。 */
export class SnapshotStore {
  private serial = 0
  readonly projects = new Map<number, Project>()
  readonly tracks = new Map<number, TrackSnapshot>()
  readonly clips = new Map<number, ClipDetail>()
  readonly scenes = new Map<number, number>()
  allocate() {
    return ++this.serial
  }
  addClip(clip: ClipDetail) {
    const ref = this.allocate()
    this.clips.set(ref, clip)
    return ref
  }
  clear() {
    this.projects.clear()
    this.tracks.clear()
    this.clips.clear()
    this.scenes.clear()
  }
}
