import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentClient,
  AGENT_PROTOCOL_VERSION,
  type CompletionStream,
} from '../src/core/agent/transport/AgentClient'

class Socket extends EventTarget {
  // 模拟原生连接状态，供客户端判断握手是否完成或连接是否已关闭。
  readyState = 0
  // 当前连接发出的原始帧记录，用于断言启动、取消和心跳行为。
  sent: string[] = []
  /** 记录客户端发出的原始帧，供测试检查。 */
  send(data: string) {
    this.sent.push(data)
  }
  /** 模拟握手成功并发送连接打开事件。 */
  open() {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }
  /** 补齐版本和轮次字段，模拟服务端业务事件。 */
  frame(type: string, fields: Record<string, unknown> = {}, modelCallId = 'turn-1') {
    this.raw(
      JSON.stringify({
        type,
        protocol_version: AGENT_PROTOCOL_VERSION,
        model_call_id: modelCallId,
        ...fields,
      }),
    )
  }
  /** 模拟服务端发送原始文本消息。 */
  raw(data: string) {
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
  /** 模拟连接关闭，保留关闭码和原因供客户端处理。 */
  close(code = 1000, reason = '') {
    this.readyState = 3
    this.dispatchEvent(Object.assign(new Event('close'), { code, reason }))
  }
}
// 每个用例共用的合法请求模板，特殊场景通过复制并覆盖字段构造。
const params = {
  modelCallId: 'turn-1',

  provider: { id: 'dashscope', route_hash: 'a'.repeat(64) },
  messages: [
    { role: 'system' as const, content: 'caller prompt' },
    { role: 'user' as const, content: 'hello' },
  ],
  projectId: 'project-1',
}
// 当前用例创建的模拟连接，在 beforeEach 中重置以隔离连接代次。
let sockets: Socket[]
// 当前用例创建的客户端，afterEach 统一销毁以避免定时器或监听残留。
let clients: AgentClient[]
/** 创建受控连接的客户端，并登记实例以便用例结束清理。 */
function client(options = {}) {
  const c = new AgentClient({
    url: /** 提供固定的测试连接地址。 */ () => 'ws://localhost/api/agent/ws',
    socketFactory: /** 创建并记录模拟 WebSocket，供测试主动驱动事件。 */ () => {
      const s = new Socket()
      sockets.push(s)
      return s as unknown as WebSocket
    },
    ...options,
  })
  clients.push(c)
  return c
}
/** 等待握手后的微任务完成，使启动帧发送可被观察。 */
async function flush() {
  await Promise.resolve()
  await Promise.resolve()
}
/** 发起流式调用并模拟握手及受理，返回可消费的流。 */
async function started(c: AgentClient, signal?: AbortSignal): Promise<CompletionStream> {
  const promise = c.stream(params, { signal })
  sockets.at(-1)!.open()
  await flush()
  sockets.at(-1)!.frame('model_call.started')
  return promise
}
/** 发送正常完成事件，支持指定目标轮次。 */
function complete(socket: Socket, modelCallId = 'turn-1') {
  socket.frame(
    'model_call.completed',
    { message: { role: 'assistant', content: 'hello world' }, usage: null },
    modelCallId,
  )
}
beforeEach(
  /** 初始化虚拟时钟和当前用例的连接、客户端集合。 */ () => {
    vi.useFakeTimers()
    sockets = []
    clients = []
  },
)
afterEach(
  /** 销毁测试客户端并恢复真实时钟。 */ () => {
    clients.forEach(/** 释放单个客户端的连接、监听器和定时器。 */ (c) => c.dispose())
    vi.clearAllTimers()
    vi.useRealTimers()
  },
)

describe('project-scoped single-turn client', /** 组织工程范围内单轮客户端的协议和生命周期测试。 */ () => {
  it('separates reasoning deltas and accepts authoritative complete reasoning without appending it', async () => {
    const stream = await started(client())
    sockets[0].frame('reasoning.delta', { delta: '先分析' })
    sockets[0].frame('reasoning.done')
    sockets[0].frame('text.delta', { delta: '回答' })
    const message = { role: 'assistant', content: '回答', reasoning_content: '先分析，再核对' }
    sockets[0].frame('model_call.completed', { message, usage: null })
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk)
    expect(chunks).toEqual([
      { type: 'reasoning.delta', delta: '先分析' },
      { type: 'reasoning.done', delta: '' },
      { delta: '回答' },
    ])
    expect((await stream.finalCompletion()).message).toEqual(message)
  })
  it.each([null, 1, {}, []])(
    'rejects non-string complete reasoning: %j',
    async (reasoning_content) => {
      const stream = await started(client())
      sockets[0].frame('model_call.completed', {
        message: { role: 'assistant', content: 'reply', reasoning_content },
        usage: null,
      })
      await expect(stream.finalCompletion()).rejects.toMatchObject({ code: 'PROTOCOL_INVALID' })
    },
  )
  it('rejects a reasoning-only completion', async () => {
    const stream = await started(client())
    sockets[0].frame('model_call.completed', {
      message: { role: 'assistant', content: '', reasoning_content: 'still thinking' },
      usage: null,
    })
    await expect(stream.finalCompletion()).rejects.toMatchObject({ code: 'PROTOCOL_INVALID' })
  })
  it('accepts an ordered batch without a fixed call limit', async () => {
    const c = client()
    const tools = [{ name: 'read', description: '', parameters: { type: 'object' } }]
    const pending = c.stream({ ...params, tools })
    sockets[0].open()
    await flush()
    sockets[0].frame('model_call.started')
    const stream = await pending
    const tool_calls = Array.from({ length: 40 }, (_, index) => ({
      id: `call-${index}`,
      name: 'read',
      args: { index },
    }))
    sockets[0].frame('model_call.completed', {
      message: { role: 'assistant', content: '', tool_calls },
      usage: null,
    })
    expect((await stream.finalCompletion()).message.tool_calls).toEqual(tool_calls)
  })

  it.each([
    'empty',
    'duplicate',
    'history_duplicate',
    'unknown',
    'extra_field',
    'invalid_id',
    'invalid_args',
  ])('rejects a %s tool batch before delivery', async (invalid) => {
    const c = client()
    const call = { id: 'next', name: 'read', args: {} }
    const tool_calls =
      invalid === 'empty'
        ? []
        : [
            call,
            invalid === 'duplicate'
              ? call
              : invalid === 'history_duplicate'
                ? { ...call, id: 'previous' }
                : invalid === 'unknown'
                  ? { ...call, id: 'second', name: 'unknown' }
                  : invalid === 'extra_field'
                    ? { ...call, id: 'second', extra: true }
                    : invalid === 'invalid_id'
                      ? { ...call, id: 'bad id' }
                      : { ...call, id: 'second', args: [] },
          ]
    const pending = c.stream({
      ...params,
      tools: [{ name: 'read', description: '', parameters: { type: 'object' } }],
      messages: [
        ...params.messages,
        { role: 'assistant', content: '', tool_calls: [{ ...call, id: 'previous' }] },
        { role: 'tool', content: 'done', tool_call_id: 'previous', name: 'read' },
      ],
    })
    sockets[0].open()
    await flush()
    sockets[0].frame('model_call.started')
    const stream = await pending
    sockets[0].frame('model_call.completed', {
      message: { role: 'assistant', content: '', tool_calls },
      usage: null,
    })
    await expect(stream.finalCompletion()).rejects.toMatchObject({ code: 'PROTOCOL_INVALID' })
  })

  it.each(['model_call.completed', 'model_call.cancelled', 'model_call.failed'])(
    'reports settled usage after local cancellation through %s',
    async (terminal) => {
      const onSettlement = vi.fn()
      const c = client({ onSettlement })
      const controller = new AbortController()
      const stream = await started(c, controller.signal)
      controller.abort()
      await expect(stream.finalCompletion()).rejects.toThrow('MODEL_CALL_CANCELLED')
      const record = {
        usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedInputTokens: 8 },
        chargedAmount: '0.0000156',
        contextWindowTokens: 1000000,
      }
      sockets[0].frame(terminal, {
        ...record,
        ...(terminal === 'model_call.completed'
          ? { message: { role: 'assistant', content: 'finished' } }
          : { code: 'MODEL_CALL_CANCELLED' }),
      })
      expect(onSettlement).toHaveBeenCalledExactlyOnceWith('turn-1', record)
      sockets[0].frame(terminal, record)
      expect(onSettlement).toHaveBeenCalledOnce()
      await c.waitForIdle()
    },
  )

