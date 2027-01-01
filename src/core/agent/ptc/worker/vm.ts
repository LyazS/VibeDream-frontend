import { sdkHelp } from '../sdk/help'
import { validCapabilities } from '../shared/capabilitySnapshot'
import { effectHelp } from '../sdk/effectHelp'
import { createCompute } from './compute'
import { jsHeapLimit } from '../shared/memory'
import { createScriptTrace } from './scriptTrace'
import debugGuest from './debugGuest.js?raw'
import { cvConstants } from '../shared/computeManifest'
import { newQuickJSAsyncWASMModuleFromVariant, newVariant, Scope } from 'quickjs-emscripten-core'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import wasmUrl from '@jitl/quickjs-wasmfile-release-asyncify/wasm?url'
import guest from './guest.js?raw'
import type { JsonValue, RunErrorCode } from '../shared/sdk.generated'
import {
  sdkSignatures,
  type Execution,
  type Completion,
  type Request,
  type Response,
} from '../shared/protocol'

export async function createVm(
  call: (request: Request) => Promise<Response>,
  emitText: (text: string) => void,
) {
  const variant = import.meta.env.SSR
    ? RELEASE_ASYNC
    : newVariant(RELEASE_ASYNC, { wasmLocation: wasmUrl })
  // 定制 Asyncify 直接检查异常对象的引擎标记。脚本属性和历史拒绝次数均不参与判断。
  let errorCode!: (value: number) => RunErrorCode
  const wasm = await newQuickJSAsyncWASMModuleFromVariant({
    ...variant,
    async importFFI() {
      const FFI = await variant.importFFI()
      return class extends FFI {
        constructor(module: ConstructorParameters<typeof FFI>[0]) {
          super(module)
          errorCode = module.cwrap('LC_RunErrorCode', 'string', ['number'])
        }
      }
    },
  })
  const runtime = wasm.newRuntime()
  runtime.setMemoryLimit(jsHeapLimit)
  runtime.setMaxStackSize(512 * 1024)
  let deadline = Infinity
  runtime.setInterruptHandler(() => Date.now() >= deadline)
  const ctx = runtime.newContext()
  const trace = createScriptTrace()
  function jsBytes() {
    // 定制 Asyncify 包用 malloc_size 执行限额。memory_used_size 只估算 JS 对象大小。
    return runtime
      .computeMemoryUsage()
      .consume((info) => ctx.getProp(info, 'malloc_size').consume((n) => ctx.getNumber(n)))
  }
  const compute = createCompute(call)
  let input = ''
  let active:
    | {
        capabilities: Execution['capabilities']
        methods: ReadonlySet<string>
        help?: ReturnType<typeof sdkHelp>
      }
    | undefined
  const detach = Scope.withScope((scope) => {
    const install = scope.manage(ctx.unwrapResult(ctx.evalCode('(' + guest + ')', 'sdk.js')))
    const installDebug = scope.manage(
      ctx.unwrapResult(ctx.evalCode('(' + debugGuest + ')', 'debug.js')),
    )
    const query = scope.manage(
      ctx.newFunction('query', (key, handle) => {
        try {
          const value =
            ctx.getString(key) === 'memory'
              ? { jsBytes: jsBytes(), ...compute.memory() }
              : compute.inspectArray(ctx.getNumber(handle))
          return ctx.newString(JSON.stringify({ value }))
        } catch (e) {
          return ctx.newString(
            JSON.stringify({ error: e instanceof Error ? e.message : '调试失败' }),
          )
        }
      }),
    )
    const bridge = scope.manage(
      ctx.newAsyncifiedFunction('request', async (name, args, metadata) => {
        const response = await compute.run(
          ctx.getString(name) as Request['name'],
          JSON.parse(ctx.getString(args)),
          JSON.parse(ctx.getString(metadata)),
        )
        return ctx.newString(
          JSON.stringify(response, (_key, value) =>
            typeof value === 'bigint' ? Number(value) : value,
          ),
        )
      }),
    )
    const emit = scope.manage(
      ctx.newFunction('outputText', (data) => {
        const values: JsonValue[] = JSON.parse(ctx.getString(data))
        emitText(
          values.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' ') + '\n',
        )
      }),
    )
    const isOutOfMemory = scope.manage(
      ctx.newFunction('isOutOfMemory', (error) =>
        errorCode(error.value) === 'memory_exceeded' ? ctx.true : ctx.false,
      ),
    )
    const read = scope.manage(ctx.newFunction('input', () => ctx.newString(input)))
    // 只将请求的页面送进 QuickJS。帮助文档不占用每份脚本的输入和 JS 堆。
    const readHelp = scope.manage(
      ctx.newFunction('readHelp', (key) => {
        if (!active) return ctx.undefined
        const name = ctx.getString(key)
        const help = (active.help ??= sdkHelp(active.capabilities, active.methods))
        const page = name.startsWith('effect-js')
          ? active.methods.has('effects.compile')
            ? effectHelp(name)
            : undefined
          : help.page(name)
        return page === undefined ? ctx.undefined : ctx.newString(page)
      }),
    )
    const available = scope.manage(
      ctx.newFunction('available', (name) =>
        active?.methods.has(ctx.getString(name)) ? ctx.true : ctx.false,
      ),
    )
    const manifest = scope.manage(
      ctx.newString(
        JSON.stringify({
          signatures: sdkSignatures,
          constants: cvConstants,
        }),
      ),
    )
    return ctx.unwrapResult(
      ctx.callFunction(
        install,
        ctx.undefined,
        bridge,
        emit,
        read,
        manifest,
        readHelp,
        available,
        installDebug,
        query,
        isOutOfMemory,
      ),
    )
  })

  let started = false
  async function run(execution: Execution): Promise<Completion> {
    if (started) throw Error('重复执行')
    started = true
    if (Date.now() >= execution.deadline)
      return { failure: { code: 'timeout', message: '执行超时' } }
    if (!validCapabilities(execution.capabilities)) throw Error('无效的 SDK 能力描述')
    const methods = new Set(execution.capabilities.methods)
    const script = trace.prepare(execution.source, execution.filename)
    if (script.failure) return { failure: script.failure }
    active = { capabilities: execution.capabilities, methods }
    input = JSON.stringify(execution.options)
    deadline = execution.deadline
    let result
    try {
      result = await ctx.evalCodeAsync(script.program, script.filename, { type: 'global' })
      if (Date.now() >= deadline) return { failure: { code: 'timeout', message: '执行超时' } }
      if (result.error) {
        const code = errorCode(result.error.value)
        if (code === 'memory_exceeded') return { failure: { code, message: 'out of memory' } }
        if (code !== 'js_syntax') return { failure: { code, message: 'QuickJS 无法完成执行' } }
        const error = ctx.dump(result.error)
        return { failure: trace.attach({ code, message: String(error.message) }, error.stack) }
      }
      if (runtime.hasPendingJob())
        return { failure: { code: 'js_error', message: '脚本留下未完成的异步作业' } }
      const { failure, stack } = JSON.parse(ctx.getString(result.value)) as Completion & {
        stack?: string
      }
      if (!failure) return {}
      return { failure: trace.attach(failure, stack) }
    } finally {
      result?.dispose()
      input = ''
      active = undefined
      deadline = Infinity
    }
  }
  return {
    run,
    dispose() {
      ctx.callFunction(detach, ctx.undefined).dispose()
      detach.dispose()
      ctx.dispose()
      runtime.dispose()
    },
  }
}
