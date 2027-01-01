import { sdkHelp } from '@/core/agent/ptc/sdk/help'
import { capabilities } from './fixtures/ptc'
import { expect, it, vi } from 'vitest'
import { createScriptHarness } from './fixtures/scriptHarness'
import { formatFailure } from '@/core/agent/ptc/shared/formatFailure'
import { localMethods } from '@/core/agent/ptc/shared/computeManifest'

async function setup() {
  const host = vi.fn()
  const output: string[] = []
  const vm = createScriptHarness(host, (text) => output.push(text))
  const run = (source: string, filename = '@raw', snapshot = capabilities()) =>
    vm.run({
      source,
      filename,
      options: {},
      deadline: Date.now() + 5000,
      capabilities: snapshot,
    })
  return { vm, run, host, output }
}

it('keeps native errors and the original script location for nested calls', async () => {
  const { vm, run, host } = await setup()
  try {
    host.mockResolvedValue({ value: { content: '{}' } })
    const parse = 'const back=JSON.parse(fs.readText("/足球位置跟踪.json"));'
    const first = await run('\n'.repeat(31) + parse)
    expect(first.failure).toMatchObject({
      code: 'js_error',
      message: "SyntaxError: unexpected token: 'object'",
      line: 32,
      frames: [{ line: 32, column: 22, snippet: parse }],
    })
    const inspect = 'outputText(debug.inspect(r).slice(0,300));'
    const second = await run('const r=fs.readText("/足球位置跟踪.json");\n\n' + inspect)
    expect(second.failure).toMatchObject({
      message: 'TypeError: not a function',
      line: 3,
      frames: [{ line: 3, column: 34, snippet: inspect }],
    })
    expect(formatFailure(second.failure!)).toBe('L3:34 · TypeError: not a function')
    expect((await run('throw Error("after commit")')).failure?.message).toBe('after commit')
    expect(formatFailure({ code: 'timeout', message: '执行超时' })).toBe('执行超时')
  } finally {
    vm.dispose()
  }
})

it('locates errors after astral characters, in long lines and at the end of a script', async () => {
  const { vm, run } = await setup()
  try {
    const text = 'const a="😀"; debug.inspect({}).slice(0)'
    const result = await run(text)
    expect(result.failure?.frames?.[0]?.column).toBe(text.lastIndexOf('(') + 1)
    const long = ' '.repeat(300) + 'const broken = ;'
    expect((await run(long)).failure?.frames?.[0]).toMatchObject({
      column: long.length,
      snippet: 'const broken = ;',
    })
    const eof = await run('const a = 1\noutputText(a')
    expect(eof.failure?.frames?.[0]).toMatchObject({ line: 2, column: 13, snippet: 'outputText(a' })
  } finally {
    vm.dispose()
  }
})

it('reports nested file frames, excludes wrapper code and locates syntax errors', async () => {
  const { vm, run, output } = await setup()
  try {
    const result = await run(
      `const fn={}
fn.score=(row)=>{debug.assert(Number.isFinite(row.area),"missing score")}
fn.rank=(row)=>fn.score(row)
fn.rank({})`,
      '/a.js',
    )
    expect(result.failure?.frames).toMatchObject([
      { file: '/a.js', line: 2, functionName: 'fn.score' },
      { file: '/a.js', line: 3, functionName: 'fn.rank' },
      { file: '/a.js', line: 4, functionName: '<script>' },
    ])
    expect(result.failure?.frames?.[0]).not.toHaveProperty('run')
    expect(await run('const ok=1\nconst =')).toMatchObject({
      failure: { code: 'js_syntax', line: 2, frames: [{ line: 2 }] },
    })
    expect(await run('}); outputText(2); __ptcRun(function(){')).toMatchObject({
      failure: { code: 'js_syntax' },
    })
    expect(output).toEqual([])
  } finally {
    vm.dispose()
  }
})

