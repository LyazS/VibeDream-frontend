// 只在 QuickJS 内执行。宿主函数、快照标识和原始内建方法只保存在闭包里。
function _install(
  request,
  emit,
  input,
  manifest,
  readHelp,
  available,
  installDebug,
  query,
  isOutOfMemory,
) {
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
  const setRef = WeakMap.prototype.set.bind(refs)
  const errors = new WeakMap()
  const failure = WeakMap.prototype.get.bind(errors)
  const tag = WeakMap.prototype.set.bind(errors)
  const { signatures, constants } = parse(manifest)
  const handles = new WeakMap()
  const getHandle = WeakMap.prototype.get.bind(handles)
  const setHandle = WeakMap.prototype.set.bind(handles)
  const iterator = Symbol.iterator
  const timeline = Symbol('timeline')
  function unpack(obj) {
    if (obj && hasOwn(obj, 'kind') && (obj.kind === 'array' || obj.kind === 'image')) {
      defineProperty(obj, 'released', { value: false, writable: true })
      const value = freeze(
        obj.kind === 'image' ? { width: obj.width, height: obj.height } : create(null),
      )
      setHandle(value, obj)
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
  function encode(value, name, parents = null, extra, path = []) {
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
      if (!extra || name === 'fs.writeText' || (name === 'fs.write' && path.length > 1))
        invalid(resource.kind === 'image' ? (resource.frame ? 'Frame' : 'Mat') : 'NDArray')
      const { slots } = extra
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
    // 仍校验稠密普通数组及数据属性。只从内部 WeakMap 取编号，不读取片段字段。
    const removing = extra && name === 'clip.remove' && array && path.length === 1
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
      if (removing) {
        defineProperty(extra.refs, count++, { value: ref(d.value) || null, enumerable: true })
        continue
      }
      const item = encode(d.value, name, { value, next: parents }, extra, [...path, key])
      if (count) json += ','
      if (!array) json += stringify(key) + ':'
      json += item
      count++
    }
    if (array && count !== value.length) invalid('array hole', [...path, string(count)])
    return removing ? 'null' : json + (array ? ']' : '}')
  }

  // 仅首参由快照身份决定。后续参数（包括可调整的分镜切点）仍按值传递。
  const snapshotFirst = {
    __proto__: null,
    'clip.move': true,
    'clip.resize': true,
    'clip.update': true,
    'clip.split': true,
    'time.resolveCut': true,
    'ai.detectScenes': true,
    'timeline.moveTrack': true,
    'timeline.updateTrack': true,
    'timeline.removeTrack': true,
    'project.update': true,
  }

  function invoke(name, args, resource, action) {
    const { min, max, form } = signatures[name]
    if (!resource && (args.length < min || (max !== null && args.length > max))) {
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
    const extra = {
      __proto__: null,
      slots: [],
      timeline: name === 'media.readVisual' && args[0] === timeline,
      refs: [],
    }
    if (snapshotFirst[name]) {
      const first = ref(args[0]) || null
      extra.refs = name === 'clip.split' ? [first, ref(args[1]) || null] : [first]
      args[0] = null
    } else if (name === 'ai.detectBeats' || name === 'ai.analyzeMusic') {
      // 宿主拒绝把快照当作音频路径或区间。
      extra.refs = [ref(args[0]) || null, args.length > 1 ? ref(args[1]) || null : null]
    }
    if (resource)
      extra[name === 'fs.createVideo' ? 'writer' : 'stream'] = { id: resource.id, action }
    const json = encode(args, name, null, extra)
    const response = parse(request(name, json, encode(extra, name)))
    if (resource && hasOwn(response, 'closed') && response.closed) resource.closed = true
    if (hasOwn(response, 'error')) {
      const info = response.error
      const e = new GuestError(info.message)
      for (const key in info)
        if (hasOwn(info, key)) defineProperty(e, key, { value: info[key], enumerable: true })
      tag(e, info)
      throw e
    }
    if (name === 'cv.release' || name === 'np.release') {
      const handle = getHandle(args[0])
      handle.released = true
    }
    if (hasOwn(response, 'streamId')) {
      const stream = { id: response.streamId, closed: false }
      const { width, height, start, stop } = response.value
      const sampled = hasOwn(response.value, 'step')
      function finish() {
        if (!stream.closed) {
          stream.closed = true
          invoke(name, [], stream, 'return')
        }
        return { done: true }
      }
      const sequence = freeze({
        width,
        height,
        start,
        stop,
        ...(sampled ? { step: response.value.step } : {}),
        [iterator]: () => sequence,
        return: finish,
        next() {
          if (stream.closed) return { done: true }
          try {
            return { done: false, value: invoke(name, [], stream, 'next') }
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
      const writer = { id: response.writerId, closed: false }
      const method =
        (action) =>
        (...values) => {
          if (values.length !== (action === 'write' ? 1 : 0))
            fail('invalid_arguments', '写入器参数错误', name)
          if (writer.closed && action === 'abort') return
          if (writer.closed) fail('invalid_handle', '写入器已关闭', name)
          if (action !== 'write') writer.closed = true
          return invoke(name, values, writer, action)
        }
      return freeze({ write: method('write'), close: method('close'), abort: method('abort') })
    }
    if (hasOwn(response, 'resources')) {
      const item = unpack(response.resources)
      if (name === 'ai.selectSubject' || action === 'next') return { ...response.value, mask: item }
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
  let running = false
  let activeOptions
  defineProperty(global, 'options', { get: () => activeOptions })
  expose('__ptcRun', (fn) => {
    if (running) fail('runtime_busy', '不能重入脚本', 'run_js')
    running = true
    try {
      const options = parse(input())
      activeOptions = options
      const result = fn(options)
      if (result != null && typeof result.then === 'function')
        return '{"failure":{"code":"js_error","message":"脚本不能返回 thenable"}}'
      return '{}'
    } catch (e) {
      const info = failure(e)
      // 原样交还引擎以免在 OOM 后读取用户属性或分配诊断字符串。
      if (!info && isError(e) && isOutOfMemory(e)) throw e
      let message = '脚本抛出了无法显示的异常'
      let stack = ''
      try {
        if (!info) {
          const name = isError(e) && errorName(getPrototypeOf(e))
          message = (name ? name + ': ' : '') + string(e?.message ?? e)
        }
        stack = string(e?.stack ?? '')
      } catch {
        // throw 可以携带无原型对象、代理或抛错的 getter。
      }
      return (
        '{"failure":' +
        encode(info || { code: 'js_error', message }) +
        ',"stack":' +
        stringify(stack) +
        '}'
      )
    } finally {
      activeOptions = undefined
      running = false
    }
  })
  // SDK 注册完毕后只浅冻结 QuickJS 全局对象。
  delete global.globalThis
  freeze(global)
  return () => {
    request = emit = input = readHelp = available = query = isOutOfMemory = undefined
  }
}
