import { sdkHelp } from '@/core/agent/ptc/sdk/help'
import { capabilities } from './fixtures/ptc'
import { expect, it, vi } from 'vitest'
import { localSignatures, cvConstants } from '@/core/agent/ptc/shared/computeManifest'
import { effectPages } from '@/core/agent/ptc/sdk/effectHelp.generated'
import { typeUsers } from '@/core/agent/ptc/sdk/typeUsers.generated'
import { signatures } from '@/core/agent/ptc/shared/sdk.generated'
import { createScriptHarness } from './fixtures/scriptHarness'

it('indexes every public method, constant, writer member and referenced type', () => {
  const { page } = sdkHelp(capabilities())
  const index = page('')!
  expect(index.split('\n').map((line) => line.split(' ')[0])).toEqual([
    'global',
    'project',
    'time',
    'fs',
    'timeline',
    'clip',
    'media',
    'effects',
    'ai',
    'cv',
    'np',
    'debug',
    'types',
    'effect-js',
  ])
  expect(index).not.toMatch(/clip.get|np.mean|state|Frame/)
  expect(page('global')).toContain('outputImage(caption, frame)')
  expect(page('global')).toContain('outputText(...values)')
  expect(page('text')).toBeUndefined()
  expect(page('image')).toBeUndefined()
  expect(page('global')).not.toContain('state ·')
  expect(page('fs')).toContain('fs.readText(path, opts?)')
  expect(page('fs')).toContain('VideoWriter')
  expect(page('media')).toContain('media.TIMELINE')
  expect(page('cv')).toContain('cv.constants')
  expect(page('cv')).not.toContain('cv.Canny')
  expect(page('np')).not.toContain('np.mean')
  expect(page('np.arrays')).toContain('np.array(')
  expect(page('np.fourier')).toContain('np.fft(')
  expect(page('np.array')).toContain('示例 ')
  expect(page('np.fft')).toContain('示例 ')
  const types = page('types')!
    .split('\n')
    .flatMap((line) => page(line.split(' ')[0]!)!.split('、'))
  expect(types.sort()).toEqual(Object.keys(typeUsers).sort())
  expect(page('types.cv')).toContain('Component')
  for (const key of Object.keys(cvConstants)) {
    expect(page('cv.constants')).toContain('cv.' + key)
    expect(page('cv.' + key)).toContain(' = ')
  }
  for (const [name, item] of Object.entries(signatures)) {
    const group = name.includes('.') ? name.split('.')[0]! : 'global'
    expect(page(group)).toContain(name + '(')
    for (const form of item.signatures) expect(page(name), name).toContain(name + form)
    for (const type of item.types) expect(page(type), type).toBeTruthy()
    expect(page(name), name).toMatch(/[\u4e00-\u9fa5]/)
    const sample = page(name)!.split('\n示例 ')[1]?.split('\n')[0]
    expect(sample, name).toContain(name + '(')
  }
  const local = ['cv', 'np'].flatMap((module) =>
    page(module)!
      .split('\n')
      .map((line) => line.split(' ')[0]!),
  )
  const listed = [...local, 'debug'].flatMap((key) =>
    page(key)!
      .split('\n')
      .filter((line) => line.includes('('))
      .map((line) => line.split('(')[0]),
  )
  expect(listed.sort()).toEqual(Object.keys(localSignatures).sort())
  for (const name of Object.keys(localSignatures)) expect(page(name), name).toContain('示例 ')
  expect(page('cv')).not.toContain('type Component')
  expect(page('cv.connectedComponents')).toContain('1–128')
  expect(page('cv.connectedComponents')).toContain('默认 32')
  expect(page('cv.connectedComponents')).toContain(page('Component'))
  expect(page('cv.matchTemplate')).toContain('左上角')
  expect(page('np.linalg.lstsq')).toContain('rank: number')
  expect(page('np.random.choice')).toContain('replace')
  expect(page('VideoWriter.close')).toContain(page('EncodedWriteResult'))
  expect(localSignatures['np.slice']).toMatchObject({ min: 2, max: 9 })
  expect(localSignatures['cv.connectedComponents']).toMatchObject({ min: 1, max: 3 })
  expect(localSignatures['np.random.random']).toMatchObject({ min: 0, max: 1 })
})

it('keeps type visibility tied to allowed signatures and enabled image encoders', () => {
  const writeOnly = (image: string[]) =>
    sdkHelp(capabilities((name) => name === 'fs.write', { image, video: [] })).page
  const text = writeOnly([])
  const png = writeOnly(['media.png'])
  for (const type of ['DisplayImage', 'Frame', 'ImageMat']) {
    expect(text(type)).toBeUndefined()
    expect(text('types.media') ?? '').not.toContain(type)
    expect(png(type)).toBeDefined()
    expect(png('types.media')).toContain(type)
  }
  expect(text('NDArrayRef')).toBeDefined()
  expect(text('Component')).toBeUndefined()
  expect(text('VideoWriter.write')).toBeUndefined()
  expect(text('media.TIMELINE')).toBeUndefined()
  expect(text('types.constructor')).toBeUndefined()
})

