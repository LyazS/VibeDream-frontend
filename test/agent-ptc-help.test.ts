import { sdkHelp } from '@/core/agent/ptc/sdk/help'
import { capabilities } from './fixtures/ptc'
import { expect, it, vi } from 'vitest'
import { localSignatures, cvConstants } from '@/core/agent/ptc/shared/computeManifest'
import { effectPages } from '@/core/agent/ptc/sdk/effectHelp.generated'
import { signatures, type Shown } from '@/core/agent/ptc/shared/sdk.generated'
import { createVm } from '@/core/agent/ptc/worker/vm'

it('indexes every public method, constant, writer member and referenced type', () => {
  const { index, pages } = sdkHelp(capabilities())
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
  expect(pages.global).toContain('outputImage(caption, frame)')
  expect(pages.global).toContain('outputText(...values)')
  expect(pages.text).toBeUndefined()
  expect(pages.image).toBeUndefined()
  expect(pages.global).toContain('state ·')
  expect(pages.fs).toContain('fs.readText(path, opts?)')
  expect(pages.fs).toContain('VideoWriter')
  expect(pages.media).toContain('media.TIMELINE')
  expect(pages.cv).toContain('cv.constants')
  expect(pages.cv).not.toContain('cv.Canny')
  expect(pages.np).not.toContain('np.mean')
  expect(pages['np.arrays']).toContain('np.array(')
  expect(pages['np.fourier']).toContain('np.fft(')
  expect(pages['np.array']).toContain('示例 ')
  expect(pages['np.fft']).toContain('示例 ')
  const types = pages.types!.split('\n').flatMap((line) => pages[line.split(' ')[0]!]!.split('、'))
  expect(types.sort()).toEqual(
    Object.keys(pages)
      .filter((name) => /^[A-Z]/.test(name) && !name.includes('.'))
      .sort(),
  )
  expect(pages['types.cv']).toContain('Component')
  for (const key of Object.keys(cvConstants)) {
    expect(pages['cv.constants']).toContain('cv.' + key)
    expect(pages['cv.' + key]).toContain(' = ')
  }
  for (const [name, item] of Object.entries(signatures)) {
    const group = name.includes('.') ? name.split('.')[0]! : 'global'
    expect(pages[group]).toContain(name + '(')
    for (const form of item.signatures) expect(pages[name], name).toContain(name + form)
    for (const type of item.types) expect(pages[type], type).toBeTruthy()
    expect(pages[name], name).toMatch(/[\u4e00-\u9fa5]/)
    const sample = pages[name]!.split('\n示例 ')[1]?.split('\n')[0]
    expect(sample, name).toContain(name + '(')
  }
  const local = ['cv', 'np'].flatMap((module) =>
    pages[module]!.split('\n').map((line) => line.split(' ')[0]!),
  )
  const listed = [...local, 'debug'].flatMap((key) =>
    pages[key]!.split('\n')
      .filter((line) => line.includes('('))
      .map((line) => line.split('(')[0]),
  )
  expect(listed.sort()).toEqual(Object.keys(localSignatures).sort())
  for (const name of Object.keys(localSignatures)) expect(pages[name], name).toContain('示例 ')
  expect(pages.cv).not.toContain('type Component')
  expect(pages['cv.connectedComponents']).toContain('1–128')
  expect(pages['cv.connectedComponents']).toContain('默认 32')
  expect(pages['cv.connectedComponents']).toContain(pages.Component)
  expect(pages['cv.matchTemplate']).toContain('左上角')
  expect(pages['np.linalg.lstsq']).toContain('rank: number')
  expect(pages['np.random.choice']).toContain('replace')
  expect(pages['VideoWriter.close']).toContain(pages.EncodedWriteResult)
  expect(localSignatures['np.slice']).toMatchObject({ min: 2, max: 9 })
  expect(localSignatures['cv.connectedComponents']).toMatchObject({ min: 1, max: 3 })
  expect(localSignatures['np.random.random']).toMatchObject({ min: 0, max: 1 })
})

