import { environmentReset, highMemorySummary, type PtcMemory } from './memory'
import type { RunFailure, RunOutput, ScriptFrame } from './sdk.generated'

function location(frame: ScriptFrame) {
  return frame.file + ':' + frame.line + (frame.column ? ':' + frame.column : '')
}

function failureText(failure: RunFailure, scriptPath = '@raw') {
  const { code, message, line, frames = [], details, parameter, received, expected } = failure
  const lines = ['### 执行失败', '- 错误码：' + code, '- 错误信息：' + message]
  // SDK 的参数错误通常已写明实参与约束。只补足正文缺少的字段。
  const arity = parameter === 'arguments.length' && message.endsWith('，收到 ' + received + ' 个')
  const released = code === 'invalid_handle' && message.startsWith(parameter + ' 句柄已释放')
  const named =
    message.startsWith(parameter + ' 收到 ') || message.includes(' 的 ' + parameter + ' 无法序列化')
  if (parameter && !arity && !named && !released) lines.push('- 参数：' + parameter)
  if (
    received !== undefined &&
    !(released && received === 'released') &&
    !message.includes('收到 ' + received)
  )
    lines.push('- 实际值：' + JSON.stringify(received))
  if (expected && !(released && expected === '有效句柄') && !message.includes('需要 ' + expected))
    lines.push('- 期望：' + expected)
  if (details) lines.push('- 详情：' + JSON.stringify(details))
  const origin = frames[0]
  if (frames.length > 1) {
    lines.push('', '调用栈（从错误源到调用方）')
    for (const frame of frames) {
      const name = frame.functionName || '<script>'
      lines.push(`- 第 ${frame.run} 次执行，${name}，${location(frame)}`)
      if (frame.snippet) lines.push('  源码：' + frame.snippet)
    }
  } else if (origin) {
    const name = origin.functionName
    lines.push('- 位置：' + location(origin) + (name && name !== '<script>' ? '，' + name : ''))
    if (origin.snippet) lines.push('- 源码：' + origin.snippet)
  } else if (line) lines.push('- 位置：' + scriptPath + ':' + line)
  return lines.join('\n')
}

/** 只在本批最后一条工具结果中加入当前内存提醒，历史记录不保存瞬时警告。 */
export function executionSummary(output?: RunOutput, memory?: PtcMemory) {
  const sections: string[] = []
  if (output?.failure) sections.push(failureText(output.failure, output.runtime.scriptPath))
  const environment = []
  const stopped = output?.failure?.code === 'cancelled' || output?.failure?.code === 'timeout'
  if (stopped && output.runtime.state === 'ready') environment.push('脚本尚未开始，原环境仍可用。')
  if (output?.runtime.state === 'closed') environment.push(environmentReset)
  if (output?.runtime.state === 'uninitialized')
    environment.push(stopped ? '脚本尚未开始，未创建运行环境。' : 'JS 运行环境尚未初始化。')
  const high = memory && highMemorySummary(memory)
  if (high) environment.push('内存占用较高（' + high + '），请及时释放不再需要的资源。')
  if (environment.length) sections.push('### 运行环境\n- ' + environment.join('\n- '))
  return sections.length ? ['## 执行总结', ...sections].join('\n\n') : ''
}
