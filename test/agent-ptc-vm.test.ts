import { capabilities } from './fixtures/ptc'
import { expect, it, vi } from 'vitest'
import { createScriptHarness } from './fixtures/scriptHarness'
import type { Request } from '@/core/agent/ptc/shared/protocol'

it('executes synchronous SDK calls across Asyncify, isolates locals and retains unforgeable references', async () => {
  const shown: string[] = []
  const host = vi.fn(async (req: Request) => {
    await new Promise((resolve) => setTimeout(resolve, 2))
    if (req.name === 'clip.get') return { value: { id: req.args[0] }, ref: 42 }
    if (!req.refs[0])
      return { error: { code: 'invalid_snapshot' as const, message: 'expired', tool: req.name } }
    return { value: { frames: [18] } }
  })
  const vm = createScriptHarness(host, (text) => shown.push(text))
  const run = (source: string, options = {}) =>
    vm.run({
      capabilities: capabilities(),
      source,
      options,
      filename: '@raw',
      deadline: Date.now() + 5000,
    })
  try {
    expect(
      await run(
        'const c = clip.get(options.id); outputText(c); c.id="edit"; outputText(ai.detectScenes(c).frames); try { ai.detectScenes({...c}) } catch(e){outputText(e.code)};return 123',
        { id: 'a' },
      ),
    ).toEqual({})
    expect(await run('outputText(typeof c,options)')).toEqual({})
    expect(shown).toEqual(['{"id":"a"}\n', '[18]\n', 'invalid_snapshot\n', 'undefined {}\n'])
    expect(await run('const c=1;\nai.detectScenes({})')).toMatchObject({
      failure: { line: 2, code: 'invalid_snapshot' },
    })
    expect(await run('const f = await media.readVisual("/video.mp4", 0)')).toMatchObject({
      failure: { line: 1, code: 'js_syntax' },
    })
    expect(await run('const = ')).toMatchObject({
      failure: { line: 1, code: 'js_syntax' },
    })
    expect(await run('throw Error("oops")')).toMatchObject({
      failure: { line: 1, code: 'js_error' },
    })
    expect(await run('Promise.resolve().then(()=>clip.get("late"))')).toMatchObject({
      failure: { code: 'js_error' },
    })
    expect(host).toHaveBeenCalledTimes(4)
  } finally {
    vm.dispose()
  }
})

it('hides globalThis and freezes the guest global and allows a local state binding', async () => {
  const emit = vi.fn()
  const vm = createScriptHarness(vi.fn(), emit)
  const run = (source: string, filename = '@raw') =>
    vm.run({
      capabilities: capabilities(),
      source,
      options: {},
      filename,
      deadline: Date.now() + 5000,
    })
  try {
    expect(await run('const state = 100; Object.prototype.testLeak = 1')).toEqual({})
    expect(await run('globalThis.a = 1')).toMatchObject({
      failure: { code: 'js_error', message: expect.stringContaining('globalThis') },
    })
    // 即使通过其他方式取得全局对象，也不能增加属性或覆盖已有的全局绑定。
    expect(
      await run(
        `const root = Function("return this")()
         outputText(typeof globalThis, Object.isFrozen(root), Reflect.set(root, "a", 1),
                    Reflect.set(root, "Array", null), typeof a)
         outputText(typeof state,typeof ({}).testLeak)`,
        '/check.js',
      ),
    ).toEqual({})
    expect(emit).toHaveBeenNthCalledWith(1, 'undefined true false false undefined\n')
    expect(emit).toHaveBeenNthCalledWith(2, 'undefined undefined\n')
  } finally {
    vm.dispose()
  }
})