  it.each([
    { chargedAmount: -1 },
    { chargedAmount: '-0.01' },
    { chargedAmount: '1e-8' },
    { chargedAmount: '0.000000001' },
    { contextWindowTokens: 0 },
    { contextWindowTokens: -1 },
    { contextWindowTokens: '1000000' },
    { usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedInputTokens: 11 } },
    { usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedInputTokens: -1 } },
  ])('rejects invalid settlement fields %j', async (fields) => {
    const onSettlement = vi.fn()
    const c = client({ onSettlement })
    const stream = await started(c)
    sockets[0].frame('model_call.completed', {
      message: { role: 'assistant', content: 'reply' },
      usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
      chargedAmount: '0.0000268',
      ...fields,
    })
    await expect(stream.finalCompletion()).rejects.toThrow('PROTOCOL_INVALID')
    expect(onSettlement).not.toHaveBeenCalled()
  })

  it('sends text parts unchanged from a snapshot while completed output stays a string', async () => {
    const c = client()
    const request = {
      ...params,
      messages: [
        {
          role: 'user' as const,
          content: [
            { type: 'text' as const, text: '第一段 ' },
            { type: 'text' as const, text: '\n第二段' },
          ],
        },
      ],
    }
    const pending = c.stream(request)
    request.messages[0].content[0].text = '请求后修改'
    const socket = sockets.at(-1)!
    socket.open()
    await flush()
    expect(JSON.parse(socket.sent[0]).messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: '第一段 ' },
          { type: 'text', text: '\n第二段' },
        ],
      },
    ])
    socket.frame('model_call.started')
    const stream = await pending
    complete(socket)
    expect((await stream.finalCompletion()).message.content).toBe('hello world')
  })
  it.each([
    'model_call.completed',
    'model_call.failed',
    'model_call.cancelled',
    'close',
    'dispose',
  ])('waits for slot release on %s without sending another request', async (terminal) => {
    const c = client()
    await c.waitForIdle()
    const controller = new AbortController()
    const stream = await started(c, controller.signal)
    const idle = c.waitForIdle()
    expect(c.waitForIdle()).toBe(idle)
    const finished = vi.fn()
    void idle.then(finished)
    controller.abort()
    await expect(stream.finalCompletion()).rejects.toThrow('MODEL_CALL_CANCELLED')
    expect(finished).not.toHaveBeenCalled()
    expect(() => c.stream(params)).toThrow('MODEL_CALL_BUSY')
    if (terminal === 'model_call.completed') complete(sockets[0])
    else if (terminal === 'close') c.close()
    else if (terminal === 'dispose') c.dispose()
    else sockets[0].frame(terminal, { code: 'TEST_END' })
    await idle
    expect(finished).toHaveBeenCalledOnce()
    await c.waitForIdle()
    expect(sockets[0].sent.filter((frame) => frame.includes('model_call.start'))).toHaveLength(1)
  })
  it('forwards complete definitions and returns an empty-text tool completion only at terminal', async () => {
    const c = client()
    const tools = [{ name: 'read', description: 'original', parameters: { type: 'object' } }]
    const promise = c.stream({ ...params, tools })
    tools[0].description = 'mutated after call'
    sockets[0].open()
    await flush()
    expect(JSON.parse(sockets[0].sent[0]).tools[0].description).toBe('original')
    sockets[0].frame('model_call.started')
    const stream = await promise
    const message = {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'c1', name: 'read', args: { nested: { value: 1 } } }],
    }
    sockets[0].frame('model_call.completed', { message, usage: null })
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk)
    expect(chunks).toEqual([])
    expect((await stream.finalCompletion()).message).toEqual(message)
  })
  it('forwards caller messages without a separate project context', /** 验证传输层原样发送调用方消息，工程只用于路由。 */ async () => {
    const c = client()
    await started(c)
    const frame = JSON.parse(sockets[0].sent[0])
    expect(frame).toMatchObject({
      protocol_version: 'agent-model-calls-v4',
      project_id: 'project-1',
      messages: params.messages,
      tools: [],
    })
    expect(frame).not.toHaveProperty('context')
    expect(frame).not.toHaveProperty('task_id')
    complete(sockets[0])
  })
  it('reserves the slot synchronously and buffers deltas before iteration', /** 验证同步占用槽位、提前到达增量的缓存及单消费者约束。 */ async () => {
    const c = client()
    const promise = c.stream(params)
    expect(
      /** 尝试第二次调用，验证同步并发拒绝。 */ () => c.stream({ ...params, modelCallId: 'two' }),
    ).toThrow('MODEL_CALL_BUSY')
    sockets[0].open()
    await flush()
    sockets[0].frame('model_call.started')
    sockets[0].frame('text.delta', { delta: 'hello ' })
    sockets[0].frame('text.delta', { delta: 'world' })
    complete(sockets[0])
    const stream = await promise
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk.delta)
    expect(chunks.join('')).toBe('hello world')
    expect(await stream.finalCompletion()).toBe(await stream.finalCompletion())
    expect(
      /** 尝试重复获取迭代器，验证流只允许消费一次。 */ () => stream[Symbol.asyncIterator](),
    ).toThrow('STREAM_ALREADY_CONSUMED')
    expect(JSON.parse(sockets[0].sent[0])).toMatchObject({
      project_id: 'project-1',
      model_call_id: 'turn-1',
    })
  })
  it('returns the stream on acceptance and waits for the terminal result', /** 验证受理后可读取流，完整结果仍须等待成功终态。 */ async () => {
    const c = client()
    const promise = c.stream(params)
    sockets[0].open()
    await flush()
    sockets[0].frame('model_call.started')
    const stream = await promise
    const finished = vi.fn()
    void stream.finalCompletion().then(/** 记录最终结果完成时机。 */ finished)
    sockets[0].frame('text.delta', { delta: 'partial' })
    const iterator = stream[Symbol.asyncIterator]()
    expect(await iterator.next()).toEqual({ value: { delta: 'partial' }, done: false })
    expect(finished).not.toHaveBeenCalled()
    complete(sockets[0])
    expect(await stream.finalCompletion()).toMatchObject({
      modelCallId: 'turn-1',
      message: { content: 'hello world' },
    })
    expect(await iterator.next()).toEqual({ value: undefined, done: true })
  })
  it('does not connect for an already-aborted request', /** 验证已取消的请求不会建立连接。 */ () => {
    const c = client()
    const controller = new AbortController()
    controller.abort()
    expect(
      /** 提交已取消信号的调用，检查同步取消错误。 */ () =>
        c.stream(params, { signal: controller.signal }),
    ).toThrow('MODEL_CALL_CANCELLED')
    expect(sockets).toHaveLength(0)
  })
  it('cancels before send without cancelling another connection waiter', /** 验证发送前取消旧请求不会影响共享握手中的新请求。 */ async () => {
    const c = client()
    const controller = new AbortController()
    const old = c.stream(params, { signal: controller.signal })
    controller.abort()
    await expect(old).rejects.toMatchObject({
      code: 'MODEL_CALL_CANCELLED',
      acceptance: 'not_accepted',
    })
    const next = c.stream({ ...params, modelCallId: 'next' })
    expect(sockets).toHaveLength(1)
    sockets[0].open()
    await flush()
    expect(
      sockets[0].sent.filter(
        /** 筛选启动帧，确认取消请求没有被发送。 */ (s) => s.includes('model_call.start'),
      ),
    ).toHaveLength(1)
    sockets[0].frame('model_call.started', {}, 'next')
    complete(sockets[0], 'next')
    await (await next).finalCompletion()
  })
  it('cancels a sent request before started, retaining the slot through server cleanup', /** 验证发送后取消立即拒绝消费，但保留槽位直到服务端清理结束。 */ async () => {
    const c = client()
    const controller = new AbortController()
    const promise = c.stream(params, { signal: controller.signal })
    sockets[0].open()
    await flush()
    controller.abort()
    await expect(promise).rejects.toMatchObject({
      code: 'MODEL_CALL_CANCELLED',
      acceptance: 'unknown',
    })
    expect(JSON.parse(sockets[0].sent.at(-1)!)).toMatchObject({ type: 'model_call.cancel' })
    expect(/** 取消尚未确认时尝试新调用，验证槽位仍被占用。 */ () => c.stream(params)).toThrow(
      'MODEL_CALL_BUSY',
    )
    sockets[0].frame('model_call.started')
    sockets[0].frame('model_call.status', { status: 'cancelling' })
    expect(/** 收到取消中的状态后再次验证新调用仍被拒绝。 */ () => c.stream(params)).toThrow(
      'MODEL_CALL_BUSY',
    )
    complete(sockets[0])
    const next = c.stream({ ...params, modelCallId: 'next' })
    await flush()
    sockets[0].frame('model_call.started', {}, 'next')
    complete(sockets[0], 'next')
    await (await next).finalCompletion()
  })
  it('consumer break sends cancel and rejects finalCompletion', /** 验证提前退出迭代会发送取消帧并拒绝最终结果。 */ async () => {
    const c = client()
    const stream = await started(c)
    sockets[0].frame('text.delta', { delta: 'draft' })
    for await (const chunk of stream) {
      expect(chunk.delta).toBe('draft')
      break
    }
    await expect(stream.finalCompletion()).rejects.toMatchObject({ code: 'MODEL_CALL_CANCELLED' })
    expect(JSON.parse(sockets[0].sent.at(-1)!)).toMatchObject({ type: 'model_call.cancel' })
    sockets[0].frame('model_call.cancelled', { code: 'MODEL_CALL_CANCELLED' })
  })
  it.each(['model_call.failed', 'model_call.cancelled'])(
    'rejects iteration and final result on %s',
    /** 验证失败或取消事件同时拒绝增量迭代与最终结果。 */
    async (type) => {
      const c = client()
      const stream = await started(c)
      sockets[0].frame('text.delta', { delta: 'partial' })
      sockets[0].frame(type, { code: 'TEST_FAILURE' })
      await expect(stream[Symbol.asyncIterator]().next()).rejects.toMatchObject({
        code: 'TEST_FAILURE',
        acceptance: 'accepted',
      })
      await expect(stream.finalCompletion()).rejects.toMatchObject({ code: 'TEST_FAILURE' })
    },
  )
  it('classifies an unacknowledged disconnect as unknown, without automatic replay', /** 验证未确认受理即断开时结果归类为未知，且不会自动重发。 */ async () => {
    const c = client()
    const promise = c.stream(params)
    sockets[0].open()
    await flush()
    sockets[0].close(1006)
    await expect(promise).rejects.toMatchObject({ code: 'CONNECTION_LOST', acceptance: 'unknown' })
    await vi.advanceTimersByTimeAsync(200000)
    expect(sockets).toHaveLength(1)
  })
  it('isolates old sockets and late turn frames from the next call', /** 验证旧连接及其他轮次的迟到事件不影响新调用。 */ async () => {
    const c = client()
    const stream = await started(c)
    complete(sockets[0])
    await stream.finalCompletion()
    c.close()
    const old = sockets[0]
    const next = c.stream({ ...params, modelCallId: 'next' })
    sockets[1].open()
    await flush()
    sockets[1].frame('model_call.started', {}, 'next')
    old.close(1006)
    old.raw('{invalid')
    sockets[1].frame('model_call.failed', { code: 'OLD' })
    complete(sockets[1], 'next')
    expect((await (await next).finalCompletion()).modelCallId).toBe('next')
  })
  it('closes after 3 business-idle minutes, ignoring heartbeats, and reconnects on demand', /** 验证心跳不延长业务空闲时间，空闲关闭后可按需重新连接。 */ async () => {
    const c = client()
    const stream = await started(c)
    complete(sockets[0])
    await stream.finalCompletion()
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(30000)
      sockets[0].raw('agent.pong')
    }
    await vi.advanceTimersByTimeAsync(30000)
    expect(c.connectionState).toMatchObject({ status: 'disconnected', closeReason: 'IDLE_TIMEOUT' })
    expect(sockets).toHaveLength(1)
    const next = c.stream(params)
    sockets[1].open()
    await flush()
    sockets[1].frame('model_call.started')
    complete(sockets[1])
    await (await next).finalCompletion()
  })
  it('does not idle-close while waiting for output', /** 验证等待模型输出期间不会因业务空闲而关闭连接。 */ async () => {
    const c = client({ heartbeatMs: 600000 })
    const stream = await started(c)
    await vi.advanceTimersByTimeAsync(200000)
    expect(c.connectionState.status).toBe('connected')
    complete(sockets[0])
    await stream.finalCompletion()
  })
  it('reports explicit identity invalidation even while idle', /** 验证空闲连接收到专用关闭码时也通知身份失效。 */ async () => {
    const c = client()
    const callback = vi.fn()
    c.subscribeIdentityInvalid(callback)
    const stream = await started(c)
    complete(sockets[0])
    await stream.finalCompletion()
    sockets[0].close(4001, 'Session revoked')
    expect(callback).toHaveBeenCalledOnce()
    expect(c.connectionState.closeReason).toBe('IDENTITY_INVALID')
  })
  it('keeps handshake failures distinct from identity invalidation', /** 验证握手失败不会误报为明确的身份失效。 */ async () => {
    const c = client()
    const callback = vi.fn()
    c.subscribeIdentityInvalid(callback)
    const p = c.stream(params)
    sockets[0].dispatchEvent(new Event('error'))
    await expect(p).rejects.toMatchObject({ acceptance: 'not_accepted' })
    expect(callback).not.toHaveBeenCalled()
  })
  it('times out cancellation cleanup and allows future on-demand connection', /** 验证取消清理超时会断开连接并释放调用。 */ async () => {
    const c = client()
    const controller = new AbortController()
    const stream = await started(c, controller.signal)
    const idle = c.waitForIdle()
    controller.abort()
    await expect(stream.finalCompletion()).rejects.toThrow('MODEL_CALL_CANCELLED')
    await vi.advanceTimersByTimeAsync(15000)
    expect(c.connectionState.closeReason).toBe('CANCEL_TIMEOUT')
    await idle
  })
  it('rejects malformed successful results and duplicate status without replaying a reply', /** 验证异常成功结果被拒绝，重复状态不会重放旧回复。 */ async () => {
    const c = client()
    let stream = await started(c)
    sockets[0].frame('model_call.completed', {
      message: { role: 'assistant', content: 'partial', extra: true },
      usage: null,
    })
    await expect(stream.finalCompletion()).rejects.toThrow('PROTOCOL_INVALID')
    stream = await started(c)
    sockets[1].frame('model_call.status', { status: 'completed', duplicate: true })
    await expect(stream.finalCompletion()).rejects.toThrow('MODEL_CALL_ALREADY_EXISTS')
  })
  it('makes disposal final and exposes immutable connection state', /** 验证连接状态不可修改，客户端销毁后无法再次调用。 */ () => {
    const c = client()
    const callback = vi.fn()
    const unsubscribe = c.subscribeConnection(callback)
    expect(Object.isFrozen(c.connectionState)).toBe(true)
    unsubscribe()
    c.dispose()
    expect(callback).toHaveBeenCalledOnce()
    expect(/** 尝试调用已销毁客户端，检查同步销毁错误。 */ () => c.stream(params)).toThrow(
      'CLIENT_DISPOSED',
    )
  })
})