it('retrieves the actual permitted pages in QuickJS without calling the editor or carrying old permissions', async () => {
  const shown: string[] = []
  const host = vi.fn()
  const vm = createScriptHarness(host, (text) => shown.push(text))
  const run = (source: string, snapshot: ReturnType<typeof capabilities>) =>
    vm.run({
      source,
      capabilities: structuredClone(snapshot),
      options: {},
      filename: 'help.js',
      deadline: Date.now() + 5000,
    })
  try {
    const all = capabilities(() => true, { image: ['media.webp'], video: ['media.webm'] })
    const full = sdkHelp(all)
    const keys = [
      'global',
      'types.cv',
      'cv.segmentation',
      'types',
      'cv',
      'cv.connectedComponents',
      'cv.TM_SQDIFF',
      'Component',
      'np.linalg',
      'np.random',
      'np.random.randint',
      'options',
      'fs.createVideo',
      'VideoWriter',
      'VideoWriter.close',
    ]
    expect(
      await run(
        'for(const k of ' + JSON.stringify(keys) + ')outputText(help(k)); outputText(help())',
        all,
      ),
    ).toEqual({})
    expect(shown.splice(0)).toEqual(
      [...keys.map((k) => full.page(k)), full.page('')].map((text) => text + '\n'),
    )
    for (const key of ['fs.createVideo', 'VideoWriter.close']) {
      expect(full.page(key)).toContain('media.webm')
      expect(full.page(key)).not.toContain('mp4')
    }
    expect(full.page('fs.createVideo')).toContain("pixelFormat?: 'rgba' | 'gray8'")
    expect(full.page('fs.createVideo')).not.toContain('lossless')
    expect(full.page('media.readVisual')).toContain("pixelFormat: 'gray8'")
    const subset = capabilities(
      (n) => n === 'np.mean' || n === 'fs.write' || n === 'fs.createVideo',
      {
        image: [],
        video: [],
      },
    )
    const limited = sdkHelp(subset)
    expect(await run('outputText(help(), help("np.statistics"))', subset)).toEqual({})
    expect(shown.splice(0)).toEqual([limited.page('') + ' ' + limited.page('np.statistics') + '\n'])
    expect(limited.page('')).not.toMatch(/cv ·|effect-js|debug ·|ai ·/)
    expect(limited.page('outputText')).toBeDefined()
    expect(limited.page('outputImage')).toBeUndefined()
    expect(limited.page('np')).toBe('np.statistics · 统计')
    expect(limited.page('np.statistics')).toMatch(/^np.mean\([^\n]+$/)
    expect(limited.page('fs')).not.toMatch(/VideoWriter|fs.createVideo/)
    expect(limited.page('fs.write')).not.toContain('value: DisplayImage')
    for (const name of [
      'list',
      'all',
      'cv.segmentation',
      'types.cv',
      'types.ai',
      'np.arrays',
      'np.std',
      'cv',
      'cv.connectedComponents',
      'Component',
      'cv.TM_SQDIFF',
      'np.random',
      'VideoWriter.close',
      '__proto__',
      'constructor',
    ]) {
      expect(await run('help("' + name + '")', subset), name).toMatchObject({
        failure: { code: 'unavailable' },
      })
    }
    expect(host).not.toHaveBeenCalled()
  } finally {
    vm.dispose()
  }
})

it('keeps effect documentation separate from callable PTC members and refreshes access each run', async () => {
  const shown: string[] = []
  const host = vi.fn()
  const vm = createScriptHarness(host, (text) => shown.push(text))
  const run = (source: string, enabled = true) =>
    vm.run({
      source,
      capabilities: capabilities((name) => enabled || name !== 'effects.compile'),
      options: {},
      filename: 'effect-help.js',
      deadline: Date.now() + 5000,
    })
  try {
    expect(
      await run(`
      outputText([help().includes("effect-js"), typeof rg, typeof ctx].join(" "))
      for (const line of help("effect-js/types").split("\\n").slice(1)) {
        const category=line.split(" ")[0]
        for(const key of help(category).split("\\n")[1].split("、")) {
          if(!help(key).includes(key.split("/").pop())) throw Error(key)
        }
      }
      for (const k of ["effect-js", "effect-js/rg", "effect-js/rg.renderTarget",
        "effect-js/DrawCell", "effect-js/Context", "effect-js/ctx.progress",
        "effect-js/DrawCell.setUniform", "effect-js/example"]) outputText(help(k))
    `),
    ).toEqual({})
    expect(shown[0]).toBe('true undefined undefined\n')
    for (const page of shown.slice(1)) {
      expect(page.split('[效果包 JavaScript · Effect Runtime]')).toHaveLength(2)
    }
    expect(shown[1]).toContain('effect-js/overview')
    expect(shown[1]).not.toContain('rg.renderTarget')
    expect(shown[2]).toContain('effect-js/rg.renderTarget')
    const effectTypes = Object.entries(effectPages)
      .filter(([key]) => key.startsWith('types/'))
      .flatMap(([, body]) => body.split('、'))
    expect(effectTypes.sort()).toEqual(
      Object.keys(effectPages)
        .filter((key) => /^[A-Z]/.test(key) && !key.includes('.'))
        .map((key) => 'effect-js/' + key)
        .sort(),
    )
    expect(shown[2]).toContain('outputTarget()')
    expect(shown[3]).toContain('sampled?: boolean')
    expect(shown[3]).toContain('width?:')
    expect(shown[4]).toContain('setUniform(')
    expect(shown[5]).toContain('timelineFrame')
    expect(shown[6]).toContain('durationFrames - 1')
    expect(shown[7]).toContain("type: 'sampler2D'")
    expect(shown[8]).toContain('export function render')
    for (const name of [
      'effect-js/list',
      'effect-js/all',
      'effect-js/',
      'effect-js/__proto__',
      'effect-js/constructor',
      'effect-js/missing',
      'rg.renderTarget',
    ]) {
      expect(await run('help("' + name + '")')).toMatchObject({ failure: { code: 'unavailable' } })
    }
    expect(await run('help("effect-js/rg")', false)).toMatchObject({
      failure: { code: 'unavailable' },
    })
    expect(host).not.toHaveBeenCalled()
  } finally {
    vm.dispose()
  }
})
