import { computed, onScopeDispose, readonly, ref, shallowRef, watch } from 'vue'
import { API_BASE_URL } from '@/config/runtimeConfig'
import { enabledApiCapabilities } from '@/config/apiCapabilities'
import { createAgentRunner } from '@/core/agent/loop/agentRun'
import { captureBackgroundContext } from '@/core/agent/prompts/backgroundContext'
import { createAgentSessions } from '@/core/agent/session/agentSessions'
import { AgentClient } from '@/core/agent/transport/AgentClient'
import { MODULE_NAMES, type ModuleMap, type ModuleRegistry } from './ModuleRegistry'

/**
 * 每个编辑器实例创建一个 Agent 模块。所有会话共用客户端、存储队列和执行循环。
 * runner 统一管理一次发送从保存输入到模型和工具执行结束的全过程。
 * sessions 管理会话及其消息，用户切换会话只改变界面正在读取的对象。
 */
export function createUnifiedAgentModule(registry: ModuleRegistry) {
  const user = registry.get<ModuleMap['user']>(MODULE_NAMES.USER)
  const config = registry.get<ModuleMap['config']>(MODULE_NAMES.CONFIG)
  const project = registry.get<ModuleMap['project']>(MODULE_NAMES.PROJECT)

  // 能力开关在模块创建时确定，账户和工程状态则随编辑器变化。
  const enabled = enabledApiCapabilities.has('agent')
  // 身份失效后要等账户 ID 变化才能重新使用。刷新同一账户的余额不会解除限制。
  const identityInvalid = ref(false)
  // 作用域一旦释放，之前持有模块引用的调用方也不能再发起请求。
  const disposed = ref(false)
  const userId = computed(() => user.currentUser.value?.id ?? '')
  // 生成用户消息的背景快照需要工程设置和时间轴都已就绪。
  const projectReady = computed(
    () => project.isProjectSettingsReady.value && project.isProjectTimelineReady.value,
  )
  // 由会话模块统一管理内存消息、附件和持久化队列。
  const sessions = createAgentSessions(
    () => ({ userId: userId.value, projectId: config.projectId.value }),
    () => captureBackgroundContext(registry),
  )
  // ready 只判断工程能否使用 Agent。是否正在运行、是否在等用户回答由提交入口判断。
  const ready = computed(() =>
    Boolean(
      enabled &&
        !disposed.value &&
        !identityInvalid.value &&
        userId.value &&
        config.projectId.value &&
        projectReady.value &&
        !sessions.api.historyLoading.value &&
        !sessions.api.storageError.value,
    ),
  )

  // 连接按需建立。跨工程时关闭旧连接，下次连接再读取当前工程 ID。
  const client = new AgentClient({
    onSettlement: sessions.onSettlement,
    url: () => {
      if (!ready.value) throw new Error('PROJECT_NOT_READY')
      const url = new URL('/api/agent/ws', API_BASE_URL || globalThis.location.origin)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      url.searchParams.set('project_id', config.projectId.value)
      return url.toString()
    },
  })
  // 客户端每次推送完整的只读快照，界面只需跟踪快照替换。
  const connection = shallowRef(client.connectionState)
  const unsubscribeConnection = client.subscribeConnection((state) => {
    connection.value = state
  })

  const runner = createAgentRunner({ client, sessions, ready })
  // 正在保存的输入也占用当前工程，历史列表和删除操作使用同一个运行归属。
  const { activeSessionId } = runner.api

  /** 先停止运行并清理草稿，再释放当前分区和连接，保留已经写入本地的历史。 */
  function disconnect(reason: string) {
    runner.reset()
    sessions.reset()
    client.close(reason)
  }

  function leaveProject() {
    disconnect('PAGE_LEFT')
  }

  const unsubscribeIdentity = client.subscribeIdentityInvalid(() => {
    identityInvalid.value = true
    disconnect('IDENTITY_INVALID')
  })

  // 只跟踪存储分区和工程就绪状态。余额刷新、会话选择均不会触发重载。
  const stopWatch = watch(
    [userId, config.projectId, projectReady] as const,
    ([id, projectId, isReady], previous) => {
      // 首次进入直接加载。后续变化先同步隔离旧会话，再异步读取新分区。
      if (previous.length) {
        if (id !== previous[0]) {
          identityInvalid.value = false
          disconnect('IDENTITY_CHANGED')
        } else if (projectId !== previous[1] || !isReady) leaveProject()
      }
      if (enabled && id && projectId && isReady && !identityInvalid.value) void sessions.load()
    },
    { immediate: true, flush: 'sync' },
  )
  // 页面离开时断开当前工程。编辑器作用域销毁时还要移除订阅并最终释放客户端。
  globalThis.window?.addEventListener('pagehide', leaveProject)
  onScopeDispose(() => {
    disposed.value = true
    stopWatch()
    leaveProject()
    unsubscribeIdentity()
    unsubscribeConnection()
    globalThis.window?.removeEventListener('pagehide', leaveProject)
    client.dispose()
  })

  // 只向统一 Store 暴露各模块的公开接口，跨模块的清理顺序由这里负责。
  return {
    ready,
    connection: readonly(connection),
    ...sessions.api,
    ...runner.api,
    sessionHistory: readonly(computed(() => sessions.history(activeSessionId.value))),
    deleteSession: (id: string) =>
      sessions.deleteSession(id, activeSessionId.value, runner.discardSession),
    leaveProject,
  }
}

export type UnifiedAgentModule = ReturnType<typeof createUnifiedAgentModule>
