import { afterEach, expect, it, vi } from 'vitest'
import { routeFor } from '@/core/agent/ptc/sdk/registry'
import { dispatch } from '@/core/agent/ptc/sdk/dispatch'
import { validateRequest } from '@/core/agent/ptc/sdk/validation'
import {
  hostMethods,
  localMethods,
  validCapabilities,
} from '@/core/agent/ptc/shared/capabilitySnapshot'
import { sdkSignatures } from '@/core/agent/ptc/shared/protocol'
import * as manifest from '@/core/agent/ptc/shared/computeManifest'
import { localSignatures } from '@/core/agent/ptc/shared/computeManifest'
import { signatures } from '@/core/agent/ptc/shared/sdk.generated'
import type {
  HostMethod,
  Request,
  ToWorker,
  Response,
  Execution,
} from '@/core/agent/ptc/shared/protocol'
import { ExecutionContext, ExecutionLease } from '@/core/agent/ptc/runtime/execution'
import { ResultCollector } from '@/core/agent/ptc/runtime/result'
import { sdkHelp } from '@/core/agent/ptc/sdk/help'
import { createVm } from '@/core/agent/ptc/worker/vm'
import { supportsImage } from '@/core/asset/files/pixels'
import { capabilities } from './fixtures/ptc'

vi.mock('@/core/unifiedStore', () => {
  throw Error('editor imported while building routes')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('assigns every signature to one execution site and never forwards arbitrary properties to the editor', () => {
  const intrinsic = ['help', 'outputText']
  expect([...hostMethods, ...intrinsic].sort()).toEqual(Object.keys(signatures).sort())
  const names = [...hostMethods, ...localMethods, ...intrinsic]
  expect(new Set(names).size).toBe(names.length)
  for (const name of hostMethods) {
    const route = routeFor(name)!
    expect(route.handler).toBeTypeOf('function')
    expect(Object.isFrozen(route)).toBe(true)
    expect(route).toBe(routeFor(name))
  }
  for (const name of [
    ...localMethods,
    ...intrinsic,
    'ask_user',
    'run_js',
    'toString',
    'constructor',
    '__proto__',
    'fs.unknown',
  ])
    expect(routeFor(name as HostMethod)).toBeUndefined()
})

it('enforces captured and live grants per call and reports each subcall exactly once', async () => {
  const signal = new AbortController().signal
  const tool = {
    userId: 'u',
    projectId: 'p',
    sessionId: 's',
    toolCallId: 'outer',
    modelCallId: 'm',
    signal,
    isCurrent: () => true,
  }
  const lease = new ExecutionLease(tool)
  const grants = new Set(['time.second2frame', 'time.frame2second', 'outputImage'])
  const result = new ResultCollector()
  const execution = new ExecutionContext(
    lease,
    { projectId: 'p' } as never,
    { assertActive: vi.fn() } as never,
    result,
    (name) => grants.has(name),
  )
  try {
    const first = execution.call('time.second2frame')
    const second = execution.call('time.frame2second')
    expect(Object.isFrozen(first)).toBe(true)
    grants.delete('time.second2frame')
    grants.add('fs.write')
    expect(() => first.assertActive()).toThrow(/无权/)
    expect(() => second.assertActive()).not.toThrow()
    const call = (name: string, args: unknown[] = []) =>
      dispatch(execution, { name: name as HostMethod, args, refs: [] })
    expect(await call('time.frame2second', [30])).toEqual({ value: 1 })
    const rejected = [
      'time.second2frame',
      'fs.write',
      'outputImage',
      'constructor',
      'run_js',
      'help',
      'cv.imread',
    ]
    for (const [i, name] of rejected.entries()) {
      expect(await call(name)).toEqual({
        error: expect.objectContaining({
          tool: name,
          code: 'unavailable',
          subcallId: 'outer:' + (i + 2),
        }),
      })
    }
    expect(await call('time.frame2second')).toMatchObject({ error: { code: 'invalid_arguments' } })
    const summary = JSON.parse(result.seal({}).output)
    expect(summary.subcalls).toEqual({ succeeded: 1, failed: rejected.length + 1 })
    expect(summary).not.toHaveProperty('changes')
  } finally {
    lease.finish()
  }
})

it('rejects mixed private operations, forged references and invalid binary layouts before dispatch', () => {
  const writer = { id: 'private', action: 'write' }
  const stream = { id: 'stream', action: 'next' }
  const pixels = { layout: 'gray8', width: 1, height: 1, data: new Uint8Array(1) }
  const array = { shape: [2], dtype: 'float32', data: new Float32Array(1) }
  const malformed = [
    { name: 'fs.createVideo', writer, args: [null] },
    { name: 'fs.createVideo', writer, args: [null], pixels, refs: [1] },
    { name: 'fs.createVideo', writer: { ...writer, action: 'close' }, pixels },
    { name: 'ai.segmentPortrait', stream, writer },
    { name: 'ai.detectFaces', stream, pixels },
    { name: 'ai.detectScenes', stream },
    { name: 'fs.readText', args: ['/a'], timeline: true },
    { name: 'timeline.tracks', refs: [-1] },
    { name: 'clip.remove', args: [['a']], refs: [1] },
    { name: 'clip.remove', args: [null], refs: [] },
    { name: 'clip.remove', args: [null], refs: [1, 0] },
    { name: 'clip.move', args: [null, {}], refs: [1, 2, 3] },
    { name: 'ai.selectSubject', args: [null, {}], pixels, imageId: 1 },
    { name: 'outputImage', args: ['a', null], pixels: { ...pixels, width: 2 } },
    { name: 'outputImage', args: ['a', null], pixels: [pixels] },
    { name: 'fs.write', args: ['/a.png', null], pixels: [pixels, pixels] },
    { name: 'ai.detectFaces', args: [null], pixels: null },
    { name: 'fs.write', args: ['/a.npy', null], array },
    { name: 'fs.write', args: ['/a.npy', null], array: { ...array, shape: [1], offset: 1 } },
    { name: 'fs.write', args: ['/a.png', null], pixels, array },
    { name: 'fs.readText', args: ['/a'], method: 'fs.write' },
  ]
  for (const req of malformed)
    expect(() => validateRequest({ args: [], refs: [], ...req } as Request), req.name).toThrow()
  expect(() =>
    validateRequest({
      name: 'fs.createVideo',
      args: [null],
      refs: [null, null],
      writer,
      pixels,
    } as Request),
  ).not.toThrow()
})

it('passes only binding names, argument counts and optional forms to QuickJS', () => {
  const manifest = JSON.parse(JSON.stringify(sdkSignatures))
  expect(Object.keys(manifest).sort()).toEqual([...Object.keys(signatures), ...localMethods].sort())
  for (const [name, { min, max }] of Object.entries(signatures)) {
    expect(manifest[name], name).toEqual({ min, max })
  }
  for (const [name, { min, max, form }] of Object.entries(localSignatures)) {
    expect(manifest[name], name).toEqual({ min, max, form })
  }
})

it('resolves only the requested method and caches it within one script', () => {
  const full = capabilities()
  const methods = new Set<string>(full.methods)
  const has = vi.spyOn(methods, 'has')
  const forms = vi.spyOn(manifest, 'localForms')
  try {
    const { page } = sdkHelp(full, methods)
    expect(page('fs.readText')).toContain('示例')
    expect(has.mock.calls).toEqual([['fs.readText']])
    expect(page('fs.readText')).toContain('示例')
    expect(has).toHaveBeenCalledOnce()
    expect(page('fs')).toContain('fs.write(')
    expect(page('cv.filter')).toContain('cv.Canny(')
    expect(page('VideoWriter.close')).toContain('示例')
    expect(page('types.cv')).toContain('Component')
    expect(page('Component')).toContain('label')
    expect(forms).not.toHaveBeenCalled()
    expect(page('cv.Canny')).toContain('示例')
    expect(page('cv.Canny')).toContain('cv.Canny(')
    expect(forms.mock.calls).toEqual([['cv.Canny']])
    expect(sdkHelp(full).page('cv.Canny')).toBe(page('cv.Canny'))
    expect(forms).toHaveBeenCalledTimes(2)
  } finally {
    forms.mockRestore()
  }
})

it('builds fresh help from a valid snapshot, including its image and video capabilities', () => {
  const full = capabilities()
  const first = sdkHelp(full)
  expect(sdkHelp(structuredClone(full)).page('')).toBe(first.page(''))
  for (const bad of [
    undefined,
    {},
    { ...full, version: 'wrong' },
    { ...full, methods: ['help'] },
    { ...full, methods: ['fs.write', 'fs.write'] },
    { ...full, image: ['other'] },
    { ...full, video: [] },
    { ...full, pages: {} },
  ])
    expect(validCapabilities(bad as never)).toBe(false)
  expect(validCapabilities(full)).toBe(true)
  const text = sdkHelp(capabilities(() => true, { image: [], video: [] }))
  expect(text.page('fs.write')).not.toContain('DisplayImage')
  expect(text.page('fs.write')).toContain('string')
  expect(text.page('fs.createVideo')).toBeUndefined()
  const png = sdkHelp(capabilities(() => true, { image: ['media.png'], video: [] }))
  expect(png.page('fs.write')).toContain('media.png')
  expect(png.page('fs.write')).not.toContain('media.webp')
  expect(sdkHelp(full)).not.toBe(first)
})

const input: Execution = {
  source: 'outputText("executed")',
  filename: '@raw',
  options: {},
  deadline: Date.now() + 120000,
  capabilities: capabilities(),
}
it('refuses to evaluate a script without an explicit valid capability snapshot', async () => {
  const emit = vi.fn()
  const vm = await createVm(vi.fn(), emit)
  try {
    await expect(vm.run({ ...input, capabilities: undefined as never })).rejects.toThrow(/能力/)
    await expect(vm.run(input)).rejects.toThrow(/重复执行/)
    expect(emit).not.toHaveBeenCalled()
  } finally {
    vm.dispose()
  }
})

it('ignores old generations and fails synchronously on overlapping runs or invalid replies', async () => {
  const worker = {
    postMessage: vi.fn(),
    onmessage: undefined as undefined | ((event: { data: ToWorker }) => void | Promise<void>),
  }
  const pending = Promise.withResolvers<void>()
  vi.stubGlobal('self', worker)
  vi.doMock('@/core/agent/ptc/worker/vm', () => ({
    createVm: async (call: (req: Request) => Promise<Response>) => ({
      run: async () => {
        pending.resolve()
        await call({ name: 'timeline.tracks', args: [], refs: [] })
        return {}
      },
      dispose: vi.fn(),
    }),
  }))
  try {
    await import('@/core/agent/ptc/worker/worker')
    const send = (data: ToWorker) => worker.onmessage!({ data })
    const run = send({ type: 'run', generation: 2, input })
    await pending.promise
    const reply = { type: 'reply', generation: 2, id: 1, response: { value: [] } } as const
    send({ ...reply, generation: 1 })
    expect(() => send({ ...reply, id: 2 })).toThrow(/回复/)
    expect(() => send({ ...reply, response: {} as never })).toThrow(/回复/)
    expect(() => send({ type: 'run', generation: 3, input })).toThrow(/重复/)
    send(reply)
    await run
    expect(() => send({ type: 'run', generation: 3, input })).toThrow(/重复/)
    expect(worker.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'done', generation: 2 }),
    )
    expect(() => send(reply)).toThrow(/回复/)
  } finally {
    vi.doUnmock('@/core/agent/ptc/worker/vm')
  }
})

