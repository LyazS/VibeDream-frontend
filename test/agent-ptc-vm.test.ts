import { capabilities } from './fixtures/ptc'
import { expect, it, vi } from 'vitest'
import { createVm } from '@/core/agent/ptc/worker/vm'
import type { Request } from '@/core/agent/ptc/shared/protocol'
import type { Shown } from '@/core/agent/ptc/shared/sdk.generated'

it('executes synchronous SDK calls across Asyncify, isolates locals and retains unforgeable references', async () => {
  const shown: Shown[] = []
  const host = vi.fn(async (req: Request) => {
    await new Promise((resolve) => setTimeout(resolve, 2))
    if (req.name === 'clip.get') return { value: { id: req.args[0] }, ref: 42 }
    if (!req.refs[0])
      return { error: { code: 'invalid_snapshot' as const, message: 'expired', tool: req.name } }
    return { value: { frames: [18] } }
  })
  let serial = 0
  const vm = await createVm(host, (items) => shown.push(...items))
  const run = (source: string, options = {}) =>
    vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source,
      options,
      filename: '@raw',
      deadline: Date.now() + 5000,
    })
  try {
    expect(
      await run(
        'const c = clip.get(options.id); state.c=c; state.fn=ai.detectScenes; outputText(c); c.id="edit"; return 123',
        { id: 'a' },
      ),
    ).toEqual({ closed: false })
    expect(
      await run(
        'outputText(typeof c,options,state.fn(state.c).frames); try { ai.detectScenes({...state.c}) } catch(e){outputText(e.code)}',
      ),
    ).toEqual({ closed: false })
    expect(shown).toEqual([
      { type: 'json', value: { id: 'a' } },
      { type: 'text', text: 'undefined' },
      { type: 'json', value: {} },
      { type: 'json', value: [18] },
      { type: 'text', text: 'invalid_snapshot' },
    ])
    expect(await run('const c=1;\nai.detectScenes({})')).toMatchObject({
      closed: false,
      failure: { line: 2, code: 'invalid_snapshot' },
    })
    expect(await run('const f = await media.readVisual("/video.mp4", 0)')).toMatchObject({
      closed: false,
      failure: { line: 1, code: 'js_syntax' },
    })
    expect(await run('const = ')).toMatchObject({
      closed: false,
      failure: { line: 1, code: 'js_syntax' },
    })
    expect(await run('throw Error("oops")')).toMatchObject({
      closed: false,
      failure: { line: 1, code: 'js_error' },
    })
    expect(await run('Promise.resolve().then(()=>clip.get("late"))')).toMatchObject({
      closed: true,
      failure: { code: 'js_error' },
    })
    expect(host).toHaveBeenCalledTimes(4)
  } finally {
    vm.dispose()
  }
})

it('hides globalThis and freezes the guest global while keeping state writable across runs', async () => {
  const emit = vi.fn()
  let serial = 0
  const vm = await createVm(vi.fn(), emit)
  const run = (source: string, filename = '@raw') =>
    vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source,
      options: {},
      filename,
      deadline: Date.now() + 5000,
    })
  try {
    expect(await run('state.a = 100; state.add = n => state.a + n')).toEqual({ closed: false })
    expect(await run('globalThis.a = 1')).toMatchObject({
      closed: false,
      failure: { code: 'js_error', message: expect.stringContaining('globalThis') },
    })
    // 即使通过其他方式取得全局对象，也不能增加属性或覆盖已有的全局绑定。
    expect(
      await run(
        `const root = Function("return this")()
         outputText(typeof globalThis, Object.isFrozen(root), Reflect.set(root, "a", 1),
                    Reflect.set(root, "Array", null), typeof a)
         state.a++
         outputText(state.add(1))`,
        '/check.js',
      ),
    ).toEqual({ closed: false })
    expect(emit).toHaveBeenNthCalledWith(1, [
      { type: 'text', text: 'undefined' },
      { type: 'json', value: true },
      { type: 'json', value: false },
      { type: 'json', value: false },
      { type: 'text', text: 'undefined' },
    ])
    expect(emit).toHaveBeenNthCalledWith(2, [{ type: 'json', value: 102 }])
  } finally {
    vm.dispose()
  }
})

