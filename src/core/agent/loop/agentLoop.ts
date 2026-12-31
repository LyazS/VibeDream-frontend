import type { QueuedInput } from '../session/agentInput'
import type { AgentSessions } from '../session/agentSessions'
import type { AgentClient } from '../transport/AgentClient'
import type { AgentRun } from './agentRun'
import { callModel } from './callModel'
import { executeToolBatch } from './executeToolBatch'

/** 循环通过会话模块提交消息，工具和模型无需接触存储队列。 */
export interface LoopServices {
  client: AgentClient
  sessions: AgentSessions
  /** 切换账号可继续对话，下一段脚本仍要等待旧脚本完成工程写入与资源释放。 */
  pendingScript?: Promise<void>
  isCurrent: (run: AgentRun) => boolean
  commitQueued: (run: AgentRun, batch: readonly QueuedInput[]) => Promise<void>
}

/**
 * 外层循环一次处理一个任务，内层循环一次处理一轮模型回复及其整批工具调用。
 * 每个任务可以跨越多轮，每轮最多取一批插队消息或一条排队消息。
 * 内层 break 表示当前任务自然结束，交给外层检查排队消息。return 会退出整个运行循环。
 *
 * 插队（steer）用于调整当前任务，整轮结束后即可生效。
 * 排队（followUp）用于追加新任务，只有模型不再调用工具且没有插队消息时才生效。
 * 例如先收到排队消息 C，再收到插队消息 A、B，下一轮会同时带上 A、B。
 * 如果模型仍在调用工具，就继续把工具结果交给模型，C 留到当前任务自然结束。
 *
 * 等待期间用户可能停止运行、切换账号或离开工程，所以异步操作返回后要重新检查
 * isCurrent。仅切换查看的会话不会终止后台运行，始终使用 run 绑定的会话和队列。
 * 停止或异常终止时，由外层 agentRun 的 finish 将尚未提交的消息恢复到原会话草稿。
 */
export async function runLoop(run: AgentRun, services: LoopServices) {
  // 进入循环前，初始输入或用户对 ask_user 的回答已经保存，此时才开放运行中发送。
  run.accepting = true
  const { steer, followUp } = run.queues
  try {
    // 回答 ask_user 后，原会话里可能已有插队消息。排队消息留给外层循环处理。
    let next = steer.splice(0)
    // 外层循环：先执行用户发起的任务，之后每次只启动一个排队任务。
    while (services.isCurrent(run)) {
      // 内层循环：完成当前任务。工具结果和插队消息都可以触发下一轮模型请求。
      while (true) {
        // 出队时固定本轮要处理的消息，整批都不可撤回。每条独立保存，保留原始上下文和附件。
        // 等整批写完再请求一次模型。写入期间新来的插队消息留到下一轮。
        if (next.length) {
          await services.commitQueued(run, next)
          if (!services.isCurrent(run)) return
        }

        // 本地停止后可以立即启动新运行，但旧请求可能还占用服务端的调用槽。
        // 等待期间仍能收到消息。若本轮尚未选中消息，发请求前再检查一次插队队列。
        // 若本轮已经提交了插队消息或排队任务，就不再追加第二批。
        await services.client.waitForIdle()
        if (!services.isCurrent(run)) return
        if (!next.length && steer.length) {
          next = steer.splice(0)
          await services.commitQueued(run, next)
          if (!services.isCurrent(run)) return
        }

        // callModel 等助手回复写入成功才返回 'final' 或工具批次。保存期间仍可入队和撤回，
        // 所以等它返回后再检查队列。运行中断时可能没有返回值，直接退出两层循环。
        const turn = await callModel(run, services, next.length)
        if (turn === undefined || !services.isCurrent(run)) return

        if (turn !== 'final') {
          // 先处理完整批次，避免在工具调用和对应结果之间插入用户消息。
          // ask_user 需要明确回答，直接退出两层循环，保留队列供回答后恢复。
          if ((await executeToolBatch(run, services, turn)) === 'waiting') return
          if (!services.isCurrent(run)) return
        }

        // 工具执行后即使没有插队消息，也要让模型读取结果。只有模型已给出最终回复，
        // 且没有新的插队消息时，当前任务才结束。
        next = steer.splice(0)
        if (turn === 'final' && !next.length) break
      }

      // 内层已经确认没有插队消息。若有排队消息，立即进入下一个任务并提交它，
      // 不在选中和开始写入之间等待。新任务重新获取供应商配置，沿用本会话的 PTC 环境。
      const task = followUp.shift()
      if (!task) return
      next = [task]
      run.provider = undefined
    }
  } finally {
    // 所有退出路径都要关闭入队入口。最后一次判空和关闭入口之间不能加入 await，
    // 否则可能在循环已决定退出、外层尚未释放运行权时，接收一条无人处理的消息。
    run.accepting = false
  }
}
