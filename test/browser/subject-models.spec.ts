import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'
import type { MaskPrompt } from '../../src/core/agent/ptc/ai/segmentation/input'

// Run against the pinned EdgeTAM example, with downloaded weights only on opt-in.
const samples = process.env.LIGHTCUT_SUBJECT_SAMPLES
const gpu = Boolean(process.env.MASK_GPU)
test.skip(
  !samples,
  'Run the ONNX export first and point LIGHTCUT_SUBJECT_SAMPLES at notebooks/videos',
)
test.use({ launchOptions: { args: gpu ? ['--enable-gpu'] : ['--disable-gpu'] } })
test.describe.configure({ timeout: 360_000 })

test.beforeEach(async ({ page, baseURL }) => {
  await page.route(/\/subject-sample\/(bedroom\.mp4|[0-9]{5}\.jpg)$/, (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!
    return route.fulfill({
      path: name === 'bedroom.mp4' ? resolve(samples!, name) : resolve(samples!, 'bedroom', name),
    })
  })
  await page.route(/\/(models\/(tgtrack-|mask-|sam2\.)|wasm\/onnxruntime\/)/, (route) => {
    const url = new URL(route.request().url())
    return url.origin === new URL(baseURL!).origin ? route.continue() : route.abort()
  })
  page.on('console', (m) => {
    if (m.text().includes('执行提供程序')) {
      console.log(m.text())
      expect.soft(m.text()).toContain(gpu ? 'WebGPU' : 'WASM/CPU')
    }
  })
  await page.goto('/')
  if (gpu)
    expect(await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter()))).toBe(true)
})

for (const tier of ['tgtrack-s224', 'tgtrack-b384'] as const) {
  test('video tracking ' + tier, async ({ page }) => {
    const rows = await page.evaluate(async (tier) => {
      const path = '/src/core/agent/ptc/ai/tracking/client.ts'
      const { runSubjectJob } = await import(/* @vite-ignore */ path)
      const blob = await (await fetch('/subject-sample/bedroom.mp4')).blob()
      return runSubjectJob(
        {
          file: new File([blob], 'bedroom.mp4', { type: 'video/mp4' }),
          source: { width: 960, height: 540, rotation: 0 },
          span: { start: 0, end: 6 },
          pivot: 0,
          box: [309, 0, 208, 400],
          tier,
        },
        { signal: new AbortController().signal },
      )
    }, tier)
    console.log(tier, JSON.stringify(rows))
    expect(rows).toHaveLength(6)
    for (const [i, row] of rows.entries()) {
      expect(row.frame).toBe(i)
      expect(row.score).toBeGreaterThan(0.35)
      expect(row.score).toBeLessThanOrEqual(1)
      const [x, y, w, h] = row.box
      expect(x).toBeGreaterThan(245)
      expect(x).toBeLessThan(380)
      expect(x + w).toBeGreaterThan(420)
      expect(x + w).toBeLessThan(570)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(h).toBeGreaterThan(250)
      expect(h).toBeLessThan(490)
    }
    // The selected person lands on the bed. A frozen box must fail.
    expect(rows[5].box[1] - rows[0].box[1]).toBeGreaterThan(40)
  })
}