it('exposes outputText and outputImage without legacy output bindings or help entries', async () => {
  const shown: Shown[] = []
  let serial = 0
  const vm = await createVm(vi.fn(), (items) => shown.push(...items))
  try {
    const result = await vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source: `
        const names = help("global").split("\\n").map(line=>line.split("(")[0])
        for (const [key, kind] of [
          ["outputText", typeof outputText], ["outputImage", typeof outputImage],
          ["text", typeof text], ["image", typeof image], ["print", typeof print],
          ["show", typeof show], ["save", typeof save]
        ]) {
          outputText(kind, names.includes(key))
        }
      `,
      options: {},
      filename: '@raw',
      deadline: Date.now() + 5000,
    })
    expect(result).toEqual({ closed: false })
    expect(shown).toEqual(
      [true, true, false, false, false, false, false].flatMap((available) => [
        { type: 'text', text: available ? 'function' : 'undefined' },
        { type: 'json', value: available },
      ]),
    )
  } finally {
    vm.dispose()
  }
})

it('rejects every SDK global as a binding before any statement, even with limited permissions', async () => {
  const host = vi.fn()
  const emit = vi.fn()
  let serial = 0
  const vm = await createVm(host, emit)
  const snapshot = capabilities(() => false)
  const run = (source: string) =>
    vm.run({
      executionCount: ++serial,
      source,
      options: {},
      filename: '@raw',
      deadline: Date.now() + 5000,
      capabilities: snapshot,
    })
  try {
    for (const name of [
      'outputText',
      'outputImage',
      'help',
      'state',
      'options',
      'project',
      'time',
      'fs',
      'timeline',
      'clip',
      'effects',
      'media',
      'ai',
      'cv',
      'np',
      'debug',
    ]) {
      const declaration = 'const ' + name + ' = 1'
      const result = await run('state.changed = true; outputText(1)\n' + declaration)
      expect(result, name).toMatchObject({
        closed: false,
        failure: {
          code: 'js_syntax',
          message: expect.stringContaining('“' + name + '”是 PTC SDK 保留的全局名称'),
          line: 2,
          frames: [{ file: '@raw', line: 2, column: 7, snippet: declaration }],
        },
      })
    }
    expect(emit).not.toHaveBeenCalled()
    expect(await run('outputText(typeof state.changed, typeof options)')).toEqual({ closed: false })
    expect(emit).toHaveBeenCalledWith([
      { type: 'text', text: 'undefined' },
      { type: 'text', text: 'object' },
    ])
    expect(host).not.toHaveBeenCalled()
  } finally {
    vm.dispose()
  }
})

it('checks nested declarations and binding patterns, allowing keys, references and aliases', async () => {
  const host = vi.fn()
  const emit = vi.fn()
  let serial = 0
  const vm = await createVm(host, emit)
  const run = (source: string) =>
    vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source,
      options: {},
      filename: '/check.js',
      deadline: Date.now() + 5000,
    })
  try {
    for (const [source, name] of [
      ['if (false) { let clip }', 'clip'],
      ['function f() { var media }', 'media'],
      ['function outputImage() {}', 'outputImage'],
      ['const f = function help() {}', 'help'],
      ['class timeline {}', 'timeline'],
      ['const C = class project {}', 'project'],
      ['const {nested: [,{state = 1}]} = row', 'state'],
      ['for (const {value: time} of items) {}', 'time'],
      ['for (let fs in obj) {}', 'fs'],
      ['items.map(({a: [np]}) => 1)', 'np'],
      ['function f(...cv) {}', 'cv'],
      ['class C { run(options = {}) {} }', 'options'],
      ['const f = ({...debug}) => 1', 'debug'],
      ['try {} catch ({cause: ai}) {}', 'ai'],
      ['const outputText = 1; const clip = 2', 'outputText'],
      [String.raw`const cl\u0069p = 1`, 'clip'],
    ] as const) {
      const result = await run('fs.write("/side-effect.txt", "bad")\r\n' + source)
      expect(result.failure, source).toMatchObject({
        code: 'js_syntax',
        message: expect.stringContaining('“' + name + '”'),
        frames: [{ file: '/check.js', line: 2, snippet: source }],
      })
    }
    expect(host).not.toHaveBeenCalled()
    expect(
      await run(`
      // const media = 1
      const text = "const clip = 1", image = { clip: 2, outputText() { return 3 } }
      const {clip: item, state: fallback = state} = image
      const obj = {help, options, [text]: image.outputText()}
      class C { project() { return obj[text] } }
      outputText(item, fallback === state, new C().project())
    `),
    ).toEqual({ closed: false })
    expect(emit).toHaveBeenCalledWith([2, true, 3].map((value) => ({ type: 'json', value })))
  } finally {
    vm.dispose()
  }
})

