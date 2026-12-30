import { describe, expect, it } from 'vitest'
import {
  getAgentContextUsage,
  summarizeAgentCalls,
  summarizeAgentUsage,
} from '../src/core/agent/runtime/AgentUsage'
import { AgentMessageRole, MessagePartType } from '../src/core/agent/types'
import { textMessage } from '../src/core/agent/session/messages'
import { memoryMetrics } from '../src/core/agent/ptc/shared/memory'

describe('Agent session usage', () => {
  it('displays the two memory limits independently and distinguishes zero from missing data', () => {
    const MiB = 1024 ** 2
    expect(memoryMetrics({})).toEqual([])
    expect(memoryMetrics({ jsBytes: 0, mediaBytes: 104 * MiB })).toEqual([
      { key: 'jsHeap', usedMiB: 0, limitMiB: 64, ratio: 0, high: false },
      { key: 'imagesAndArrays', usedMiB: 104, limitMiB: 256, ratio: 0.40625, high: false },
    ])
    expect(memoryMetrics({ mediaBytes: 208 * MiB })).toEqual([
      { key: 'imagesAndArrays', usedMiB: 208, limitMiB: 256, ratio: 0.8125, high: true },
    ])
    const threshold = Math.ceil(0.8 * 64 * MiB)
    expect(memoryMetrics({ jsBytes: threshold - 1 })).toMatchObject([
      { usedMiB: 51.2, high: false },
    ])
    expect(memoryMetrics({ jsBytes: threshold })).toMatchObject([{ usedMiB: 51.2, high: true }])
  })

  it('separates model errors and cancellations and ignores unrelated or invalid counts', () => {
    const assistant = textMessage(AgentMessageRole.ASSISTANT, '')
    const result = textMessage('tool', '{"subcalls":{"succeeded":3,"failed":1}}')
    result.parts.unshift({ type: MessagePartType.IMAGE, attachmentId: 'preview' })
    expect(
      summarizeAgentCalls([
        { ...assistant, modelCallStatus: 'completed' },
        { ...assistant, modelCallStatus: 'running' },
        { ...assistant, modelCallStatus: 'cancelled' },
        { ...assistant, modelCallStatus: 'failed' },
        { ...result, toolName: 'ask_user' },
        { ...result, toolName: 'ask_user' },
        { ...result, toolName: 'run_js', toolSuccess: true },
        {
          ...textMessage('tool', '{"subcalls":{"succeeded":-10,"failed":"2"}}'),
          toolName: 'run_js',
          toolSuccess: false,
        },
      ]),
    ).toEqual({
      model: { total: 3, failed: 1, cancelled: 1 },
      script: { total: 2, failed: 1, cancelled: 0 },
      subcall: { total: 4, failed: 1, cancelled: 0 },
    })
  })

  it('uses the latest measured call for context rather than cumulative consumption', () => {
    const records = {
      first: {
        usage: { inputTokens: 600, outputTokens: 50, totalTokens: 650 },
        chargedAmount: '0',
        contextWindowTokens: 1000,
      },
      latest: {
        usage: { inputTokens: 700, outputTokens: 100, totalTokens: 800 },
        chargedAmount: '0',
        contextWindowTokens: 1000,
      },
      pending: { usage: null, chargedAmount: null },
    }
    expect(getAgentContextUsage(records)).toEqual({
      usedTokens: 800,
      limitTokens: 1000,
      ratio: 0.8,
    })
    expect(getAgentContextUsage(records, 'first').ratio).toBe(0.65)
    expect(
      getAgentContextUsage(
        {
          ...records,
          notCalled: {
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            chargedAmount: '0',
            contextWindowTokens: 1000,
          },
        },
        'notCalled',
      ).ratio,
    ).toBe(0.8)
    expect(getAgentContextUsage({})).toEqual({ usedTokens: null, limitTokens: null, ratio: null })
    expect(
      getAgentContextUsage({ legacy: { usage: records.latest.usage, chargedAmount: '0' } }).ratio,
    ).toBeNull()
    expect(
      getAgentContextUsage({ over: { ...records.latest, contextWindowTokens: 500 } }).ratio,
    ).toBe(1)
  })

  it('keeps cached input inside input totals and sums charges exactly', () => {
    const result = summarizeAgentUsage({
      first: {
        usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedInputTokens: 8 },
        chargedAmount: '0.00000001',
      },
      second: {
        usage: { inputTokens: 20, outputTokens: 3, totalTokens: 23, cachedInputTokens: 12 },
        chargedAmount: '0.00000002',
      },
    })
    expect(result).toEqual({
      inputTokens: { value: 30, complete: true },
      outputTokens: { value: 5, complete: true },
      cachedInputTokens: { value: 20, complete: true },
      chargedAmount: { value: '0.00000003', complete: true },
    })
  })

  it('distinguishes missing usage, missing cache details and a new session', () => {
    expect(summarizeAgentUsage({}).chargedAmount).toEqual({ value: '0', complete: true })
    const result = summarizeAgentUsage({
      old: { usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 }, chargedAmount: null },
      unknown: { usage: null, chargedAmount: null },
    })
    expect(result.inputTokens).toEqual({ value: 10, complete: false })
    expect(result.outputTokens).toEqual({ value: 2, complete: false })
    expect(result.cachedInputTokens).toEqual({ value: null, complete: false })
    expect(result.chargedAmount).toEqual({ value: null, complete: false })
  })
})