// Match the fast and precise selection-to-video paths in the PTC tool.
for (const [model, propagation] of [
  ['edgetam', null],
  ['sam2.1-hiera-tiny', 'edgetam'],
  ['sam2.1-bplus', 'sam2.1-bplus'],
] as const) {
  test('object mask ' + model + (propagation ? ' → ' + propagation : ''), async ({ page }) => {
    let encodes = 0
    page.on('console', (message) => {
      const text = message.text()
      if (text.includes(model) && text.includes('encoder]') && text.includes('推理 #')) encodes++
    })
    const results = await page.evaluate(
      async ({ model, propagation, gpu }) => {
        const path = '/src/core/agent/ptc/ai/segmentation/inference.ts'
        const { MaskInference } = await import(/* @vite-ignore */ path)
        const canvas = document.createElement('canvas')
        const width = (canvas.width = 960)
        const height = (canvas.height = 540)
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!
        const signal = new AbortController().signal
        const draw = async (frame: number) => {
          const img = new Image()
          img.src = '/subject-sample/' + String(frame).padStart(5, '0') + '.jpg'
          await img.decode()
          ctx.drawImage(img, 0, 0)
        }
        function measure(alpha: Uint8Array, y: number, headY: number, legX: number, legY: number) {
          if (alpha.length !== width * height || alpha.some((a) => a !== 0 && a !== 255))
            throw Error('invalid binary mask')
          let count = 0,
            sumY = 0
          for (let i = 0; i < alpha.length; ++i) {
            if (alpha[i]) {
              ++count
              sumY += Math.floor(i / width)
            }
          }
          return {
            coverage: count / alpha.length,
            centerY: sumY / count,
            target: alpha[y * width + 390],
            head: alpha[headY * width + 390],
            leg: alpha[legY * width + legX],
            other: alpha[240 * width + 230],
          }
        }
        await draw(0)
        const selection = new MaskInference(model, () => {})
        selection.backend = gpu ? 'webgpu' : 'wasm'
        const points: MaskPrompt[] = [{ kind: 'keep', x: 390 / width, y: 155 / height }]
        const select = () => selection.select(ctx.getImageData(0, 0, width, height), points, signal)
        const stats = []
        let alpha: Uint8Array
        try {
          const started = performance.now()
          const first = await select()
          const firstMs = performance.now() - started
          stats.push(measure(first.alpha, 155, 65, 371, 315))
          // The first click may select just the shirt. Ask for the entire person.
          points.unshift({ kind: 'box', x0: 305 / width, y0: 0, x1: 520 / width, y1: 405 / height })
          points.push(
            { kind: 'keep', x: 400 / width, y: 65 / height },
            { kind: 'keep', x: 371 / width, y: 315 / height },
            { kind: 'exclude', x: 230 / width, y: 240 / height },
          )
          const startRefine = performance.now()
          const refined = await select()
          Object.assign(stats[0], {
            firstMs,
            refineMs: performance.now() - startRefine,
            score: first.score,
            score2: refined.score,
          })
          if (![first.score, refined.score].every(Number.isFinite))
            throw Error('invalid mask score')
          alpha = refined.alpha
          stats.push(measure(alpha, 155, 65, 371, 315))
        } finally {
          selection.dispose()
        }
        if (!propagation) return stats
        const fresh = new MaskInference(model, () => {})
        fresh.backend = gpu ? 'webgpu' : 'wasm'
        try {
          const started = performance.now()
          const again = await fresh.select(ctx.getImageData(0, 0, width, height), points, signal)
          Object.assign(stats[0], { freshMs: performance.now() - started })
          if (
            again.alpha.length !== alpha.length ||
            again.alpha.some((v: number, i: number) => v !== alpha[i])
          )
            throw Error('selection changed across workers')
        } finally {
          fresh.dispose()
        }

        const fixture = '/test/browser/segmentationHarness.ts'
        const { maskVideo } = await import(/* @vite-ignore */ fixture)
        const streamPath = '/src/core/agent/ptc/ai/segmentation/client.ts'
        const { readMasks } = await import(/* @vite-ignore */ streamPath)
        const video = await maskVideo(canvas, 6, draw)
        const job = { ...video, model: propagation, subject: { anchor: 0, alpha } }
        const backend = gpu ? 'webgpu' : 'wasm'
        const probes = [
          [165, 80, 375, 342],
          [180, 100, 370, 376],
          [210, 120, 360, 400],
          [230, 142, 360, 430],
          [250, 155, 360, 435],
        ] as const
        let frame = 0
        for await (const pixels of readMasks(
          job,
          signal,
          () => signal.throwIfAborted(),
          () => {},
          backend,
        )) {
          if (frame === 0) {
            if (!pixels.every((a: number, i: number) => a === alpha[i])) throw Error('changed seed')
          } else {
            const [y, head, legX, legY] = probes[frame - 1]!
            stats.push(measure(pixels, y, head, legX, legY))
          }
          frame++
        }
        if (frame !== 6) throw Error('missing frame')
        return stats
      },
      { model, propagation, gpu },
    )
    console.log(model, { encodes }, JSON.stringify(results))
    expect(encodes).toBe(propagation === model ? 9 : propagation ? 3 : 2)
    for (const [index, result] of results.entries()) {
      expect(result.target).toBe(255)
      expect(result.other).toBe(0)
      if (index > 0) {
        expect(result.head).toBe(255)
        expect(result.leg).toBe(255)
      }
      expect(result.coverage).toBeGreaterThan(index === 0 ? 0.003 : 0.035)
      expect(result.coverage).toBeLessThan(0.2)
    }
    if (propagation) expect(results.at(-1)!.centerY - results[1].centerY).toBeGreaterThan(35)
  })
}

