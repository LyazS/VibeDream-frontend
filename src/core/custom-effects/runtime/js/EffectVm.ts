import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  Scope,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core'
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync'
import wasmUrl from '@jitl/quickjs-wasmfile-release-sync/wasm?url'
import type { CustomEffectFrameContext } from '../render-graph/types'
import type { EffectSubjectTracks } from '../../types'
import { collectModules } from './modules'

let engine: Promise<QuickJSWASMModule> | undefined

/** 只共享同步 Wasm 构建。各时间轴项拥有独立的 QuickJS 堆和模块缓存。 */
export function loadEffectEngine(): Promise<QuickJSWASMModule> {
  if (!engine) {
    const variant = import.meta.env.SSR
      ? RELEASE_SYNC
      : newVariant(RELEASE_SYNC, { wasmLocation: wasmUrl })
    engine = newQuickJSWASMModuleFromVariant(variant).catch((error) => {
      engine = undefined
      throw error
    })
  }
  return engine
}

/** 只在宿主侧构造。来宾对象即便含有同名 id 也不会变成资源引用。 */
export class ResourceRef {
  constructor(readonly id: string) {}
}

// 在加载包之前捕获内建函数。逐帧只传数据和序号，旧闭包不持有宿主的轨迹索引。
const FRAME_FACTORY = `query => {
  const { freeze, keys } = Object
  const { parse } = JSON
  const { isSafeInteger } = Number
  return (json, serial) => {
    const ctx = parse(json)
    const tracks = ctx.subjectTracks
    for (const key of keys(tracks)) {
      const sampleAt = frame => {
        if (!isSafeInteger(frame)) throw Error('sampleAt 需要安全整数帧')
        return parse(query(serial, key, frame))
      }
      tracks[key].sampleAt = sampleAt
      tracks[key].sample = delta => {
        if (!isSafeInteger(delta)) throw Error('sample 需要安全整数偏移量')
        return sampleAt(ctx.timelineFrame + delta)
      }
      freeze(tracks[key])
    }
    for (const key of keys(ctx.slots)) freeze(ctx.slots[key])
    freeze(ctx.slots)
    freeze(ctx.params)
    freeze(tracks)
    return freeze(ctx)
  }
}`

// WeakMap 仅存在于宿主持有的闭包内。查找时无需跨 Wasm 边界逐个比较已有资源。
const RESOURCE_INDEX = `(() => {
  const ids = new WeakMap()
  const get = ids.get.bind(ids)
  const isArray = Array.isArray
  const keys = Object.keys
  return { register: ids.set.bind(ids), classify: obj => get(obj) ?? (isArray(obj) ? -1 : keys(obj)) }
})()`

// QuickJS 的 handle.consume 只在回调成功时释放。描述符校验、属性访问都可能抛错。
function withHandle<T>(handle: QuickJSHandle, read: (handle: QuickJSHandle) => T): T {
  try {
    return read(handle)
  } finally {
    handle.dispose()
  }
}

const MAX_HANDLES = 4096
const MAX_ARGUMENT_VALUES = 1_048_576

export class EffectVm {
  private readonly scope = new Scope()
  private readonly runtime: QuickJSRuntime
  private readonly vm: QuickJSContext
  private readonly resources: ResourceRef[] = []
  private handleCount = 0
  private readonly handles = new WeakMap<object, QuickJSHandle>()
  private readonly makeFrame: QuickJSHandle
  private readonly freeze: QuickJSHandle
  private readonly parse: QuickJSHandle
  private readonly register: QuickJSHandle
  private readonly classify: QuickJSHandle
  private readonly readProperty: QuickJSHandle
  private readonly isSync: QuickJSHandle
  private renderFn!: QuickJSHandle
  private state!: QuickJSHandle
  private deadline = 0
  private serial = 0
  private remainingValues = 0
  private tracks?: EffectSubjectTracks
  private phase = 'module'

