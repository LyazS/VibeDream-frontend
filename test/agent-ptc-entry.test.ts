import { expect, it } from 'vitest'
import { createPtcEntry, validate } from '@/core/agent/ptc/entry'

it('advertises run_js strings without single-character patterns to the model', () => {
  const entry = createPtcEntry()
  const runJs = entry.definitions.find((tool) => tool.name === 'run_js')
  expect(entry.prompt).toContain('不要使用 await')
  expect(entry.prompt).toContain('跨次共享数据和函数只用 state')
  expect(entry.prompt).toContain('globalThis 不可用')
  expect(entry.prompt).toContain('/__internal__/skills/segmentation/SKILL.md')
  expect(entry.prompt).toContain('fs.readText')
  expect(entry.prompt).not.toContain('multi-subject.md')
  expect(runJs?.description).toContain('顶层 await')
  expect(runJs?.description).toContain('SDK 保留名称')
  expect(runJs?.description).toContain('globalThis 不可用')
  expect(runJs?.description).toContain('outputText(...values)')
  expect(runJs?.description).toContain('outputImage("原始画面",frame)')
  expect(entry.prompt + runJs?.description).not.toMatch(/\b(text|image)\(/)
  expect(runJs?.parameters).toHaveProperty(
    'properties.script.description',
    expect.stringContaining('不要使用 await'),
  )
  for (const field of ['description', 'script']) {
    expect(runJs?.parameters).toHaveProperty(`properties.${field}.minLength`, 1)
    expect(runJs?.parameters).not.toHaveProperty(`properties.${field}.pattern`)
  }
  entry.dispose()
})

it('checks outer arguments and never falls back to the legacy tools', () => {
  const check = (args: Record<string, unknown>) =>
    validate({
      name: 'run_js',
      id: 'run',
      args: { description: '操作', script: 'outputText(1)', ...args },
    })
  expect(() => check({})).not.toThrow()
  const script = '\n  const a = 1\n  outputText(a)\n'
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
    { mode: 'file', script: '/__internal__/skills/main.js' },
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

it('shows authorized vision hints but keeps the tool directory one level deep', () => {
  const restricted = createPtcEntry((name) => name === 'ai.detectFaces')
  const disabled = createPtcEntry(() => false)
  expect(disabled.prompt).not.toMatch(/\r|\n\n|\n$/)
  expect(restricted.prompt.startsWith(disabled.prompt + '\n')).toBe(true)
  for (const entry of [restricted, disabled]) {
    const runJs = entry.definitions.find((tool) => tool.name === 'run_js')!
    expect(entry.prompt.includes('ai.detectFaces')).toBe(entry === restricted)
    expect(entry.prompt).not.toContain('ai.faceLandmarks')
    expect(runJs.description.includes('ai ·')).toBe(entry === restricted)
    expect(runJs.description).not.toMatch(/ai.detectFaces|ai.faceLandmarks/)
    entry.dispose()
  }
})
