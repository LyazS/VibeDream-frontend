import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'
import type { MaskPrompt } from '../../src/core/segmentation/inference'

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
      const path = '/src/core/tracking/client.ts'
      const { runSubjectJob } = await import(/* @vite-ignore */ path)
      const blob = await (await fetch('/subject-sample/bedroom.mp4')).blob()
      return runSubjectJob(
        {
          type: 'track',
          file: new File([blob], 'bedroom.mp4', { type: 'video/mp4' }),
          source: { width: 960, height: 540, rotation: 0 },
          span: { start: 0, end: 6 },
          pivot: 0,
          box: [309, 0, 208, 400],
          tier,
        },
        new AbortController().signal,
        () => {},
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
    const results = await page.evaluate(
      async ({ model, propagation, gpu }) => {
        const path = '/src/core/segmentation/inference.ts'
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
        const selection = new MaskInference(model, false, () => {})
        selection.backend = gpu ? 'webgpu' : 'wasm'
        const points: MaskPrompt[] = [{ kind: 'keep', x: 390 / width, y: 155 / height }]
        const select = () =>
          selection.select(ctx.getImageData(0, 0, width, height), 1, points, signal)
        const stats = []
        let alpha: Uint8Array
        try {
          const first = await select()
          stats.push(measure(first.alpha, 155, 65, 371, 315))
          // The first click may select just the shirt. Ask for the entire person.
          points.unshift({ kind: 'box', x0: 305 / width, y0: 0, x1: 520 / width, y1: 405 / height })
          points.push(
            { kind: 'keep', x: 400 / width, y: 65 / height },
            { kind: 'keep', x: 371 / width, y: 315 / height },
            { kind: 'exclude', x: 230 / width, y: 240 / height },
          )
          const refined = await select()
          if (![first.score, refined.score].every(Number.isFinite))
            throw Error('invalid mask score')
          alpha = refined.alpha
          stats.push(measure(alpha, 155, 65, 371, 315))
        } finally {
          selection.dispose()
        }
        if (!propagation) return stats

        const video = new MaskInference(propagation, true, () => {})
        video.backend = gpu ? 'webgpu' : 'wasm'
        try {
          const seed = await video.infer(canvas, [], true, signal, { kind: 'anchor', alpha })
          if (!seed.every((a: number, i: number) => a === alpha[i])) throw Error('changed seed')
          // Feed consecutive source frames. Check three hand-picked interior pixels per frame.
          for (const [frame, y, head, legX, legY] of [
            [1, 165, 80, 375, 342],
            [2, 180, 100, 370, 376],
            [3, 210, 120, 360, 400],
            [4, 230, 142, 360, 430],
            [5, 250, 155, 360, 435],
          ]) {
            await draw(frame)
            const next = await video.infer(canvas, [], false, signal)
            stats.push(measure(next, y, head, legX, legY))
          }
        } finally {
          video.dispose()
        }
        return stats
      },
      { model, propagation, gpu },
    )
    console.log(model, JSON.stringify(results))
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