  constructor(
    engine: QuickJSWASMModule,
    private readonly entry: string,
  ) {
    const own = this.scope.manage
    try {
      this.runtime = own(
        engine.newRuntime({
          memoryLimitBytes: 32 * 1024 * 1024,
          maxStackSizeBytes: 512 * 1024,
          interruptHandler: () => performance.now() > this.deadline,
        }),
      )
      this.deadline = performance.now() + 1000
      const vm = (this.vm = own(this.runtime.newContext()))
      const helper = (source: string) => own(vm.unwrapResult(vm.evalCode(source, '<effect>')))
      this.freeze = helper('Object.freeze')
      this.parse = helper('JSON.parse')
      const index = helper(RESOURCE_INDEX)
      this.register = own(vm.getProp(index, 'register'))
      this.classify = own(vm.getProp(index, 'classify'))
      this.readProperty = helper('(obj, key) => obj[key]')
      this.isSync = helper(`(() => {
        const proto = Object.getPrototypeOf
        const async = proto(async () => {})
        const generator = proto(function* () {})
        const asyncGenerator = proto(async function* () {})
        return fn => {
          const type = proto(fn)
          return type !== async && type !== generator && type !== asyncGenerator
        }
      })()`)
      const query = own(
        vm.newFunction('query', (serial, key, frame) => {
          if (!this.tracks || vm.getNumber(serial) !== this.serial) {
            throw new Error('主体轨迹仅在当前 render 中可用')
          }
          return vm.newString(
            JSON.stringify(this.tracks.sampleAt(vm.getString(key), vm.getNumber(frame))),
          )
        }),
      )
      this.makeFrame = own(this.call(helper(FRAME_FACTORY), query))
    } catch (error) {
      this.close()
      throw error
    }
  }

  initialize(
    files: Record<string, string | Uint8Array>,
    declared: ReadonlySet<string>,
    sdk: object,
  ) {
    const vm = this.vm
    const modules = collectModules(this.entry, files, declared)
    const setup = this.run('module', (scope) => {
      vm.defineProp(vm.global, 'rg', { value: this.expose(sdk, true) })
      this.runtime.setModuleLoader(modules.load, modules.resolve)
      try {
        const result = scope.manage(
          vm.unwrapResult(vm.evalCode(modules.load(this.entry), this.entry, { type: 'module' })),
        )
        const namespace = this.unwrapPromise(scope, result, true)
        const setup = this.getExport(namespace, 'setup')
        this.renderFn = this.getExport(namespace, 'render')
        return setup
      } finally {
        this.runtime.removeModuleLoader()
      }
    })
    this.run('setup', (scope) => {
      const value = scope.manage(this.call(setup))
      this.unwrapPromise(scope, value, false)
      if (vm.typeof(value) === 'undefined') this.state = this.scope.manage(vm.newObject())
      else if (vm.typeof(value) === 'object' && !vm.eq(value, vm.null)) {
        this.state = this.scope.manage(value.dup())
      } else throw new Error('setup() 必须返回对象或 undefined')
    })
  }

  render(context: CustomEffectFrameContext, tracks?: EffectSubjectTracks): void {
    this.tracks = tracks
    try {
      this.run('render', (scope) => {
        const json = scope.manage(this.vm.newString(JSON.stringify(context)))
        const serial = scope.manage(this.vm.newNumber(++this.serial))
        const ctx = scope.manage(this.call(this.makeFrame, json, serial))
        const result = scope.manage(this.call(this.renderFn, ctx, this.state))
        this.unwrapPromise(scope, result, false)
        if (this.vm.typeof(result) !== 'undefined') throw new Error('render() 必须返回 undefined')
      })
    } finally {
      this.tracks = undefined
    }
  }

  close(): void {
    this.tracks = undefined
    this.resources.length = 0
    if (this.scope.alive) this.scope.dispose()
  }

  private getExport(namespace: QuickJSHandle, name: string): QuickJSHandle {
    const handle = this.scope.manage(this.vm.getProp(namespace, name))
    if (this.vm.typeof(handle) !== 'function') throw new Error(`缺少同步命名导出 ${name}()`)
    if (!withHandle(this.call(this.isSync, handle), (result) => this.vm.eq(result, this.vm.true))) {
      throw new Error(`${name}() 必须同步，不支持生成器或返回 Promise 的异步函数`)
    }
    return handle
  }

  private unwrapPromise(scope: Scope, value: QuickJSHandle, module: boolean): QuickJSHandle {
    const state = this.vm.getPromiseState(value)
    if (state.type === 'fulfilled' && state.notAPromise) return value
    if (state.type === 'rejected') {
      if (module) return this.vm.unwrapResult(state)
      scope.manage(state.error)
    }
    if (state.type === 'fulfilled') {
      scope.manage(state.value)
      if (module) return state.value
    }
    throw new Error(module ? '模块求值尚未完成' : '效果回调必须同步，不能返回 Promise')
  }

