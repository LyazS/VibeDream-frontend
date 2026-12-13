import type { createToolRuntime } from '../runtime/ToolRuntime'
import type { AgentSessions } from '../session/agentSessions'
import type { AgentClient } from '../transport/AgentClient'
import type { AgentRun } from './agentRun'
import { callModel } from './callModel'
import { executeToolBatch } from './executeToolBatch'

/** 循环通过会话模块提交消息，工具和模型无需接触存储队列。 */
export interface LoopServices {
  client: AgentClient
  sessions: AgentSessions
  tools: ReturnType<typeof createToolRuntime>
  isCurrent: (run: AgentRun) => boolean
  cancel: (run: AgentRun) => void
}

/**
 * 输入已经保存。从模型回复中取出工具调用，按顺序执行，再带着结果请求模型。
 * 无工具调用时结束。遇到有效的 ask_user 时退出，回答会启动新一轮运行。
 */
export async function runLoop(run: AgentRun, services: LoopServices) {
  while (services.isCurrent(run)) {
    const batch = await callModel(run, services)
    if (!batch || !services.isCurrent(run)) return
    // 普通工具失败也会生成结果，下一次模型请求可以据此修正操作。
    if ((await executeToolBatch(run, services, batch)) === 'waiting') return
  }
}