it('protects bindings, rejects lossy JSON, and exposes only implemented help', async () => {
  const shown: Shown[] = []
  let serial = 0
  const vm = await createVm(
    async () => ({ value: null }),
    (items) => shown.push(...items),
  )
  const run = (source: string) =>
    vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source,
      options: {},
      filename: 'agent.js',
      deadline: Date.now() + 5000,
    })
  try {
    expect(
      await run(
        'outputText(help("global"), help("fs.write"), typeof fetch,typeof require,typeof window, typeof process,typeof outputImage)',
      ),
    ).toEqual({ closed: false })
    expect(shown[0]).toMatchObject({ text: expect.stringContaining('outputImage') })
    expect(shown[1]).toMatchObject({ text: expect.stringContaining('type TextWriteResult') })
    expect(shown.slice(2).map((i) => 'text' in i && i.text)).toEqual([
      ...Array(4).fill('undefined'),
      'function',
    ])
    for (const v of [
      'NaN',
      'Infinity',
      '-0',
      '{}[1]',
      '[,1]',
      '1n',
      'Symbol()',
      'new Map()',
      'new Uint8Array(1)',
      '()=>{}',
      'Object.assign(a,{a})',
      '{get x(){return 1}}',
    ]) {
      expect(await run('const a={};outputText(' + v + ')'), v).toMatchObject({
        closed: false,
        failure: { code: 'not_serializable' },
      })
    }
    expect(await run('fs.write = null')).toMatchObject({ failure: { code: 'js_error' } })
    expect(
      await run(
        'Object.prototype.toJSON=()=>3; JSON.parse=null; JSON.stringify=null; outputText([],{},null)',
      ),
    ).toEqual({ closed: false })
    expect(shown.slice(-3)).toEqual([[], {}, null].map((value) => ({ type: 'json', value })))
    expect(await run('return Promise.resolve()')).toMatchObject({
      closed: true,
      failure: { code: 'js_error' },
    })
  } finally {
    vm.dispose()
  }
})

it('rejects untyped binary input before dispatch and interrupts synchronous runaway code', async () => {
  const call = vi.fn()
  let serial = 0
  const vm = await createVm(call, vi.fn())
  try {
    expect(
      await vm.run({
        executionCount: ++serial,
        capabilities: capabilities(),
        source: 'fs.write("/bytes.txt",new Uint8Array(3))',
        options: {},
        deadline: Date.now() + 1000,
        filename: 'agent.js',
      }),
    ).toMatchObject({ failure: { code: 'invalid_content_type' } })
    expect(call).not.toHaveBeenCalled()
    expect(
      await vm.run({
        executionCount: ++serial,
        capabilities: capabilities(),
        source: 'for(;;){}',
        options: {},
        deadline: Date.now() + 50,
        filename: 'agent.js',
      }),
    ).toMatchObject({ closed: true, failure: { code: 'timeout' } })
  } finally {
    vm.dispose()
  }
})

it('releases temporary handles through 200 strict bodies and discards their return values', async () => {
  const emitText = vi.fn()
  let serial = 0
  const vm = await createVm(vi.fn(), emitText)
  try {
    for (let i = 1; i <= 200; i++) {
      const source =
        'const n=(state.n??0)+1; state.n=n; if(n!==options.n || options!==Function("return options")()) throw Error("options"); return n'
      expect(
        await vm.run({
          executionCount: ++serial,
          capabilities: capabilities(),
          source,
          options: { n: i },
          filename: '@raw',
          deadline: Date.now() + 1000,
        }),
      ).toEqual({ closed: false })
    }
    expect(emitText).not.toHaveBeenCalled()
    await vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source: 'outputText(state.n,help("ai"))',
      options: {},
      deadline: Date.now() + 1000,
      filename: '@raw',
    })
    expect(emitText).toHaveBeenCalledWith([
      { type: 'json', value: 200 },
      {
        type: 'text',
        text: expect.stringContaining('ai.detectScenes(clip)'),
      },
    ])
  } finally {
    vm.dispose()
  }
})

it('releases unreachable host snapshots and keeps only still referenced snapshots across scripts', async () => {
  const released: number[] = []
  let n = 0
  let serial = 0
  const vm = await createVm(
    async () => ({ value: { id: 'a' }, ref: ++n }),
    () => {},
    (refs) => released.push(...refs),
  )
  const run = (source: string) =>
    vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source,
      options: {},
      filename: '@raw',
      deadline: Date.now() + 5000,
    })
  try {
    expect(await run('state.keep=clip.get("a");clip.get("b")')).toEqual({ closed: false })
    expect(released).toEqual([2])
    expect(await run('delete state.keep')).toEqual({ closed: false })
    expect(released).toEqual([2, 1])
  } finally {
    vm.dispose()
  }
})