it('exposes outputText and outputImage without legacy output bindings or help entries', async () => {
  const shown: string[] = []
  const vm = createScriptHarness(vi.fn(), (text) => shown.push(text))
  try {
    const result = await vm.run({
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
    expect(result).toEqual({})
    expect(shown).toEqual([
      'function true\n',
      'function true\n',
      ...Array(5).fill('undefined false\n'),
    ])
  } finally {
    vm.dispose()
  }
})

it('rejects every SDK global as a binding before any statement, even with limited permissions', async () => {
  const host = vi.fn()
  const emit = vi.fn()
  const vm = createScriptHarness(host, emit)
  const snapshot = capabilities(() => false)
  const run = (source: string) =>
    vm.run({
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
      const result = await run('outputText(1)\n' + declaration)
      expect(result, name).toMatchObject({
        failure: {
          code: 'js_syntax',
          message: expect.stringContaining('“' + name + '”是 PTC SDK 保留的全局名称'),
          line: 2,
          frames: [{ file: '@raw', line: 2, column: 7, snippet: declaration }],
        },
      })
    }
    expect(emit).not.toHaveBeenCalled()
    expect(await run('outputText(typeof state, typeof options)')).toEqual({})
    expect(emit).toHaveBeenCalledWith('undefined object\n')
    expect(host).not.toHaveBeenCalled()
  } finally {
    vm.dispose()
  }
})

it('checks nested declarations and binding patterns, allowing keys, references and aliases', async () => {
  const host = vi.fn()
  const emit = vi.fn()
  const vm = createScriptHarness(host, emit)
  const run = (source: string) =>
    vm.run({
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
      ['const {nested: [,{timeline = 1}]} = row', 'timeline'],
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
      const state = 1; const {clip: item, state: fallback = state} = image
      const obj = {help, options, [text]: image.outputText()}
      class C { project() { return obj[text] } }
      outputText(item, fallback === state, new C().project())
    `),
    ).toEqual({})
    expect(emit).toHaveBeenCalledWith('2 true 3\n')
  } finally {
    vm.dispose()
  }
})

it('protects bindings, rejects lossy JSON, and exposes only implemented help', async () => {
  const shown: string[] = []
  const vm = createScriptHarness(
    async () => ({ value: null }),
    (text) => shown.push(text),
  )
  const run = (source: string) =>
    vm.run({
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
    ).toEqual({})
    expect(shown).toHaveLength(1)
    expect(shown[0]).toContain('outputImage')
    expect(shown[0]).toContain('type TextWriteResult')
    expect(shown[0]).toMatch(/ undefined undefined undefined undefined function\n$/)
    expect(await run('outputText();outputText("  a\\nb ", "", true, null, {k:[" x ",2]})')).toEqual(
      {},
    )
    expect(shown.slice(1)).toEqual(['\n', '  a\nb   true null {"k":[" x ",2]}\n'])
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
        failure: { code: 'not_serializable' },
      })
    }
    expect(await run('fs.write = null')).toMatchObject({ failure: { code: 'js_error' } })
    expect(
      await run(
        'Object.prototype.toJSON=()=>3; JSON.parse=null; JSON.stringify=null; outputText([],{},null)',
      ),
    ).toEqual({})
    expect(shown.slice(3)).toEqual(['[] {} null\n'])
    expect(await run('return Promise.resolve()')).toMatchObject({
      failure: { code: 'js_error' },
    })
  } finally {
    vm.dispose()
  }
})

it('rejects untyped binary input before dispatch and interrupts synchronous runaway code', async () => {
  const call = vi.fn()
  const vm = createScriptHarness(call, vi.fn())
  try {
    expect(
      await vm.run({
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
        capabilities: capabilities(),
        source: 'for(;;){}',
        options: {},
        deadline: Date.now() + 50,
        filename: 'agent.js',
      }),
    ).toMatchObject({ failure: { code: 'timeout' } })
  } finally {
    vm.dispose()
  }
})

it('discards return values and frees temporary handles in a long synchronous loop', async () => {
  const emit = vi.fn()
  const vm = createScriptHarness(vi.fn(), emit)
  try {
    expect(
      await vm.run({
        source: `
      for(let i=0;i<200;i++){
        const a=np.ones([100,100],"uint8")
        np.release(a)
        if(options!==Function("return options")()) throw Error("options")
      }
      outputText(debug.memory().mediaBytes,help("ai"))
      return 42`,
        capabilities: capabilities(),
        options: { n: 200 },
        deadline: Date.now() + 5000,
        filename: '@raw',
      }),
    ).toEqual({})
    expect(emit).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^0 [\s\S]*ai\.detectScenes\(clip\)[\s\S]*\n$/),
    )
  } finally {
    vm.dispose()
  }
})

it('passes only snapshot identities while preserving edits, cuts, ordinary data and list order', async () => {
  const requests: Request[] = []
  const clips = Array.from({ length: 1000 }, (_, i) => ({ id: 'c' + i, start: i, stop: i + 1 }))
  const vm = createScriptHarness(async (req) => {
    if (req.name === 'timeline.clips')
      return { value: clips, links: clips.map((_, i) => ({ path: [i], ref: i + 1 })) }
    if (req.name === 'timeline.tracks')
      return { value: [{ id: 'track', clips }], links: [{ path: [0], ref: 1001 }] }
    if (req.name === 'project.get') return { value: { name: 'project' }, ref: 1002 }
    if (req.name === 'clip.get') return { value: { id: 'c0' }, ref: 1003 }
    requests.push(req)
    if (req.name === 'ai.detectScenes')
      return { value: { timeBase: 'source', frames: [42] }, ref: 1004 }
    return { value: null }
  }, vi.fn())
  try {
    expect(
      await vm.run({
        capabilities: capabilities(),
        options: {},
        filename: '@raw',
        deadline: Date.now() + 10000,
        source: `
        const all = timeline.clips(), c = clip.get('c0')
        debug.assert(all[999].id === 'c999')
        fs.write('/snapshot.json', c)
        Object.defineProperty(c,'data',{get(){throw Error('accessed')}})
        clip.move(c, {start:5})
        clip.resize(c, {stop:55})
        clip.update(c, {'visual.x':42})
        time.resolveCut(c,'source',15)
        const cuts=ai.detectScenes(c)
        cuts.frames.push(50)
        clip.split(c, cuts)
        const t=timeline.tracks({includeClips:true})[0]
        timeline.updateTrack(t,{name:'other'})
        timeline.moveTrack(t,1)
        timeline.removeTrack(t)
        project.update(project.get(), {name:'new'})
        clip.remove(all)
        clip.remove([all[2],all[0],all[2],{...all[0]},1,{ref:1}])
        for(const bad of [[,all[0]],Object.defineProperty([],0,{enumerable:true,get(){throw Error('getter')}})]) {
          try { clip.remove(bad); debug.assert(false) }
          catch(e) { debug.assert(e.code === 'not_serializable') }
        }
        debug.assert(c.id==='c0' && all[0].start===0 && t.clips.length===1000)
      `,
      }),
    ).toEqual({})
    expect(requests.map(({ name, args }) => [name, args])).toEqual([
      ['fs.write', ['/snapshot.json', { id: 'c0' }]],
      ['clip.move', [null, { start: 5 }]],
      ['clip.resize', [null, { stop: 55 }]],
      ['clip.update', [null, { 'visual.x': 42 }]],
      ['time.resolveCut', [null, 'source', 15]],
      ['ai.detectScenes', [null]],
      ['clip.split', [null, { timeBase: 'source', frames: [42, 50] }]],
      ['timeline.updateTrack', [null, { name: 'other' }]],
      ['timeline.moveTrack', [null, 1]],
      ['timeline.removeTrack', [null]],
      ['project.update', [null, { name: 'new' }]],
      ['clip.remove', [null]],
      ['clip.remove', [null]],
    ])
    expect(requests.slice(1, 11).map((r) => r.refs[0])).toEqual([
      1003, 1003, 1003, 1003, 1003, 1003, 1001, 1001, 1001, 1002,
    ])
    expect(requests[0]!.refs).toEqual([])
    expect(requests[6]!.refs).toEqual([1003, 1004])
    expect(requests[11]!.refs).toEqual(clips.map((_, i) => i + 1))
    expect(requests[12]!.refs).toEqual([3, 1, 3, null, null, null])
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
  const vm = createScriptHarness(
    async (req) => {
      if (req.name === 'media.readVisual') return { value: null, pixels }
      if (req.name === 'ai.selectSubject') {
        expect(req).not.toHaveProperty('imageId')
        expect(req.pixels).toEqual(pixels)
        return { value: { score: 0.75, box: null }, pixels }
      }
      if (req.stream) {
        expect(req.stream.id).toBe('private')
        actions.push(req.stream.action)
        return req.stream.action === 'return'
          ? { value: null }
          : { value: { frame: next++ }, pixels, ...(next === 65 && { closed: true as const }) }
      }
      if (req.name === 'ai.segmentSubject') {
        expect(req.args[1]).toEqual({ frame: 62, mask: null })
        expect(req.pixels).toEqual(pixels)
      }
      next = 60
      return { streamId: 'private', value: { width: 3, height: 2, start: 60, stop: 65 } }
    },
    () => {},
  )
  const run = (source: string) =>
    vm.run({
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
      const pending=ai.segmentPortrait('/a')
      for(let i=0;i<20;i++) for(const {mask} of ai.segmentPortrait('/a')) cv.release(mask)
      debug.assert(debug.memory().mediaBytes===0)
    `),
    ).toEqual({})
    expect(actions.slice(0, 3)).toEqual(['next', 'next', 'return'])
    expect(actions).toHaveLength(103)
    expect(await run('for (const value of pending) outputText(value)')).toMatchObject({
      failure: { code: 'js_error' },
    })
  } finally {
    vm.dispose()
  }
})

it('keeps sampled vision streams private to one script', async () => {
  const actions: string[] = []
  const vm = createScriptHarness(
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
      const pending=ai.faceLandmarks('/a')
    `),
    ).toEqual({})
    expect(actions).toEqual(['next', 'return'])
    expect(await run('pending.next()')).toMatchObject({ failure: { code: 'js_error' } })
  } finally {
    vm.dispose()
  }
})
