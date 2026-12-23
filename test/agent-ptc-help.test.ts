import { expect, it, vi } from 'vitest'
import { localSignatures, cvConstants } from '@/core/agent/ptc/computeManifest'
import { sdkDocument, sdkHelp } from '@/core/agent/ptc/protocol'
import { signatures, type Shown } from '@/core/agent/ptc/sdk.generated'
import { createVm } from '@/core/agent/ptc/vm'

it('indexes every public method, constant, writer member and referenced type', () => {
  const help = sdkHelp(() => true)
  const { pages } = help
  const full = sdkDocument(help)
  const exported = [
    ...Object.keys(signatures),
    ...Object.keys(localSignatures),
    ...Object.keys(cvConstants).map((c) => 'cv.' + c),
    'options',
    'state',
    'media.TIMELINE',
    'VideoWriter.write',
    'VideoWriter.close',
    'VideoWriter.abort',
  ]
  expect(pages.list!.split('、').sort()).toEqual(exported.sort())
  for (const name of exported) {
    expect(pages[name], name).toBeTruthy()
    expect(full, name).toContain('## ' + name + '\n' + pages[name])
  }
  for (const type of pages.types!.split('、')) {
    expect(pages[type], type).toBeTruthy()
    expect(full, type).toContain(pages[type])
  }
  for (const [name, item] of Object.entries(signatures)) {
    for (const form of item.signatures) expect(pages[name], name).toContain(name + form)
    for (const type of item.types) expect(pages[type], type).toBeTruthy()
    expect(pages[name], name).toMatch(/[\u4e00-\u9fa5]/)
    const sample = pages[name]!.split('\n示例 ')[1]?.split('\n')[0]
    expect(sample, name).toContain(name + '(')
  }
  for (const name of Object.keys(localSignatures)) {
    const module = name.slice(0, name.lastIndexOf('.'))
    expect(pages[module], name).toContain(name + '(')
    expect(pages[name], name).toContain('示例 ')
  }
  for (const key of ['cv', 'np', 'debug']) expect(pages[key]).not.toContain('【其他】')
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
  const vm = await createVm(host, (items) => shown.push(...items))
  const run = (source: string, help: ReturnType<typeof sdkHelp>) =>
    vm.run({
      source,
      help: structuredClone(help),
      options: {},
      filename: 'help.js',
      deadline: Date.now() + 5000,
    })
  try {
    const full = sdkHelp(() => true, { image: ['media.webp'], video: ['media.webm'] })
    const keys = [
      'list',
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
          ')print(help(k)); print(help("all"))',
        full,
      ),
    ).toEqual({ closed: false })
    expect(shown.splice(0)).toEqual(
      [...keys.map((k) => full.pages[k]), sdkDocument(full)].map((text) => ({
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
    const limited = sdkHelp((n) => n === 'np.mean' || n === 'fs.write' || n === 'fs.createVideo', {
      image: [],
      video: [],
    })
    expect(await run('print(state.help("all"))', limited)).toEqual({ closed: false })
    const doc = sdkDocument(limited)
    expect(shown.splice(0)).toEqual([{ type: 'text', text: doc }])
    expect(doc).not.toContain('cv.connectedComponents')
    expect(doc).not.toContain('VideoWriter')
    expect(doc).not.toContain('value: DisplayImage')
    expect(doc).toContain('np.mean(')
    for (const name of [
      'cv',
      'cv.connectedComponents',
      'Component',
      'cv.TM_SQDIFF',
      'np.random',
      'VideoWriter.close',
      '__proto__',
      'constructor',
    ]) {
      expect(await run('state.help("' + name + '")', limited), name).toMatchObject({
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
  const vm = await createVm(host, (items) => shown.push(...items))
  const run = (source: string, enabled = true) =>
    vm.run({
      source,
      help: sdkHelp((name) => enabled || name !== 'effects.compile'),
      options: {},
      filename: 'effect-help.js',
      deadline: Date.now() + 5000,
    })
  try {
    expect(
      await run(`
      state.lookup = help
      print([help().includes('help("effect-js")'), typeof rg, typeof ctx].join(" "))
      for (const k of ["list", "types", "all"]) {
        if (help(k).includes("rg.renderTarget")) throw Error(k)
      }
      for (const k of ["list", "types"]) {
        for (const name of help("effect-js/" + k).split("\\n")[1].split("、")) {
          const page = help("effect-js/" + name)
          if (!page.startsWith("[效果包 JavaScript · Effect Runtime]\\n") || !page.includes(name)) throw Error(name)
        }
      }
      for (const k of ["effect-js", "effect-js/rg", "effect-js/rg.renderTarget",
        "effect-js/DrawCell", "effect-js/Context", "effect-js/ctx.progress",
        "effect-js/DrawCell.setUniform", "effect-js/example"]) print(help(k))
    `),
    ).toEqual({ closed: false })
    const texts = shown.map((item) => (item.type === 'text' ? item.text : ''))
    expect(texts[0]).toBe('true undefined undefined')
    for (const page of texts.slice(1)) {
      expect(page.split('[效果包 JavaScript · Effect Runtime]')).toHaveLength(2)
    }
    expect(texts[1]).toContain('不共享')
    expect(texts[2]).toContain('outputTarget()')
    expect(texts[3]).toContain('sampled?: boolean')
    expect(texts[3]).toContain('width?:')
    expect(texts[4]).toContain('setUniform(')
    expect(texts[5]).toContain('timelineFrame')
    expect(texts[6]).toContain('durationFrames - 1')
    expect(texts[7]).toContain("type: 'sampler2D'")
    expect(texts[8]).toContain('export function render')
    for (const name of [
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
