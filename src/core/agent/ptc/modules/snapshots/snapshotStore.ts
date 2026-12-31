import type { Project } from '../../shared/sdk.generated'
import type { TrackSnapshot } from '../tracks'
import type { ClipDetail, SourceSnapshot } from './clips'

/** 每个 VM 共享一个编号空间。脚本只持有不可复制的 WeakMap 关联。 */
export class SnapshotStore {
  private serial = 0
  readonly projects = new Map<number, Project>()
  readonly tracks = new Map<number, TrackSnapshot>()
  readonly details = new Map<number, ClipDetail>()
  readonly originals = new Map<number, SourceSnapshot | 'effect'>()
  readonly scenes = new Map<number, number>()
  allocate() {
    return ++this.serial
  }
  clear() {
    this.projects.clear()
    this.tracks.clear()
    this.details.clear()
    this.originals.clear()
    this.scenes.clear()
  }
  release(ids: number[]) {
    for (const id of ids) {
      this.projects.delete(id)
      this.tracks.delete(id)
      this.details.delete(id)
      this.originals.delete(id)
      this.scenes.delete(id)
    }
  }
}