it('shares device probes while subscribed, caches unsupported formats and retries errors and abandoned attempts', async () => {
  const pending = Promise.withResolvers<{ type: string }>()
  const convert = vi.fn().mockReturnValueOnce(pending.promise)
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext() {
        return {}
      }
      convertToBlob = convert
    },
  )
  const cancel = new AbortController()
  const first = supportsImage('image/png', cancel.signal)
  const second = supportsImage('image/png')
  cancel.abort()
  await expect(first).rejects.toBe(cancel.signal.reason)
  pending.resolve({ type: 'image/png' })
  expect(await second).toBe(true)
  expect(await supportsImage('image/png')).toBe(true)
  expect(convert).toHaveBeenCalledTimes(1)
  convert.mockResolvedValueOnce({ type: 'image/png' })
  expect(await supportsImage('image/webp')).toBe(false)
  expect(await supportsImage('image/webp')).toBe(false)
  expect(convert).toHaveBeenCalledTimes(2)
  const abandoned = Promise.withResolvers<{ type: string }>()
  convert
    .mockRejectedValueOnce(Error('busy'))
    .mockReturnValueOnce(abandoned.promise)
    .mockResolvedValueOnce({ type: 'image/jpeg' })
  expect(await supportsImage('image/jpeg')).toBe(false)
  const stop = new AbortController()
  const single = supportsImage('image/jpeg', stop.signal)
  stop.abort()
  await expect(single).rejects.toBe(stop.signal.reason)
  expect(await supportsImage('image/jpeg')).toBe(true)
  abandoned.resolve({ type: 'image/png' })
  expect(await supportsImage('image/jpeg')).toBe(true)
  expect(convert).toHaveBeenCalledTimes(5)
})