test('decodes in the mask worker, resets forward memory at the middle anchor and releases early', async ({
  page,
}) => {
  const measurements = await page.evaluate(async (gpu) => {
    const path = '/src/core/agent/ptc/ai/segmentation/client.ts'
    const { readMasks } = await import(/* @vite-ignore */ path)
    const file = new File(
      [await (await fetch('/subject-sample/bedroom.mp4')).blob()],
      'bedroom.mp4',
      { type: 'video/mp4' },
    )
    const width = 960,
      height = 540
    const source = { width, height, rotation: 0 }
    const alpha = new Uint8Array(width * height)
    for (let i = 20; i < 350; i++) alpha.fill(255, i * width + 320, i * width + 490)
    const signal = new AbortController().signal
    const backend = gpu ? 'webgpu' : 'wasm'
    const measurements: number[][] = []
    async function collect(start: number) {
      const started = performance.now()
      const times: number[] = []
      const results: Uint8Array[] = []
      const job = {
        file,
        source,
        model: 'edgetam',
        range: { width, height, start, stop: 4 },
        subject: { anchor: 2, alpha },
      }
      for await (const mask of readMasks(
        job,
        signal,
        () => signal.throwIfAborted(),
        () => {},
        backend,
      )) {
        if (mask.length !== alpha.length || mask.some((v: number) => v !== 0 && v !== 255))
          throw Error('invalid mask')
        times.push(performance.now() - started)
        results.push(mask)
      }
      if (results.length !== 4 - start || results[2 - start].some((v, i) => v !== alpha[i]))
        throw Error('changed or missing anchor')
      measurements.push(times)
      return results.at(-1)!
    }
    const full = await collect(0)
    const forward = await collect(2)
    if (!forward.includes(255) || forward.some((v, i) => full[i] !== v))
      throw Error('forward pass did not restart from the anchor')
    const portrait = readMasks(
      { file, source, model: 'rvm-mobilenetv3', range: { width, height, start: 0, stop: 4 } },
      signal,
      () => signal.throwIfAborted(),
      () => {},
      backend,
    )
    try {
      for (let i = 0; i < 2; i++) {
        const sample = await portrait.next()
        if (
          sample.done ||
          sample.value.length !== width * height ||
          !sample.value.some((v: number) => v > 0 && v < 255)
        )
          throw Error('missing portrait alpha')
      }
    } finally {
      await portrait.return()
    }
    return measurements
  }, gpu)
  console.log({ backend: gpu ? 'webgpu' : 'wasm', elapsedMs: measurements })
  expect(measurements.map((x) => x.length)).toEqual([4, 2])
})

for (const quality of ['fast', 'precise']) {
  test(
    'one-shot PTC reselects a subject and propagates an explicit NPY mask ' + quality,
    async ({ page }) => {
      await page.route('**/test/browser/fixtures/bedroom.mp4', (route) =>
        route.fulfill({ path: resolve(samples!, 'bedroom.mp4') }),
      )
      await expect(page.locator('.workspace-name')).toHaveText('automation')
      const path = '/test/browser/ptcHarness.ts'
      await page.evaluate(
        async (path) => (await import(/* @vite-ignore */ path)).createProject(),
        path,
      )
      await expect
        .poll(() =>
          page.evaluate(
            async (path) => (await import(/* @vite-ignore */ path)).projectReady(),
            path,
          ),
        )
        .toBe(true)
      const counts = { encodes: 0, sessions: 0 }
      page.on('console', (msg) => {
        const text = msg.text()
        if (!text.includes('sam2.1-') || !text.includes('encoder]')) return
        if (text.includes('推理 #')) counts.encodes++
        if (text.includes('会话初始化')) counts.sessions++
      })
      const result = await page.evaluate(
        async ({ path, quality }) => {
          const harness = await import(/* @vite-ignore */ path)
          await harness.importVideo('bedroom.mp4')
          async function execute(script: string) {
            const start = performance.now()
            const output = await harness.run({ script, options: { quality }, timeoutMs: 240000 })
            if (output.failure) throw Error(JSON.stringify(output.failure))
            return { ms: performance.now() - start, text: output.shown[0].text }
          }
          const select = `
        const path='/bedroom.mp4', image=media.readVisual(path,0)
        const {mask,box,score}=ai.selectSubject(image,{
          quality:options.quality,box:[305,0,215,405],
          points:[{x:390,y:155},{x:400,y:65},{x:371,y:315},{x:230,y:240,label:0}]
        })
        cv.release(image)
        debug.assert(box && Number.isFinite(score))
        outputText(box,score)
      `
          const propagate = `
        let n=0
        for(const row of ai.segmentSubject(path,{start:0,stop:2,frame:0,mask})){
          debug.assert(row.frame===n++)
          cv.release(row.mask)
        }
        cv.release(mask)
        debug.assert(n===2)
        outputText(debug.memory().mediaBytes)
      `
          const first = await execute(
            select +
              `
        const array=np.asarray(mask)
        fs.write('/seed.npy',array)
        np.release(array)
        cv.release(mask)
      `,
          )
          const second = await execute(select + 'cv.release(mask)')
          const sameScript = await execute(select + propagate)
          const restored = await execute(
            `
        const path='/bedroom.mp4',array=fs.readArray('/seed.npy')
        const mask=cv.asMat(array)
        np.release(array)
      ` + propagate,
          )
          return { first, second, sameScript, restored }
        },
        { path, quality },
      )
      console.log({ quality, backend: gpu ? 'webgpu' : 'wasm', counts, ...result })
      expect(result.second.text).toBe(result.first.text)
      expect(result.sameScript.text).toBe(result.first.text)
      expect(result.restored.text.trim()).toBe('0')
      expect(counts).toEqual({ encodes: 3, sessions: 3 })
    },
  )
}