it('retrieves the actual permitted pages in QuickJS without calling the editor or carrying old permissions', async () => {
  const shown: Shown[] = []
  const host = vi.fn()
  let serial = 0
  const vm = await createVm(host, (items) => shown.push(...items))
  const run = (source: string, snapshot: ReturnType<typeof capabilities>) =>
    vm.run({
      executionCount: ++serial,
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
      'state',
      'options',
      'fs.createVideo',
      'VideoWriter',
      'VideoWriter.close',
    ]
    expect(
      await run(
        'state.help=help; for(const k of ' +
          JSON.stringify(keys) +
          ')outputText(help(k)); outputText(help())',
        all,
      ),
    ).toEqual({ closed: false })
    expect(shown.splice(0)).toEqual(
      [...keys.map((k) => full.pages[k]), full.index].map((text) => ({
        type: 'text',
        text,
      })),
    )
    for (const key of ['fs.createVideo', 'VideoWriter.close']) {
      expect(full.pages[key]).toContain('media.webm')
      expect(full.pages[key]).not.toContain('mp4')
    }
    expect(full.pages['fs.createVideo']).toContain("pixelFormat?: 'rgba' | 'gray8'")
    expect(full.pages['fs.createVideo']).not.toContain('lossless')
    expect(full.pages['media.readVisual']).toContain("pixelFormat: 'gray8'")
    const subset = capabilities(
      (n) => n === 'np.mean' || n === 'fs.write' || n === 'fs.createVideo',
      {
        image: [],
        video: [],
      },
    )
    const limited = sdkHelp(subset)
    expect(await run('outputText(state.help(), state.help("np.statistics"))', subset)).toEqual({
      closed: false,
    })
    expect(shown.splice(0)).toEqual([
      { type: 'text', text: limited.index },
      { type: 'text', text: limited.pages['np.statistics'] },
    ])
    expect(limited.index).not.toMatch(/cv ·|effect-js|debug ·|ai ·/)
    expect(limited.pages.outputText).toBeDefined()
    expect(limited.pages.outputImage).toBeUndefined()
    expect(limited.pages.np).toBe('np.statistics · 统计')
    expect(limited.pages['np.statistics']).toMatch(/^np.mean\([^\n]+$/)
    expect(limited.pages.fs).not.toMatch(/VideoWriter|fs.createVideo/)
    expect(limited.pages['fs.write']).not.toContain('value: DisplayImage')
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
      expect(await run('state.help("' + name + '")', subset), name).toMatchObject({
        failure: { code: 'unavailable' },
      })
    }
    expect(host).not.toHaveBeenCalled()
  } finally {
    vm.dispose()
  }
})

it('keeps effect documentation separate from callable PTC members and refreshes access each run', async () => {
  const shown: Shown[] = []
  const host = vi.fn()
  let serial = 0
  const vm = await createVm(host, (items) => shown.push(...items))
  const run = (source: string, enabled = true) =>
    vm.run({
      executionCount: ++serial,
      source,
      capabilities: capabilities((name) => enabled || name !== 'effects.compile'),
      options: {},
      filename: 'effect-help.js',
      deadline: Date.now() + 5000,
    })
  try {
    expect(
      await run(`
      state.lookup = help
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
    ).toEqual({ closed: false })
    const texts = shown.map((item) => (item.type === 'text' ? item.text : ''))
    expect(texts[0]).toBe('true undefined undefined')
    for (const page of texts.slice(1)) {
      expect(page.split('[效果包 JavaScript · Effect Runtime]')).toHaveLength(2)
    }
    expect(texts[1]).toContain('effect-js/overview')
    expect(texts[1]).not.toContain('rg.renderTarget')
    expect(texts[2]).toContain('effect-js/rg.renderTarget')
    const effectTypes = Object.entries(effectPages)
      .filter(([key]) => key.startsWith('types/'))
      .flatMap(([, body]) => body.split('、'))
    expect(effectTypes.sort()).toEqual(
      Object.keys(effectPages)
        .filter((key) => /^[A-Z]/.test(key) && !key.includes('.'))
        .map((key) => 'effect-js/' + key)
        .sort(),
    )
    expect(texts[2]).toContain('outputTarget()')
    expect(texts[3]).toContain('sampled?: boolean')
    expect(texts[3]).toContain('width?:')
    expect(texts[4]).toContain('setUniform(')
    expect(texts[5]).toContain('timelineFrame')
    expect(texts[6]).toContain('durationFrames - 1')
    expect(texts[7]).toContain("type: 'sampler2D'")
    expect(texts[8]).toContain('export function render')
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
    expect(await run('state.lookup("effect-js/rg")', false)).toMatchObject({
      failure: { code: 'unavailable' },
    })
    expect(host).not.toHaveBeenCalled()
  } finally {
    vm.dispose()
  }
})
