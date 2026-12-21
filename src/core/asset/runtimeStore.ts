import { reactive } from 'vue'
import type { AssetContentStatus, AssetRuntimeState } from './types'

/**
 * 只承载界面展示状态（加载中、保存中、缺失、失败原因）。
 *
 * 正文不经过这里：读取结果是调用方局部作用域内的值，保存冲突由内容版本判定，
 * 因此这个容器不参与任何数据一致性判断。
 */
export class AssetRuntimeStore {
  private readonly states = reactive(new Map<string, AssetRuntimeState>())
  /**
   * 正文变更版本：工具写入或撤销后递增，只读预览据此重新读盘。
   * 它只表示「磁盘正文可能变了」，不承载正文本身。
   */
  private readonly contentVersions = reactive(new Map<string, number>())

  getState(assetId: string): AssetRuntimeState {
    let state = this.states.get(assetId)
    if (!state) {
      state = { contentStatus: 'idle' }
      this.states.set(assetId, state)
    }
    return state
  }

  /** 通知界面该资产的磁盘正文已变化。 */
  bumpContentVersion(assetId: string): void {
    this.contentVersions.set(assetId, (this.contentVersions.get(assetId) ?? 0) + 1)
  }

  getContentVersion(assetId: string): number {
    return this.contentVersions.get(assetId) ?? 0
  }

  setStatus(assetId: string, status: AssetContentStatus, errorMessage?: string): void {
    const state = this.getState(assetId)
    state.contentStatus = status
    if (errorMessage === undefined) delete state.errorMessage
    else state.errorMessage = errorMessage
  }

  /** 资产删除或工程切换后丢弃单条展示状态。 */
  reset(assetId: string): void {
    this.states.delete(assetId)
    this.contentVersions.delete(assetId)
  }

  clear(): void {
    this.states.clear()
    this.contentVersions.clear()
  }
}

export const assetRuntimeStore = new AssetRuntimeStore()