it('keeps stream identifiers private, releases only delivered Mats and closes on break', async () => {
  const actions: string[] = []
  const pixels = {
    width: 3,
    height: 2,
    layout: 'gray8' as const,
    data: Uint8Array.of(255, 0, 0, 0, 0, 0),
  }
  let next = 60
  let serial = 0
  const vm = await createVm(
    async (req) => {
      if (req.name === 'media.readVisual') return { value: null, pixels }
      if (req.name === 'ai.selectSubject') {
        expect(req.imageId).toBe(1)
        expect(req.pixels).toEqual([pixels])
        return { value: { score: 0.75, box: null }, pixels }
      }
      if (req.stream) {
        expect(req.stream.id).toBe('private')
        actions.push(req.stream.action)
        return req.stream.action === 'return'
          ? { value: null }
          : { value: { frame: next++ }, pixels }
      }
      if (req.name === 'ai.segmentSubject') {
        expect(req.args[1]).toEqual({ frame: 62, mask: null })
        expect(req.pixels).toEqual([pixels])
      }
      next = 60
      return { streamId: 'private', value: { width: 3, height: 2, start: 60, stop: 65 } }
    },
    () => {},
  )
  const run = (source: string) =>
    vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source,
      options: {},
      filename: '@raw',
      deadline: Date.now() + 5000,
    })
  try {
    expect(
      await run(`
      debug.assert(typeof ai.subjectBox==='undefined' && !help("ai").includes("subjectBox"))
      const f=media.readVisual('/a',62)
      const s=ai.selectSubject(f,{box:[0,0,1,1]})
      cv.release(f)
      debug.assert(s.score===0.75 && s.box===null && s.mask.width===3)
      const stream=ai.segmentSubject('/a',{frame:62,mask:s.mask})
      debug.assert(Object.isFrozen(stream) && !('id' in stream) && stream.start===60)
      for(const {mask,frame} of stream){
        debug.assert(debug.memory().images===2 && mask!==s.mask)
        cv.release(mask)
        if(frame===61) break
      }
      cv.release(s.mask)
      state.pending=ai.segmentPortrait('/a')
      for(let i=0;i<20;i++) for(const {mask} of ai.segmentPortrait('/a')) cv.release(mask)
      debug.assert(debug.memory().mediaBytes===0)
    `),
    ).toEqual({ closed: false })
    expect(actions.slice(0, 3)).toEqual(['next', 'next', 'return'])
    expect(actions).toHaveLength(103)
    expect(await run('for (const value of state.pending) outputText(value)')).toMatchObject({
      failure: { code: 'invalid_handle' },
    })
  } finally {
    vm.dispose()
  }
})

it('keeps sampled vision streams private to one script', async () => {
  const actions: string[] = []
  let serial = 0
  const vm = await createVm(
    async (req) => {
      if (req.name === 'media.readVisual')
        return {
          value: null,
          pixels: { width: 1, height: 1, layout: 'gray8', data: Uint8Array.of(42) },
        }
      if (req.pixels) {
        expect(req.args).toEqual([null])
        return { value: [{ score: 0.8 }] }
      }
      if (req.stream) {
        actions.push(req.stream.action)
        return { value: { frame: 2, items: [] } }
      }
      return { value: { width: 1, height: 1, start: 2, stop: 10, step: 3 }, streamId: 'secret' }
    },
    () => {},
  )
  const run = (source: string) =>
    vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source,
      options: {},
      filename: '@raw',
      deadline: Date.now() + 5000,
    })
  try {
    expect(
      await run(`
      const f=media.readVisual("/a",0)
      debug.assert(ai.detectFaces(f)[0].score===0.8)
      cv.release(f)
      for(const bad of [f,null,{},[f]]) {
        try { ai.detectFaces(bad); throw Error("accepted") }
        catch(e) {debug.assert(e.code==="invalid_handle")}
      }
      const s=ai.poseLandmarks('/a',{start:2,stop:10,step:3})
      debug.assert(Object.isFrozen(s) && !('id' in s) && s.step===3)
      for(const row of s){debug.assert(!('mask' in row));break}
      state.pending=ai.faceLandmarks('/a')
    `),
    ).toEqual({ closed: false })
    expect(actions).toEqual(['next', 'return'])
    expect(await run('state.pending.next()')).toMatchObject({ failure: { code: 'invalid_handle' } })
  } finally {
    vm.dispose()
  }
})
