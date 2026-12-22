import { effectHelp } from './effectHelp'
import { createCompute } from './compute'
import { jsHeapLimit } from './memory'
import { createScriptTrace } from './scriptTrace'
import debugGuest from './debugGuest.js?raw'
import { localSignatures, cvConstants } from './computeManifest'
import { newQuickJSAsyncWASMModuleFromVariant, newVariant, Scope } from 'quickjs-emscripten-core'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import wasmUrl from '@jitl/quickjs-wasmfile-release-asyncify/wasm?url'
import guest from './guest.js?raw'
import { signatures, type JsonValue } from './sdk.generated'
import {
  sdkDocument,
  sdkHelp,
  type PrintedValue,
  type Execution,
  type Completion,
  type Request,
  type Response,
} from './protocol'

export async function createVm(
  call: (request: Request) => Promise<Response>,
  print: (items: PrintedValue[]) => void,
  release?: (refs: number[]) => void,
) {
  const variant = import.meta.env.SSR
    ? RELEASE_ASYNC
    : newVariant(RELEASE_ASYNC, { wasmLocation: wasmUrl })
  const wasm = await newQuickJSAsyncWASMModuleFromVariant(variant)
  const runtime = wasm.newRuntime()
  runtime.setMemoryLimit(jsHeapLimit)
  runtime.setMaxStackSize(512 * 1024)
  let deadline = Infinity
  runtime.setInterruptHandler(() => Date.now() >= deadline)
  const ctx = runtime.newContext()
  const trace = createScriptTrace()
  function jsBytes() {
    return runtime
      .computeMemoryUsage()
      .consume((info) => ctx.getProp(info, 'memory_used_size').consume((n) => ctx.getNumber(n)))
  }
  const expired: number[] = []
  function flush() {
    if (expired.length) release?.(expired.splice(0))
  }
  const compute = createCompute((request) => {
    flush()
    return call(request)
  })
  let input = ''
  let activeHelp: Execution['help']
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
      ctx.newAsyncifiedFunction('request', async (name, args, first, second, extra) => {
        const response = await compute.run(
          ctx.getString(name) as Request['name'],
          JSON.parse(ctx.getString(args)),
          [ctx.getNumber(first) || null, ctx.getNumber(second) || null],
          JSON.parse(ctx.getString(extra)),
        )
        return ctx.newString(
          JSON.stringify(response, (_key, value) =>
            typeof value === 'bigint' ? Number(value) : value,
          ),
        )
      }),
    )
    const emit = scope.manage(
      ctx.newFunction('print', (data) => {
        const values: JsonValue[] = JSON.parse(ctx.getString(data))
        print(
          values.map((value) =>
            typeof value === 'string' ? { type: 'text', text: value } : { type: 'json', value },
          ),
        )
      }),
    )
    const read = scope.manage(ctx.newFunction('input', () => ctx.newString(input)))
    // 只将请求的页面送进 QuickJS。帮助文档不占用每份脚本的输入和 JS 堆。
    const readHelp = scope.manage(
      ctx.newFunction('readHelp', (key) => {
        if (!activeHelp) return ctx.undefined
        const name = ctx.getString(key)
        if (name === 'all') return ctx.newString(sdkDocument(activeHelp))
        if (Object.hasOwn(activeHelp.pages, name)) return ctx.newString(activeHelp.pages[name]!)
        const page = activeHelp.pages['effects.compile'] ? effectHelp(name) : undefined
        return page === undefined ? ctx.undefined : ctx.newString(page)
      }),
    )
    const manifest = scope.manage(
      ctx.newString(
        JSON.stringify({
          signatures: { ...signatures, ...localSignatures },
          constants: cvConstants,
        }),
      ),
    )
    const drop = scope.manage(
      ctx.newFunction('drop', (handle) => {
        const id = ctx.getNumber(handle)
        if (id < 0) expired.push(-id)
        else compute.drop(id)
      }),
    )
    return ctx.unwrapResult(
      ctx.callFunction(
        install,
        ctx.undefined,
        bridge,
        emit,
        read,
        manifest,
        drop,
        readHelp,
        installDebug,
        query,
      ),
    )
  })

  async function run(execution: Execution): Promise<Completion> {
    const script = trace.prepare(execution.source, execution.filename, execution.executionCount)
    if (script.failure) return { closed: false, failure: script.failure }
    activeHelp = execution.help ?? sdkHelp(() => true)
    input = JSON.stringify({
      options: execution.options,
      help: {
        index: activeHelp.index,
        pages: Object.fromEntries(Object.keys(activeHelp.pages).map((key) => [key, true])),
      },
    })
    deadline = execution.deadline
    const result = await ctx.evalCodeAsync(script.program, script.filename, { type: 'global' })
    try {
      if (Date.now() >= deadline)
        return { closed: true, failure: { code: 'timeout', message: '执行超时' } }
      if (runtime.hasPendingJob())
        return { closed: true, failure: { code: 'js_error', message: '脚本留下未完成的异步作业' } }
      if (result.error) {
        const error = ctx.dump(result.error)
        if (error?.name === 'SyntaxError')
          return {
            closed: false,
            failure: trace.attach(
              { code: 'js_syntax', message: String(error.message) },
              error.stack,
            ),
          }
        return {
          closed: true,
          failure: { code: 'memory_exceeded', message: 'QuickJS 无法完成执行' },
        }
      }
      const { closed, failure, stack } = JSON.parse(ctx.getString(result.value)) as Completion & {
        stack?: string
      }
      if (!failure) return { closed }
      trace.attach(failure, stack)
      if (failure.message === 'out of memory')
        return { closed: true, failure: { ...failure, code: 'memory_exceeded' } }
      return { closed, failure }
    } finally {
      flush()
      result.dispose()
      input = ''
      activeHelp = undefined
      deadline = Infinity
    }
  }
  return {
    run,
    usage: () => ({ ...compute.usage(), jsBytes: jsBytes() }),
    dispose() {
      ctx.callFunction(detach, ctx.undefined).dispose()
      detach.dispose()
      ctx.dispose()
      runtime.dispose()
    },
  }
}
