import { environmentReset, highMemorySummary, type PtcMemory } from './memory'
import type { Change, RunFailure, RunOutput, ScriptFrame } from './sdk.generated'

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

function inline(value: string) {
  return '`' + value.replaceAll('`', '\\`') + '`'
}

function joinConsecutive(values: string[]) {
  const parts: string[] = []
  for (let i = 0; i < values.length; ) {
    const start = i
    const value = values[i++]!
    while (i < values.length && values[i] === value) i++
    parts.push(i - start === 1 ? value : value + ' × ' + (i - start))
  }
  return parts.join('、')
}

function changeText(change: Change, count = 1) {
  const { paths = [], trackIds, clipIds, undoable, warning } = change
  let text = change.summary
  // 文件写入的摘要已经带有路径。目录创建和批量移动还可能涉及其他路径。
  const included = paths.find((path) => text.endsWith(' ' + path))
  if (included) text = text.slice(0, -included.length) + inline(included)
  const remaining = paths.filter((path) => path !== included)
  if (remaining.length) text += '，路径：' + remaining.map(inline).join('、')
  if (trackIds?.length) text += '，轨道 ID：' + joinConsecutive(trackIds.map(inline))
  if (clipIds?.length) text += '，片段 ID：' + joinConsecutive(clipIds.map(inline))
  if (undoable !== undefined)
    text += '（' + (count > 1 ? '均' : '') + (undoable ? '可撤销' : '不可撤销') + '）'
  if (warning) text += '\n  - 警告：' + warning
  return '- ' + text
}

function changeGroup(change: Change) {
  // 删除轨道的摘要带有各自移除的片段数，需按轨道保留。
  if (change.warning || change.paths?.length || change.tool === 'timeline.removeTrack') return
  if (!change.clipIds?.length && !change.trackIds?.length) return 'summary'
  if (change.clipIds?.length === 1 && !change.trackIds?.length) return 'clipIds'
  if (change.trackIds?.length === 1 && !change.clipIds?.length) return 'trackIds'
}

function channel(change: Change) {
  if (change.tool === 'keyframes.write') return /^更新 (.+) 关键帧$/.exec(change.summary)?.[1]
}

// 只合并相邻的同类记录。保持提交顺序，不改写本地变更和撤销记录。
function changeLines(changes: Change[]) {
  const lines: string[] = []
  for (let i = 0; i < changes.length; ) {
    const start = i
    const first = changes[i++]!
    const group = changeGroup(first)
    const firstChannel = group === 'clipIds' && channel(first)
    const channels = firstChannel ? [firstChannel] : []
    while (group && i < changes.length) {
      const next = changes[i]!
      if (
        next.tool !== first.tool ||
        next.undoable !== first.undoable ||
        changeGroup(next) !== group
      )
        break
      if (firstChannel) {
        const property = channel(next)
        if (!property || next.clipIds![0] !== first.clipIds![0]) break
        channels.push(property)
      } else if (next.summary !== first.summary) break
      i++
    }
    const count = i - start
    if (!group || count === 1) lines.push(changeText(first))
    else if (group === 'summary') {
      lines.push(changeText({ ...first, summary: first.summary + ' × ' + count }))
    } else if (firstChannel) {
      const summary = '更新 ' + joinConsecutive(channels) + ' 关键帧'
      lines.push(changeText({ ...first, summary }, count))
    } else {
      const ids = changes.slice(start, i).map((change) => change[group]![0]!)
      lines.push(changeText({ ...first, [group]: ids }, count))
    }
  }
  return lines
}

/** 只在本批最后一条工具结果中加入当前内存提醒，历史记录不保存瞬时警告。 */
export function executionSummary(output?: RunOutput, memory?: PtcMemory) {
  const sections: string[] = []
  if (output?.failure) sections.push(failureText(output.failure, output.runtime.scriptPath))
  if (output?.changes.length) {
    const title = output.failure ? '### 已提交的工程修改' : '### 工程修改'
    sections.push([title, ...changeLines(output.changes)].join('\n'))
  }
  const environment = []
  if (output?.runtime.state === 'closed') environment.push(environmentReset)
  if (output?.runtime.state === 'uninitialized') environment.push('JS 运行环境尚未初始化。')
  const high = memory && highMemorySummary(memory)
  if (high) environment.push('内存占用较高（' + high + '），请及时释放不再需要的资源。')
  if (environment.length) sections.push('### 运行环境\n- ' + environment.join('\n- '))
  return sections.length ? ['## 执行总结', ...sections].join('\n\n') : ''
}
