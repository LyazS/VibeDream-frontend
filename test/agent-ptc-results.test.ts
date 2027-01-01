import { expect, it, vi } from 'vitest'
import { installBrowserHarness } from '@/core/evaluation/browserHarness'
import { scriptResult, textMessage } from '@/core/agent/session/messages'
import { buildModelHistory } from '@/core/agent/session/modelHistory'
import { MessagePartType, AgentMessageRole, type AgentMessage } from '@/core/agent/types'
import { failure, invalidResults, mixed, validResults } from './fixtures/ptcResults'

vi.mock('@/router', () => ({ default: {} }))
vi.mock('@/core/managers', () => ({ fileSystemService: {} }))
vi.mock('@/core/agent/ptc/entry', () => ({ createPtcEntry: () => ({}) }))
vi.mock('@/core/unifiedStore', () => ({
  useUnifiedStore: () => ({
    directories: new Map(),
    getHistorySummary: () => ({ currentIndex: -1 }),
    agentToolResults: {
      a: message(mixed, false),
      b: message({ ...mixed, failure }, false),
      c: message(mixed, true),
    },
  }),
}))

function message(output: unknown, toolSuccess?: boolean): AgentMessage {
  return {
    ...textMessage('tool', JSON.stringify(output)),
    toolName: 'run_js',
    toolCallId: 'a',
    toolSuccess,
  }
}

function history(result: AgentMessage) {
  const assistant: AgentMessage = {
    ...textMessage(AgentMessageRole.ASSISTANT, ''),
    modelCallStatus: 'completed',
    parts: [{ type: MessagePartType.TOOL_CALL, tool_call_id: 'a', tool_name: 'run_js', args: {} }],
  }
  return buildModelHistory([assistant, result], new Map()).at(-1)!.content
}

it.each(validResults)('accepts $name in chat history', ({ output, toolSuccess }) => {
  const result = message(output, toolSuccess)
  expect(scriptResult(result)).toEqual(output)
  expect(() => history(result)).not.toThrow()
})

it.each(invalidResults)(
  'omits $name before building the execution summary',
  ({ output, toolSuccess }) => {
    const result = message(output, toolSuccess)
    expect(scriptResult(result)).toBeNull()
    expect(history(result)).toEqual([
      { type: 'text', text: expect.stringContaining('未提供工具调用结果') },
    ])
  },
)

it('keeps mixed text and failure details when image references are missing', () => {
  const result = message({ ...mixed, failure }, false)
  result.parts.unshift({ type: MessagePartType.IMAGE, attachmentId: 'missing' })
  expect(history(result)).toEqual([
    { type: 'text', text: '开始\n' },
    { type: 'text', text: '（历史预览图不可用）' },
    { type: 'text', text: '结束\n' },
    { type: 'text', text: '（历史预览图不可用）' },
    { type: 'text', text: expect.stringContaining('/run.js:5:4') },
  ])
})

it('rechecks the tool status and text even when a part has already been parsed', () => {
  const result = message(mixed, true)
  expect(scriptResult(result)).toEqual(mixed)
  expect(scriptResult({ ...result, toolSuccess: false })).toBeNull()
  const part = result.parts.at(-1)!
  if (part.type !== MessagePartType.TEXT) throw Error()
  part.text = '  {"old":true}'
  expect(scriptResult(result)).toBeNull()
  part.text = 'TOOL_ARGUMENTS_INVALID'
  expect(scriptResult(result)).toBeUndefined()
  expect(history(result)).toEqual([{ type: 'text', text: part.text }])
})

it('preserves explicit success and failure flags in the actual evaluation snapshot', async () => {
  vi.stubGlobal('window', {})
  try {
    const {
      agent: { toolResults },
    } = await installBrowserHarness().snapshot()
    expect(toolResults).toMatchObject({
      a: { toolSuccess: false, parts: [{ type: 'text', text: JSON.stringify(mixed) }] },
      b: {
        toolSuccess: false,
        parts: [{ type: 'text', text: JSON.stringify({ ...mixed, failure }) }],
      },
      c: { toolSuccess: true, parts: [{ type: 'text', text: JSON.stringify(mixed) }] },
    })
  } finally {
    vi.unstubAllGlobals()
  }
})