  private run<T>(phase: string, action: (scope: Scope) => T): T {
    this.phase = phase
    this.deadline = performance.now() + (phase === 'render' ? 150 : 1000)
    this.remainingValues = MAX_ARGUMENT_VALUES
    try {
      return Scope.withScope((scope) => {
        const result = action(scope)
        if (this.runtime.hasPendingJob()) throw new Error('不允许异步作业')
        if (performance.now() > this.deadline) throw new Error('执行超时')
        return result
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const frame =
        error instanceof Error
          ? error.stack
              ?.split('Host:')[0]
              ?.split('\n')
              .find((line) => /\.js:\d+/.test(line) && !line.includes('://'))
          : undefined
      throw new Error(`${phase} · ${frame?.trim() ?? this.entry} · ${message}`)
    } finally {
      this.phase = 'idle'
    }
  }

  private call(fn: QuickJSHandle, ...args: QuickJSHandle[]): QuickJSHandle {
    return this.vm.unwrapResult(this.vm.callFunction(fn, this.vm.undefined, args))
  }

  /** 只向 VM 发布 SDK 和显式返回的句柄。所有宿主方法都绑定到创建时的实例。 */
  private expose(object: object, sdk = false): QuickJSHandle {
    const cached = this.handles.get(object)
    if (cached) return cached
    const vm = this.vm
    if (++this.handleCount > MAX_HANDLES) throw new Error('效果句柄数量超出限制')
    const handle = this.scope.manage(vm.newObject(vm.null))
    this.handles.set(object, handle)
    if ('id' in object && typeof object.id === 'string') {
      withHandle(vm.newNumber(this.resources.length), (index) =>
        this.call(this.register, handle, index).dispose(),
      )
      this.resources.push(new ResourceRef(object.id))
    }
    for (const [name, value] of Object.entries(object)) {
      const property =
        typeof value === 'function'
          ? vm.newFunction(name, (...args) => {
              if (sdk && this.phase !== 'setup') throw new Error(`rg.${name} 必须在 setup() 中调用`)
              if (performance.now() > this.deadline) throw new Error('执行超时')
              const result = value(...args.map((arg) => this.read(arg, 0)))
              if (result === undefined) return
              if (result && typeof result === 'object' && (sdk || name.startsWith('add')))
                return this.expose(result).dup()
              return this.toGuest(result)
            })
          : this.toGuest(value)
      withHandle(property, (child) =>
        vm.defineProp(handle, name, { value: child, enumerable: true }),
      )
    }
    this.call(this.freeze, handle).dispose()
    return handle
  }

  private toGuest(value: unknown): QuickJSHandle {
    return Scope.withScope((scope) =>
      this.call(this.parse, scope.manage(this.vm.newString(JSON.stringify(value)))),
    )
  }

  /** 逐值读取描述符，按 QuickJS 对象身份解析引用。禁止用 toJSON 或同形对象伪造句柄。 */
  private read(value: QuickJSHandle, depth: number): unknown {
    if (depth > 32 || --this.remainingValues < 0) throw new Error('渲染参数过大或存在循环引用')
    if (this.remainingValues % 256 === 0 && performance.now() > this.deadline)
      throw new Error('执行超时')
    const vm = this.vm
    switch (vm.typeof(value)) {
      case 'undefined':
        return undefined
      case 'string':
        return vm.getString(value)
      case 'boolean':
        return vm.eq(value, vm.true)
      case 'number': {
        const number = vm.getNumber(value)
        if (!Number.isFinite(number)) throw new Error('渲染参数必须是有限数字')
        return number
      }
      case 'object':
        break
      default:
        throw new Error('渲染参数仅支持数据和资源句柄')
    }
    if (vm.eq(value, vm.null)) return null
    // 用预先捕获的 Object.keys 枚举描述符。0.32.0 的 getOwnPropertyNames 在
    // Wasm 中每次都会多减一次分配计数，连续渲染几百帧就会误报内存不足。
    return withHandle(this.call(this.classify, value), (kind) => {
      if (vm.typeof(kind) === 'number') {
        const index = vm.getNumber(kind)
        if (index >= 0) return this.resources[index]
        const length = vm.getLength(value)
        if (length === undefined || length > this.remainingValues) throw new Error('渲染数组过大')
        const array: unknown[] = []
        for (let i = 0; i < length; i++) {
          array.push(withHandle(vm.newNumber(i), (key) => this.readField(value, key, depth)))
        }
        return array
      }
      const result: Record<string, unknown> = Object.create(null)
      const length = vm.getLength(kind)!
      if (length > this.remainingValues) throw new Error('渲染对象过大')
      for (let i = 0; i < length; i++) {
        withHandle(vm.getProp(kind, i), (key) => {
          result[vm.getString(key)] = this.readField(value, key, depth)
        })
      }
      return result
    })
  }

  private readField(value: QuickJSHandle, key: QuickJSHandle, depth: number): unknown {
    return withHandle(this.call(this.readProperty, value, key), (field) =>
      this.read(field, depth + 1),
    )
  }
}
