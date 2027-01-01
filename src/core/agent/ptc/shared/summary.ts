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
      lines.push(`- ${name}，${location(frame)}`)
      if (frame.snippet) lines.push('  源码：' + frame.snippet)
    }
  } else if (origin) {
    const name = origin.functionName
    lines.push('- 位置：' + location(origin) + (name && name !== '<script>' ? '，' + name : ''))
    if (origin.snippet) lines.push('- 源码：' + origin.snippet)
  } else if (line) lines.push('- 位置：' + scriptPath + ':' + line)
  return lines.join('\n')
}

export function executionSummary(output?: RunOutput) {
  return output?.failure
    ? ['## 执行总结', failureText(output.failure, output.scriptPath)].join('\n\n')
    : ''
}