it('reports the exact lossy path without calling getters, filling holes or mutating data', async () => {
  const { vm, run, output, host } = await setup()
  try {
    for (const [expr, location, received] of [
      ['{candidates:[{score:1},{score:NaN}]}', '.candidates[1].score', 'NaN'],
      ['{"not normal":Infinity}', '["not normal"]', 'Infinity'],
      ['[1,-Infinity]', '[1]', '-Infinity'],
      ['[1,-0]', '[1]', '-0'],
      ['{x:undefined}', '.x', 'undefined'],
      ['{x:4n}', '.x', 'BigInt'],
      ['[1,,3]', '[1]', 'array hole'],
      ['[1,,]', '[1]', 'array hole'],
      ['{a:()=>1}', '.a', 'function'],
      ['{get a(){throw Error("getter ran")}}', '.a', 'accessor'],
      ['Object.assign(x,{self:x})', '.self', 'circular'],
    ] as const) {
      const { failure } = await run('const x={};const v=' + expr + ';outputText("ok",v)')
      expect(failure, expr).toMatchObject({
        parameter: 'arguments[1]' + location,
        received,
        code: 'not_serializable',
        tool: 'outputText',
      })
    }
    expect(output).toEqual([])
    const result = await run('fs.write("/a.json",{frames:[{x:1},{x:NaN}]})')
    expect(result.failure).toMatchObject({
      code: 'not_serializable',
      tool: 'fs.write',
      line: 1,
      parameter: 'arguments[1].frames[1].x',
      received: 'NaN',
    })
    expect(output).toEqual([])
    expect(host).not.toHaveBeenCalled()
  } finally {
    vm.dispose()
  }
})

it('bounds previews, handles cycles and samples arrays without executing getters', async () => {
  const { vm, run, output } = await setup()
  try {
    const result = await run(`
      const obj = { get a(){throw Error("getter ran")}, score:NaN }
      obj.self=obj
      const rows = Array.from({length:101},(_,i)=>i)
      Object.defineProperty(rows,25,{get(){throw Error("getter ran")}})
      delete rows[75]
      outputText([debug.inspect(obj),debug.inspect(rows),debug.inspect([]),debug.inspect([Infinity])])
      outputText([debug.inspect('x'.repeat(500)),typeof state])
    `)
    expect(result).toEqual({})
    expect(output.flatMap((line) => JSON.parse(line))).toMatchObject([
      {
        type: 'Object',
        preview: { a: '[accessor]', score: 'NaN', self: { self: { self: '[object]' } } },
      },
      { type: 'Array', length: 101, sample: [0, '[accessor]', 50, '[empty]', 100] },
      { type: 'Array', length: 0, sample: [] },
      { type: 'Array', length: 1, sample: ['Infinity'] },
      { type: 'string', preview: 'x'.repeat(160) + '…' },
      'undefined',
    ])
  } finally {
    vm.dispose()
  }
})

it('exposes only three local debug methods, checks permissions and runs every example', async () => {
  const { vm, run, output, host } = await setup()
  try {
    for (const [name, item] of Object.entries(localMethods)) {
      if (!name.startsWith('debug.')) continue
      expect(item.example).toContain(name + '(')
      expect(await run(item.example), name).toEqual({})
    }
    output.length = 0
    const names = ['assert', 'inspect', 'memory']
    const { page } = sdkHelp(capabilities())
    expect(
      page('debug')!
        .split('\n')
        .map((line) => line.split('(')[0])
        .sort(),
    ).toEqual(names.map((n) => 'debug.' + n))
    await run(`
      outputText([Object.keys(debug).sort(),debug.memory()])`)
    const [registered, memory] = JSON.parse(output[0]!)
    expect([registered, memory]).toEqual([
      names,
      { jsBytes: expect.any(Number), mediaBytes: 0, images: 0, arrays: 0 },
    ])
    expect(memory.jsBytes).toBeGreaterThan(0)
    const denied = capabilities((n) => !n.startsWith('debug.'))
    expect(sdkHelp(denied).page('debug')).toBeUndefined()
    expect((await run('debug.inspect([1])', '@raw', denied)).failure).toMatchObject({
      code: 'unavailable',
    })
    expect(host).not.toHaveBeenCalled()
  } finally {
    vm.dispose()
  }
})
