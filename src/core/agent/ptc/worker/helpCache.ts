import { sdkHelp } from '../sdk/help'
import { validCapabilities } from '../shared/capabilitySnapshot'
import type { CapabilitySnapshot } from '../shared/protocol'

/** 仅保留当前 VM 最近一次授权对应的帮助和查找表。 */
export class HelpCache {
  private key?: string
  private current?: ReturnType<typeof sdkHelp>
  resolve(snapshot: CapabilitySnapshot) {
    if (!validCapabilities(snapshot)) throw Error('无效的 SDK 能力描述')
    const key = JSON.stringify([snapshot.version, snapshot.methods, snapshot.image, snapshot.video])
    if (this.current && this.key === key) return this.current
    this.current = sdkHelp(snapshot)
    this.key = key
    return this.current
  }
}
