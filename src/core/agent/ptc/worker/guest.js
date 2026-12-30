// 只在 QuickJS 内执行。宿主函数、快照标识和原始内建方法只保存在闭包里。
function _install(request, emit, input, manifest, drop, readHelp, available, installDebug, query) {
  'use strict'
  const { parse, stringify } = JSON
  const { freeze, defineProperty, getOwnPropertyDescriptor, getPrototypeOf, hasOwn, create } =
    Object
  const { ownKeys } = Reflect
  const { isArray } = Array
  const { isView } = ArrayBuffer
  const { isFinite } = Number
  const { is } = Object
  const { prototype: objectPrototype } = Object
  const { prototype: arrayPrototype } = Array
  const { Error: GuestError, String: string } = globalThis
  // 保留引擎异常类型，不访问脚本对象自定义的 name getter。
  const { isError } = GuestError
  const nativeErrors = new WeakMap()
  for (const ctor of [TypeError, ReferenceError, SyntaxError, RangeError, URIError, EvalError])
    nativeErrors.set(ctor.prototype, ctor.name)
  const errorName = nativeErrors.get.bind(nativeErrors)
  const refs = new WeakMap()
  const ref = WeakMap.prototype.get.bind(refs)
  const remember = WeakMap.prototype.set.bind(refs)
  const errors = new WeakMap()
  const failure = WeakMap.prototype.get.bind(errors)
  const tag = WeakMap.prototype.set.bind(errors)
  const { signatures, constants } = parse(manifest)
  const handles = new WeakMap()
  const getHandle = WeakMap.prototype.get.bind(handles)
  const setHandle = WeakMap.prototype.set.bind(handles)
  const live = create(null)
  const Weak = WeakRef
  const deref = Function.prototype.call.bind(WeakRef.prototype.deref)
  const iterator = Symbol.iterator
  const timeline = Symbol('timeline')
  let epoch = 0
  // 负编号标识主线程快照，正编号标识 Worker 内的像素和数组。
  function setRef(value, id) {
    remember(value, id)
    live[-id] = new Weak(value)
  }
  function sweep() {
    for (const id in live)
      if (!deref(live[id])) {
        drop(+id)
        delete live[id]
      }
  }
  function unpack(obj) {
    if (obj && hasOwn(obj, 'kind') && (obj.kind === 'array' || obj.kind === 'image')) {
      defineProperty(obj, 'released', { value: false, writable: true })
      const value = freeze(
        obj.kind === 'image' ? { width: obj.width, height: obj.height } : create(null),
      )
      setHandle(value, obj)
      live[obj.id] = new Weak(value)
      return value
    }
    if (isArray(obj)) for (let i = 0; i < obj.length; i++) obj[i] = unpack(obj[i])
    return obj
  }
  const modules = create(null)
  const global = globalThis
  const expose = (key, value) => defineProperty(global, key, { value })
  const fail = (code, message, tool, fields = {}) => {
    const e = new GuestError(message)
    defineProperty(e, 'code', { value: code, enumerable: true })
    defineProperty(e, 'tool', { value: tool, enumerable: true })
    for (const key of ownKeys(fields))
      defineProperty(e, key, { value: fields[key], enumerable: true })
    tag(e, { code, message, tool, ...fields })
    throw e
  }

  const identifier = /^[A-Za-z_$][\w$]*$/
  const matches = Function.prototype.call.bind(RegExp.prototype.test)
  function location(path) {
    let result = 'arguments'
    for (let i = 0; i < path.length; i++) {
      const key = string(path[i])
      result += matches(identifier, key)
        ? '.' + key
        : matches(/^(0|[1-9]\d*)$/, key)
          ? '[' + key + ']'
          : '[' + stringify(key) + ']'
    }
    return result
  }

  // 不调用 getter 或 toJSON，不让脚本修改过的原型改变跨界的数据。
  function encode(value, name, parents = null, slots, path = []) {
    if (value === timeline && name === 'media.readVisual' && path.length === 1 && path[0] === '0')
      return 'null'
    const invalid = (received, at = path) => {
      const parameter = location(at)
      const expected = '可无损序列化的 JSON 值'
      fail('not_serializable', name + ' 的 ' + parameter + ' 无法序列化，收到 ' + received, name, {
        parameter,
        received,
        expected,
      })
    }
    const resource = getHandle(value)
    if (resource) {
      if (resource.released)
        fail('invalid_handle', location(path) + ' 句柄已释放，请重新获取资源', name, {
          parameter: location(path),
          received: 'released',
          expected: '有效句柄',
        })
      if (name === 'outputText' && resource.kind === 'array' && path.length === 1)
        return encode(resource.meta, name)
      if (!slots || name === 'fs.writeText' || (name === 'fs.write' && path.length > 1))
        invalid(resource.kind === 'image' ? (resource.frame ? 'Frame' : 'Mat') : 'NDArray')
      defineProperty(slots, slots.length, { value: { path, id: resource.id }, enumerable: true })
      return 'null'
    }
    const type = typeof value
    if (
      value === null ||
      type === 'string' ||
      type === 'boolean' ||
      (type === 'number' && isFinite(value) && !is(value, -0))
    )
      return stringify(value)
    if (type !== 'object')
      invalid(
        type === 'number'
          ? is(value, -0)
            ? '-0'
            : string(value)
          : type === 'bigint'
            ? 'BigInt'
            : type,
      )
    for (let p = parents; p; p = p.next) if (p.value === value) invalid('circular')
    const array = isArray(value)
    const proto = getPrototypeOf(value)
    if (array ? proto !== arrayPrototype : proto !== objectPrototype && proto !== null)
      invalid('非普通对象')
    const keys = ownKeys(value)
    let json = array ? '[' : '{'
    let count = 0
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      if (array && key === 'length') continue
      const d = getOwnPropertyDescriptor(value, key)
      if (array && key !== string(count)) {
        if (count < value.length) invalid('array hole', [...path, string(count)])
        invalid('extra property', [...path, key])
      }
      if (typeof key !== 'string') invalid('symbol key', [...path, key])
      if (!d?.enumerable || !hasOwn(d, 'value'))
        invalid(d?.enumerable ? 'accessor' : 'non-enumerable', [...path, key])
      const item = encode(d.value, name, { value, next: parents }, slots, [...path, key])
      if (count) json += ','
      if (!array) json += stringify(key) + ':'
      json += item
      count++
    }
    if (array && count !== value.length) invalid('array hole', [...path, string(count)])
    return json + (array ? ']' : '}')
  }

  function invoke(name, args, writer, stream) {
    const { min, max, form } = signatures[name]
    if (!writer && !stream && (args.length < min || (max !== null && args.length > max))) {
      const count = max === null ? '至少 ' + min : min === max ? string(min) : min + '–' + max
      const expected =
        count +
        ' 个' +
        (name === 'cv.hconcat' || name === 'cv.vconcat' ? '数组' : '') +
        '参数' +
        (form ? ' (' + form + ')' : '')
      fail(
        'invalid_arguments',
        name + ' 需要 ' + expected + '，收到 ' + args.length + ' 个',
        name,
        { parameter: 'arguments.length', received: args.length, expected },
      )
    }
    if (name === 'help') {
      if (!args.length) return readHelp('')
      if (typeof args[0] !== 'string') fail('invalid_arguments', '帮助名称必须是字符串', name)
      const page = args[0] ? readHelp(args[0]) : undefined
      if (page === undefined) fail('unavailable', '未开放该能力', name)
      return page
    }
    if (name === 'outputText') return emit(encode(args, name))
    if ((name === 'fs.write' || name === 'fs.writeText') && isView(args[1]))
      fail('invalid_content_type', '不能直接保存二进制数据', name)
    if (!available(name)) fail('unavailable', '操作未开放', name)
    if (hasOwn(debugNames, name)) return diagnostics[debugNames[name]](...args)
    const slots = []
    const json = encode(args, name, null, slots)
    const extra = { __proto__: null, slots, timeline: args[0] === timeline }
    if (writer) extra.writer = writer
    if (stream) extra.stream = stream
    if (name === 'clip.remove' && isArray(args[0])) {
      extra.listRefs = []
      for (let i = 0; i < args[0].length; i++)
        defineProperty(extra.listRefs, i, { value: ref(args[0][i]) || null, enumerable: true })
    }
    sweep()
    const response = parse(
      request(name, json, ref(args[0]) || 0, ref(args[1]) || 0, encode(extra, name)),
    )
    if (hasOwn(response, 'error')) {
      const info = response.error
      const e = new GuestError(info.message)
      for (const key in info)
        if (hasOwn(info, key)) defineProperty(e, key, { value: info[key], enumerable: true })
      tag(e, info)
      throw e
    }
    if (name === 'cv.release' || name === 'np.release') getHandle(args[0]).released = true
    if (hasOwn(response, 'streamId')) {
      const id = response.streamId,
        created = epoch
      const { width, height, start, stop } = response.value
      const sampled = hasOwn(response.value, 'step')
      const step = sampled ? response.value.step : 1
      let done = false
      function checkEpoch() {
        if (created !== epoch) fail('invalid_handle', '分析流已过期', name)
      }
      function finish() {
        checkEpoch()
        if (!done) {
          done = true
          invoke(name, [], undefined, { id, action: 'return' })
        }
        return { done: true }
      }
      const sequence = freeze({
        width,
        height,
        start,
        stop,
        ...(sampled ? { step } : {}),
        [iterator]: () => sequence,
        return: finish,
        next() {
          checkEpoch()
          if (done) return { done: true }
          try {
            const value = invoke(name, [], undefined, { id, action: 'next' })
            done = value.frame + step >= stop
            return { done: false, value }
          } catch (error) {
            // Mat 预算不足等错误也可能发生在宿主取帧成功之后。
            try {
              finish()
            } catch {
              /* 保留原始错误 */
            }
            throw error
          }
        },
      })
      return sequence
    }
    if (hasOwn(response, 'writerId')) {
      const id = response.writerId,
        created = epoch
      let closed = false
      const method =
        (action) =>
        (...values) => {
          if (created !== epoch) fail('invalid_handle', '写入器已过期', name)
          if (values.length !== (action === 'write' ? 1 : 0))
            fail('invalid_arguments', '写入器参数错误', name)
          if (closed && action === 'abort') return
          if (closed) fail('invalid_handle', '写入器已关闭', name)
          if (action !== 'write') closed = true
          return invoke(name, values, { id, action })
        }
      return freeze({ write: method('write'), close: method('close'), abort: method('abort') })
    }
    if (hasOwn(response, 'resources')) {
      const item = unpack(response.resources)
      if (name === 'ai.selectSubject' || stream) return { ...response.value, mask: item }
      return item
    }
    if (hasOwn(response, 'links')) {
      for (let i = 0; i < response.links.length; i++) {
        const link = response.links[i]
        let node = response.value
        for (let j = 0; j < link.path.length; j++) node = node[link.path[j]]
        setRef(node, link.ref)
      }
    }
    if (hasOwn(response, 'ref')) setRef(response.value, response.ref)
    return hasOwn(response, 'value') ? response.value : undefined
  }
  const diagnostics = installDebug({
    getHandle,
    fail,
    query: (op, id) => query(op, id),
    sweep,
  })
  const debugNames = create(null)
  for (const name in signatures) {
    const parts = name.split('.')
    if (parts[0] === 'debug') debugNames[name] = parts[1]
    const fn = freeze((...args) => invoke(name, args))
    if (parts.length === 1) expose(name, fn)
    else {
      const group = (modules[parts[0]] ??= create(null))
      if (parts.length === 2) group[parts[1]] = fn
      else (group[parts[1]] ??= create(null))[parts[2]] = fn
    }
  }
  for (const key in constants) modules.cv[key] = constants[key]
  freeze(modules.np.linalg)
  freeze(modules.np.random)
  modules.media.TIMELINE = timeline
  for (const name in modules) expose(name, freeze(modules[name]))
  expose('state', {})
  let running = false
  let activeOptions
  defineProperty(global, 'options', { get: () => activeOptions })
  expose('__ptcRun', (fn) => {
    if (running) fail('runtime_busy', '不能重入脚本', 'run_js')
    running = true
    try {
      const options = parse(input())
      activeOptions = options
      epoch++
      const result = fn(options)
      if (result != null && typeof result.then === 'function')
        return '{"closed":true,"failure":{"code":"js_error","message":"脚本不能返回 thenable"}}'
      return '{"closed":false}'
    } catch (e) {
      const info = failure(e)
      const code = 'js_error'
      const name = !info && isError(e) && errorName(getPrototypeOf(e))
      const message = (name ? name + ': ' : '') + string(e?.message ?? e)
      const stack = string(e?.stack ?? '')
      return (
        '{"closed":false,"failure":' +
        encode(info || { code, message }) +
        ',"stack":' +
        stringify(stack) +
        '}'
      )
    } finally {
      sweep()
      activeOptions = undefined
      running = false
    }
  })
  // SDK 注册完毕后只浅冻结 QuickJS 全局对象，state 的内容仍可跨次修改。
  delete global.globalThis
  freeze(global)
  return () => {
    request = emit = input = drop = readHelp = available = query = undefined
  }
}
