import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
test.describe.configure({ timeout: 150000 })
test.use({ launchOptions: { args: process.env.MASK_GPU ? ['--enable-gpu'] : ['--disable-gpu'] } })

test('portrait WebGPU packs odd frames byte-exactly and rejects invalid alpha', async ({
  page,
}) => {
  test.skip(!process.env.MASK_GPU)
  await page.goto('/')
  await page.evaluate(async () => {
    const entry = '/src/core/agent/ptc/ai/segmentation/portraitGpu.ts'
    const { PortraitGpu } = await import(/* @vite-ignore */ entry)
    const device = await (await navigator.gpu.requestAdapter())!.requestDevice()
    try {
      // 每个半格左右各取一个相邻 float32，并覆盖越界值、非整字尾部和复用。
      const values = new Float32Array(257 * 3)
      const bits = new Uint32Array(values.buffer)
      for (let i = 0; i < 255; ++i) {
        values.fill((i + 0.5) / 255, 3 * i, 3 * i + 3)
        bits[3 * i]--
        bits[3 * i + 2]++
      }
      values.set([-1, 0, 1, 2, 0.25, 0.75], 765)
      const gpu = new PortraitGpu(device, 257, 3)
      const buffer = device.createBuffer({
        size: values.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      })
      for (const last of [0.75, NaN, Infinity, -Infinity, 0.3]) {
        values[values.length - 1] = last
        device.queue.writeBuffer(buffer, 0, values)
        if (!Number.isFinite(last)) {
          const error = await gpu.alpha(buffer).then(
            () => null,
            (e: Error) => e.message,
          )
          if (error !== 'RVM 输出无效') throw Error('invalid alpha accepted')
          continue
        }
        const result = await gpu.alpha(buffer)
        if (
          result.length !== values.length ||
          values.some((a, i) => result[i] !== Math.min(255, Math.max(0, Math.round(a * 255))))
        )
          throw Error('alpha packing mismatch')
      }
    } finally {
      device.destroy()
    }
  })
})

// 可复用 TGTrack 验收的本地样本。该画面人物位于偏左上方。
const bedroom = !process.env.MASK_SAMPLES && process.env.LIGHTCUT_SUBJECT_SAMPLES
const point = bedroom ? { x: 390 / 960, y: 155 / 540 } : { x: 0.5, y: 0.5 }
async function sampleImage(portrait = false) {
  const file = bedroom
    ? bedroom + '/bedroom/00000.jpg'
    : process.env.MASK_SAMPLES &&
      process.env.MASK_SAMPLES +
        (portrait ? '/人像分割/public/portrait.jpg' : '/通用分割/public/dog.jpg')
  return file ? (await readFile(file)).toString('base64') : undefined
}

for (const model of ['rvm-mobilenetv3', 'edgetam', 'rvm-resnet50', 'sam2.1-bplus']) {
  test('model ' + model, async ({ page }) => {
    test.skip(!process.env.MASK_MODELS)
    test.setTimeout(240000)
    await page.goto('/')
    const portrait = model.startsWith('rvm-')
    const sample = await sampleImage(portrait)
    const backend = process.env.MASK_GPU ? 'webgpu' : 'wasm'
    const result = await page.evaluate(
      async ({ model, sample, backend, portrait, point }) => {
        const entry = '/src/core/agent/ptc/ai/segmentation/inference.ts'
        const { MaskInference } = await import(/* @vite-ignore */ entry)
        const fixture = '/test/browser/segmentationHarness.ts'
        const { maskVideo } = await import(/* @vite-ignore */ fixture)
        const streamPath = '/src/core/agent/ptc/ai/segmentation/client.ts'
        const { readMasks } = await import(/* @vite-ignore */ streamPath)
        const source = document.createElement('canvas')
        source.width = 128
        source.height = 96
        const ctx = source.getContext('2d')!
        ctx.fillStyle = 'white'
        ctx.fillRect(30, 20, 60, 60)
        if (sample) {
          const image = new Image()
          image.src = 'data:image/jpeg;base64,' + sample
          await image.decode()
          source.width = 480
          source.height = Math.round((480 * image.height) / image.width)
          ctx.drawImage(image, 0, 0, source.width, source.height)
        }
        const results: number[] = []
        const { width, height } = source
        const signal = new AbortController().signal
        const check = (pixels: Uint8Array) => {
          if (pixels.length !== width * height) throw Error('output size mismatch')
          const visible = pixels.filter((v) => v > 128).length / pixels.length
          if (sample && (visible <= 0.001 || visible >= 0.999))
            throw Error('empty or full result ' + visible)
          const edges = pixels.some((v) => v > 0 && v < 255)
          if (sample && edges !== portrait) throw Error('unexpected alpha quantization')
          results.push(visible)
        }
        let subject
        if (!portrait) {
          const engine = new MaskInference(model, () => {})
          engine.backend = backend
          try {
            const { alpha } = await engine.select(
              ctx.getImageData(0, 0, width, height),
              [{ kind: 'keep', ...point }],
              signal,
            )
            check(alpha)
            subject = { anchor: 0, alpha }
          } finally {
            engine.dispose()
          }
        }
        const video = await maskVideo(source, 2)
        for (const stop of portrait ? [2, 1] : [2]) {
          const job = { ...video, range: { ...video.range, stop }, model, subject }
          for await (const pixels of readMasks(
            job,
            signal,
            () => signal.throwIfAborted(),
            () => {},
            backend,
          ))
            check(pixels)
        }
        return results
      },
      { model, sample, backend, portrait, point },
    )
    console.log({ model, backend, coverage: result })
    expect(result).toHaveLength(3)
  })
}

