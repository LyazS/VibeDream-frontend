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

  getState(assetId: string): AssetRuntimeState {
    let state = this.states.get(assetId)
    if (!state) {
      state = { contentStatus: 'idle' }
      this.states.set(assetId, state)
    }
    return state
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
  }

  clear(): void {
    this.states.clear()
  }
}

export const assetRuntimeStore = new AssetRuntimeStore()
