import type { Items } from './protocol'

type Entry = { rows: string[]; size: number }

// 一个 PTC 会话一份。只保留完整流，序列化后可按帧重放，不保留 SDK 对象和原画面。
export class VisionCache {
  private entries = new Map<string, Entry>()
  private size = 0
  private pending = 0
  private encoder = new TextEncoder()
  constructor(private readonly budget = 32 * 1024 ** 2) {}

  get(key: string) {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.rows
  }

  begin() {
    let entry: Entry | undefined = { rows: [], size: 0 }
    const discard = () => {
      if (entry) this.pending -= entry.size
      entry = undefined
    }
    return {
      discard,
      add: (items: Items) => {
        if (!entry) return
        const row = JSON.stringify(items)
        const size = this.encoder.encode(row).byteLength
        if (this.pending + size > this.budget) return discard()
        entry.rows.push(row)
        entry.size += size
        this.pending += size
        for (const [id, old] of this.entries) {
          if (this.size + this.pending <= this.budget) break
          this.size -= old.size
          this.entries.delete(id)
        }
      },
      commit: (key: string) => {
        if (!entry) return
        const previous = this.entries.get(key)
        if (previous) {
          this.size -= previous.size
          this.entries.delete(key)
        }
        this.entries.set(key, entry)
        this.size += entry.size
        discard()
      },
    }
  }
}
