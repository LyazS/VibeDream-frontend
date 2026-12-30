# 主编辑器协作约定

## 一个编辑器页面只对应一个工程

[VideoEditor.vue](src/components/views/VideoEditor.vue) 在页面加载时读取一次路由中的工程 ID。打开另一个工程会整页跳转，新页面重新创建 Store、Agent 和 Worker。工程 ID 从空值变为有效值属于首次加载。不要为同一页面内切换工程增加监听器、工程代次或运行环境迁移逻辑。

- **页面与账号**　[UnifiedAgentModule](src/core/modules/UnifiedAgentModule.ts) 在工程设置和时间轴就绪后加载当前账号的历史。页面离开（`pagehide`）、编辑器卸载或账号失效时，统一取消运行、释放会话环境并断开连接。
- **聊天会话**　同一工程可以有多个聊天会话。[Agent 运行循环](src/core/agent/loop/agentRun.ts) 按内存会话对象隔离脚本环境。切换聊天视图保留原会话的状态，删除会话时只释放该会话的环境。
- **异步操作**　保留停止、超时、会话有效性和 Worker 消息代次检查，丢弃失效调用的迟到结果。工程 ID 仍用于历史、附件和资源的归属校验。文件写入及失败恢复由存储层核对工作区和目标版本。
- **回归测试**　验证打开另一个工程时，先让旧页面离开，再创建独立的编辑器实例。验证同页隔离时，切换聊天会话，覆盖取消、释放和迟到结果。参考 [Agent 模块测试](test/agent-module.test.ts) 和 [PTC 会话测试](test/agent-ptc-session.test.ts)。
