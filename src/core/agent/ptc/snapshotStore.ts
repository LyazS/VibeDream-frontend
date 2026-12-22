/** 每个 Worker 共享一个编号空间，脚本只持有不可复制的 WeakMap 关联。 */
export class SnapshotStore {
  private serial = 0
  private tables: Map<number, unknown>[] = []
  allocate = () => ++this.serial

  table<T>() {
    const table = new Map<number, T>()
    this.tables.push(table)
    return table
  }

  release(ids: number[]) {
    for (const id of ids) for (const table of this.tables) table.delete(id)
  }
}
