import { addMoney, type MoneyString } from '@/utils/money'
import type { RunOutput } from '../ptc/shared/sdk.generated'
import { AgentMessageRole, getMessageText, type AgentMessage } from '../types'

export type AgentTokenUsage = {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedInputTokens?: number
}

export type AgentUsageRecord = {
  usage: AgentTokenUsage | null
  chargedAmount: MoneyString | null
  contextWindowTokens?: number
}

export type UsageTotal<T> = { value: T | null; complete: boolean }

// 已提交的工具消息不可变。只缓存计数，避免每次更新都重新解析包含大量输出的脚本结果。
type ScriptStats = { cancelled: boolean; succeeded: number; failed: number }
const scriptStats = new WeakMap<AgentMessage, ScriptStats>()

function readScriptStats(message: AgentMessage): ScriptStats {
  const cached = scriptStats.get(message)
  if (cached) return cached
  const stats = { cancelled: false, succeeded: 0, failed: 0 }
  try {
    const output = JSON.parse(getMessageText(message)) as RunOutput | null
    stats.cancelled = output?.failure?.code === 'cancelled'
    const counts = output?.subcalls
    if (
      counts &&
      Number.isSafeInteger(counts.succeeded) &&
      counts.succeeded >= 0 &&
      Number.isSafeInteger(counts.failed) &&
      counts.failed >= 0
    ) {
      stats.succeeded = counts.succeeded
      stats.failed = counts.failed
    }
  } catch {
    // 参数校验等错误可能只有纯文本，仍可从工具消息确定脚本调用结果。
  }
  scriptStats.set(message, stats)
  return stats
}

/** 只统计当前会话路径上的结果。脚本被跳过时没有结果，轮内执行序号也不参与累加。 */
export function summarizeAgentCalls(messages: readonly AgentMessage[]) {
  const model = { total: 0, failed: 0, cancelled: 0 }
  const script = { total: 0, failed: 0, cancelled: 0 }
  const subcall = { total: 0, failed: 0, cancelled: 0 }
  for (const message of messages) {
    if (message.role === AgentMessageRole.ASSISTANT) {
      const status = message.modelCallStatus
      if (!status || status === 'running') continue
      model.total++
      if (status === 'failed') model.failed++
      if (status === 'cancelled') model.cancelled++
    } else if (message.role === 'tool' && message.toolName === 'run_js') {
      const stats = readScriptStats(message)
      script.total++
      if (stats.cancelled) script.cancelled++
      else if (message.toolSuccess === false) script.failed++
      subcall.total += stats.succeeded + stats.failed
      subcall.failed += stats.failed
    }
  }
  return { model, script, subcall }
}

/** 使用最近一次可确认的上下文快照，而非累计消耗；新调用执行时保留最近的测量值。 */
export function getAgentContextUsage(
  records: Record<string, AgentUsageRecord>,
  latestCallId?: string,
) {
  const candidates = Object.values(records).reverse()
  if (latestCallId && records[latestCallId]) candidates.unshift(records[latestCallId])
  const latest = candidates.find(
    (record) =>
      record.usage !== null &&
      record.usage.totalTokens > 0 &&
      Number.isSafeInteger(record.contextWindowTokens) &&
      Number(record.contextWindowTokens) > 0,
  )
  const usedTokens = latest?.usage?.totalTokens ?? null
  const limitTokens = latest?.contextWindowTokens ?? null
  return {
    usedTokens,
    limitTokens,
    ratio:
      usedTokens !== null && limitTokens !== null
        ? Math.min(1, Math.max(0, usedTokens / limitTokens))
        : null,
  }
}

/** 缺失数据保留为未知；缓存是输入的子集，费用只累加服务端结算金额。 */
export function summarizeAgentUsage(records: Record<string, AgentUsageRecord>) {
  const values = Object.values(records)
  const sumTokens = (field: 'inputTokens' | 'outputTokens' | 'cachedInputTokens') => {
    const known = values.flatMap((record) => {
      const value = record.usage?.[field]
      return value === undefined ? [] : [value]
    })
    return {
      value: values.length && !known.length ? null : known.reduce((sum, value) => sum + value, 0),
      complete: known.length === values.length,
    } satisfies UsageTotal<number>
  }
  const charges = values.flatMap((record) =>
    record.chargedAmount === null ? [] : [record.chargedAmount],
  )
  return {
    inputTokens: sumTokens('inputTokens'),
    outputTokens: sumTokens('outputTokens'),
    cachedInputTokens: sumTokens('cachedInputTokens'),
    chargedAmount: {
      value: values.length && !charges.length ? null : charges.reduce(addMoney, '0'),
      complete: charges.length === values.length,
    } satisfies UsageTotal<MoneyString>,
  }
}
