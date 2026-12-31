import type { ToolAttachmentRef, ToolResult } from '../../runtime/toolTypes'
import type { RunFailure, RunOutput, RunState } from '../shared/sdk.generated'
import type { TextValue } from '../shared/protocol'
import { formatFailure } from '../shared/formatFailure'

/** 只允许追加已交付的输出。终止时未回复的调用也只统计一次。 */
export class ResultCollector {
  private readonly attachments: ToolAttachmentRef[] = []
  private readonly shown: RunOutput['shown'] = []
  private readonly subcalls = { succeeded: 0, failed: 0 }
  private pending = false
  private sealed = false

  begin(toolCallId: string) {
    this.pending = true
    return toolCallId + ':' + (this.subcalls.succeeded + this.subcalls.failed + 1)
  }
  finish(success: boolean) {
    if (!this.pending) return
    this.pending = false
    this.subcalls[success ? 'succeeded' : 'failed']++
  }
  text(values: TextValue[]) {
    if (this.sealed) return
    const text = values
      .map((item) => (item.type === 'text' ? item.text : JSON.stringify(item.value)))
      .join(' ')
    this.shown.push({ type: 'text', text: text + '\n' })
  }
  image(id: ToolAttachmentRef) {
    if (this.sealed) return
    this.shown.push({ type: 'image', attachmentIndex: this.attachments.length })
    this.attachments.push(id)
  }
  /** 停止后仍需等待清理结果，期间只保留已交付的图文。 */
  stop() {
    this.finish(false)
    this.sealed = true
  }
  seal(runtime: RunState, failure?: RunFailure): ToolResult {
    this.stop()
    const output: RunOutput = { runtime, shown: this.shown, subcalls: this.subcalls, failure }
    return {
      success: !failure,
      output: JSON.stringify(output),
      ...(this.attachments.length && { attachIds: this.attachments }),
      ...(failure && { error: formatFailure(failure) }),
    }
  }
}
