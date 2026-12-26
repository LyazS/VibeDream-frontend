import type { ModelMessage } from '../transport/AgentClient'

/** 系统规则保持固定；动态上下文随对应用户消息进入历史。 */
export function buildTextMessages(history: ModelMessage[], prompt: string): ModelMessage[] {
  return [
    {
      role: 'system',
      content: prompt,
    },
    ...history,
  ]
}