test('uses original source timestamps for 24/30/60, variable rate and offset video', async ({
  page,
}) => {
  await page.goto('/')
  await page.evaluate(async () => {
    const entry = '/test/browser/segmentationHarness.ts'
    await (await import(/* @vite-ignore */ entry)).checkSourceTimes()
  })
})

test('measures selection, same-frame refinement and propagation from a confirmed mask', async ({
  page,
}) => {
  test.skip(!process.env.MASK_MODELS || (!process.env.MASK_SAMPLES && !bedroom))
  test.setTimeout(360000)
  const sample = await sampleImage()
  const backend = process.env.MASK_GPU ? 'webgpu' : 'wasm'
  await page.goto('/')
  const requests = new Set<string>()
  page.on('request', (r) => {
    const model = r.url().match(/\/models\/([^/]+)\//)?.[1]
    if (model) requests.add(model)
  })
  const results = await page.evaluate(
    async ({ sample, backend, point }) => {
      const entry = '/src/core/agent/ptc/ai/segmentation/inference.ts'
      const { MaskInference } = await import(/* @vite-ignore */ entry)
      const img = new Image()
      img.src = 'data:image/jpeg;base64,' + sample
      await img.decode()
      const canvas = document.createElement('canvas')
      const w = (canvas.width = 480),
        h = (canvas.height = Math.round((w * img.height) / img.width))
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      const signal = new AbortController().signal
      const results = []
      for (const [model, video] of [
        ['sam2.1-hiera-tiny', 'edgetam'],
        ['sam2.1-bplus', 'sam2.1-bplus'],
      ]) {
        ctx.drawImage(img, 0, 0, w, h)
        let loadMs = 0
        const starts = new Map<string, number>()
        const engine = new MaskInference(
          model,
          ({ part, stage }: { part: string; stage: string }) => {
            if (!starts.has(part)) starts.set(part, performance.now())
            if (stage === 'ready') loadMs += performance.now() - starts.get(part)!
          },
        )
        engine.backend = backend
        const t = performance.now()
        let alpha: Uint8Array
        const points = [{ kind: 'keep', ...point }]
        let firstMs, refineMs
        try {
          const first = await engine.select(ctx.getImageData(0, 0, w, h), points, signal)
          firstMs = performance.now() - t
          if (!Number.isFinite(first.score) || !first.alpha.includes(255))
            throw Error('empty selection')
          points.push({ kind: 'exclude', x: 0.05, y: 0.05 })
          const t2 = performance.now()
          alpha = (await engine.select(ctx.getImageData(0, 0, w, h), points, signal)).alpha
          refineMs = performance.now() - t2
          if (starts.size !== 2 || !alpha.includes(255)) throw Error('invalid refinement')
        } finally {
          engine.dispose()
        }
        const fixture = '/test/browser/segmentationHarness.ts'
        const { maskVideo } = await import(/* @vite-ignore */ fixture)
        const streamPath = '/src/core/agent/ptc/ai/segmentation/client.ts'
        const { readMasks } = await import(/* @vite-ignore */ streamPath)
        const source = await maskVideo(canvas, 2, (i: number) => ctx.drawImage(img, 5 * i, 0, w, h))
        const init = performance.now()
        const stream = readMasks(
          { ...source, model: video, subject: { anchor: 0, alpha } },
          signal,
          () => signal.throwIfAborted(),
          () => {},
          backend,
        )
        try {
          const anchor = (await stream.next()).value
          if (!anchor || !anchor.every((v: number, i: number) => v === alpha[i]))
            throw Error('changed seed')
          const step = performance.now()
          const next = (await stream.next()).value
          if (!next || !next.includes(255) || next.some((x: number) => x !== 0 && x !== 255))
            throw Error('invalid propagation')
          results.push({
            model,
            video,
            loadMs,
            firstMs,
            refineMs,
            initMs: step - init,
            propagateMs: performance.now() - step,
          })
        } finally {
          await stream.return()
        }
      }
      return results
    },
    { sample, backend, point },
  )
  console.log(backend, results, [...requests])
  expect([...requests].filter((id) => id.startsWith('mask-')).sort()).toEqual(
    ['edgetam', 'sam2.1-bplus'].flatMap((m) =>
      ['attention', 'decoder', 'encoder', 'memory'].map((g) => 'mask-' + m + '-1024-' + g),
    ),
  )
})
