import { expect, it, vi } from 'vitest'
import { createVm } from '@/core/agent/ptc/vm'
import type { Request } from '@/core/agent/ptc/protocol'
import type { Shown } from '@/core/agent/ptc/sdk.generated'

it('executes synchronous SDK calls across Asyncify, isolates locals and retains unforgeable references', async () => {
  const shown: Shown[] = []
  const host = vi.fn(async (req: Request) => {
    await new Promise((resolve) => setTimeout(resolve, 2))
    if (req.name === 'clip.get') return { value: { id: req.args[0] }, ref: 42 }
    if (!req.refs[0])
      return { error: { code: 'invalid_snapshot' as const, message: 'expired', tool: req.name } }
    return { value: { frames: [18] } }
  })
  const vm = await createVm(host, (items) => shown.push(...items))
  const run = (source: string, options = {}) =>
    vm.run({ source, options, filename: '@raw', deadline: Date.now() + 5000 })
  try {
    expect(
      await run(
        'const c = clip.get(options.id); state.c=c; state.fn=ai.detectScenes; print(c); c.id="edit"; return 123',
        { id: 'a' },
      ),
    ).toEqual({ closed: false })
    expect(
      await run(
        'print(typeof c,options,state.fn(state.c).frames); try { ai.detectScenes({...state.c}) } catch(e){print(e.code)}',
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

it('protects bindings, rejects lossy JSON, and exposes only implemented help', async () => {
  const shown: Shown[] = []
  const vm = await createVm(
    async () => ({ value: null }),
    (items) => shown.push(...items),
  )
  const run = (source: string) =>
    vm.run({ source, options: {}, filename: 'agent.js', deadline: Date.now() + 5000 })
  try {
    expect(
      await run(
        'print(help(), help("fs.write"), typeof fetch,typeof require,typeof window, typeof process,typeof show)',
      ),
    ).toEqual({ closed: false })
    expect(shown[0]).toMatchObject({ text: expect.stringContaining('show') })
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
      expect(await run('const a={};print(' + v + ')'), v).toMatchObject({
        closed: false,
        failure: { code: 'not_serializable' },
      })
    }
    expect(await run('fs.write = null')).toMatchObject({ failure: { code: 'js_error' } })
    expect(
      await run(
        'Object.prototype.toJSON=()=>3; JSON.parse=null; JSON.stringify=null; print([],{},null)',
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

it('advertises run_js strings without single-character patterns to the model', async () => {
  const { createPtcEntry } = await import('@/core/agent/ptc/entry')
  const entry = createPtcEntry()
  const runJs = entry.definitions.find((tool) => tool.name === 'run_js')
  expect(entry.prompt).toContain('不要使用 await')
  expect(entry.prompt).toContain('/__internal__/skills/segmentation/SKILL.md')
  expect(entry.prompt).toContain('fs.readText')
  expect(entry.prompt).not.toContain('multi-subject.md')
  expect(runJs?.description).toContain('顶层 await')
  expect(runJs?.parameters).toHaveProperty(
    'properties.script.description',
    expect.stringContaining('不要使用 await'),
  )
  for (const field of ['description', 'script']) {
    expect(runJs?.parameters).toHaveProperty(`properties.${field}.minLength`, 1)
    expect(runJs?.parameters).not.toHaveProperty(`properties.${field}.pattern`)
  }
})

it('checks outer arguments and never falls back to the legacy tools', async () => {
  const { validate } = await import('@/core/agent/ptc/entry')
  const check = (args: Record<string, unknown>) =>
    validate({
      name: 'run_js',
      id: 'run',
      args: { description: '操作', script: 'print(1)', ...args },
    })
  expect(() => check({})).not.toThrow()
  const script = '\n  const a = 1\n  print(a)\n'
  expect(check({ script })?.script).toBe(script)
  expect(() =>
    check({ mode: 'file', script: '/脚本/a.js', options: { v: [1, null, {}] } }),
  ).not.toThrow()
  for (const extra of [
    { description: '' },
    { description: ' ' },
    { script: '' },
    { script: ' \n\t' },
    { mode: 'auto' },
    { script: 'http://host/a.js', mode: 'file' },
    { mode: 'file', script: '/../a.js' },
    { mode: 'file', script: '/__internal__/sdk/main.js' },
    { timeoutMs: 600001 },
    { timeoutMs: 1.5 },
    { options: null },
    { options: [] },
    { options: { v: Infinity } },
    { options: { v: new Uint8Array() } },
    { options: { v: [,] } },
    { userId: 'x' },
    { options: { v: undefined } },
  ])
    expect(() => check(extra)).toThrow('TOOL_ARGUMENTS_INVALID')
  expect(() => validate({ id: 'x', name: 'split_clip', args: {} })).toThrow('TOOL_NOT_FOUND')
})

it('rejects untyped binary input before dispatch and interrupts synchronous runaway code', async () => {
  const call = vi.fn()
  const vm = await createVm(call, vi.fn())
  try {
    expect(
      await vm.run({
        source: 'save("/bytes.txt",new Uint8Array(3))',
        options: {},
        deadline: Date.now() + 1000,
        filename: 'agent.js',
      }),
    ).toMatchObject({ failure: { code: 'invalid_content_type' } })
    expect(call).not.toHaveBeenCalled()
    expect(
      await vm.run({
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
  const print = vi.fn()
  const vm = await createVm(vi.fn(), print)
  try {
    for (let i = 1; i <= 200; i++) {
      const source =
        'const n=(state.n??0)+1; state.n=n; if(n!==options.n || options!==globalThis.options) throw Error("options"); return n'
      expect(
        await vm.run({ source, options: { n: i }, filename: '@raw', deadline: Date.now() + 1000 }),
      ).toEqual({ closed: false })
    }
    expect(print).not.toHaveBeenCalled()
    await vm.run({
      source: 'print(state.n,help("ai"))',
      options: {},
      deadline: Date.now() + 1000,
      filename: '@raw',
    })
    expect(print).toHaveBeenCalledWith([
      { type: 'json', value: 200 },
      {
        type: 'text',
        text: 'ai.detectScenes、ai.selectSubject、ai.segmentPortrait、ai.segmentSubject、ai.trackSubject、ai.detectFaces、ai.detectObjects、ai.faceLandmarks、ai.poseLandmarks、ai.handLandmarks、ai.holisticLandmarks',
      },
    ])
  } finally {
    vm.dispose()
  }
})

it('releases unreachable host snapshots and keeps only still referenced snapshots across scripts', async () => {
  const released: number[] = []
  let n = 0
  const vm = await createVm(
    async () => ({ value: { id: 'a' }, ref: ++n }),
    () => {},
    (refs) => released.push(...refs),
  )
  const run = (source: string) =>
    vm.run({ source, options: {}, filename: '@raw', deadline: Date.now() + 5000 })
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
    vm.run({ source, options: {}, filename: '@raw', deadline: Date.now() + 5000 })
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
    expect(await run('for (const value of state.pending) print(value)')).toMatchObject({
      failure: { code: 'invalid_handle' },
    })
  } finally {
    vm.dispose()
  }
})

it('only advertises permitted vision tasks and keeps sampled streams private to one script', async () => {
  const { createPtcEntry } = await import('@/core/agent/ptc/entry')
  const entry = createPtcEntry((name) => name === 'ai.detectFaces')
  for (const text of [
    entry.prompt,
    entry.definitions.find((t) => t.name === 'run_js')!.description,
  ]) {
    expect(text).toContain('ai.detectFaces')
    expect(text).not.toContain('ai.faceLandmarks')
  }
  const actions: string[] = []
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
    vm.run({ source, options: {}, filename: '@raw', deadline: Date.now() + 5000 })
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
    entry.dispose()
  }
})