it('reports provider changes as a recoverable unaccepted request and reuses the connection', async () => {
  const c = client()
  const pending = c.stream(params)
  sockets[0].open()
  await flush()
  expect(JSON.parse(sockets[0].sent[0])).toMatchObject({
    provider: params.provider,
  })
  const provider = { id: 'other', route_hash: 'b'.repeat(64) }
  sockets[0].frame('request.rejected', { code: 'AGENT_PROVIDER_CHANGED', provider })
  await expect(pending).rejects.toMatchObject({
    code: 'AGENT_PROVIDER_CHANGED',
    acceptance: 'not_accepted',
    provider,
  })
  expect(sockets[0].readyState).toBe(1)
  const next = c.stream({ ...params, modelCallId: 'turn-2', provider })
  await flush()
  sockets[0].frame('model_call.started', {}, 'turn-2')
  const output = await next
  complete(sockets[0], 'turn-2')
  await expect(output.finalCompletion()).resolves.toMatchObject({ modelCallId: 'turn-2' })
  expect(sockets).toHaveLength(1)
})

it.each([true, false])(
  'checks rejected Go references against the snapshot (valid=%s)',
  async (valid) => {
    const c = client()
    const agentSessionId = crypto.randomUUID()
    const reference = 'lcimg_' + crypto.randomUUID()
    const pending = c.stream({
      ...params,
      agentSessionId,
      provider: {
        ...params.provider,
        id: 'opencode',
        image_upload: { id: 'lightcut', max_image_bytes: 1024 },
        opencode: { model: 'test', max_json_bytes: 65536 },
      },
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              image: { reference, providerId: 'lightcut', expiresAt: '2099-01-01' },
            },
          ],
        },
      ],
    })
    const socket = sockets[0]!
    socket.open()
    await flush()
    const frame = JSON.parse(socket.sent[0]!)
    expect(frame).toMatchObject({ agent_session_id: agentSessionId })
    expect(frame.provider).toEqual({ id: 'opencode', route_hash: params.provider.route_hash })
    socket.frame('request.rejected', {
      code: 'AGENT_IMAGE_REFERENCE_INVALID',
      invalid_references: [valid ? reference : 'lcimg_' + crypto.randomUUID()],
    })
    await expect(pending).rejects.toMatchObject(
      valid
        ? { acceptance: 'not_accepted', invalidReferences: [reference] }
        : { code: 'PROTOCOL_INVALID' },
    )
  },
)
