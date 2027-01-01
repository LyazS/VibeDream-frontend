import { existsSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

test.use({ launchOptions: { args: ['--disable-gpu'] } })

async function localAssets(page: Page) {
  test.skip(
    !existsSync('.model-assets/models/beat_this_small0'),
    'run npm run assets:prepare first',
  )
  const uploads: string[] = []
  page.on('request', (request) => {
    if (request.postDataBuffer()) uploads.push(request.url())
  })
  page.on('console', (message) => {
    if (message.text().includes('执行提供程序')) console.log(message.text())
  })
  await page
    .context()
    .route(
      /\/(models\/(beat_this_small0|htdemucs-core|harmonix-fold\d)|wasm\/(onnxruntime|music-analysis))\/sha256-[a-f0-9]+\/[\w.-]+$/,
      (route) => {
        const path = new URL(route.request().url()).pathname.replace(/^\/\.model-assets\//, '/')
        return route.fulfill({
          path: '.model-assets' + path,
          headers: { 'access-control-allow-origin': '*' },
        })
      },
    )
  return uploads
}

test('runs Beat This, HTDemucs, DSP and the full Harmonix ensemble on a blank page', async ({
  page,
}) => {
  test.setTimeout(600000)
  const uploads = await localAssets(page)
  await page.route('**/music-test.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  )
  await page.goto('/music-test.html')
  const { beats, result, stages, progress, elapsed } = await page.evaluate(async () => {
    const path = '/test/browser/musicHarness.ts'
    return (await import(/* @vite-ignore */ path)).analyzeIndependently()
  })
  console.log(
    'Music inference (ms)',
    JSON.stringify({
      elapsed,
      beats: beats.length,
      bpm: result.bpm,
      segments: result.segments.length,
      anchors: result.editingAnchors.length,
    }),
  )
  expect(beats.length).toBeGreaterThan(0)
  for (const { sourceFrame } of beats) {
    expect(sourceFrame).toBeGreaterThanOrEqual(45)
    expect(sourceFrame).toBeLessThan(450)
  }
  expect(result.input.sampleRate).toBe(44100)
  expect(result.input.durationSeconds).toBeCloseTo(76 + 529 / 44100, 5)
  expect(result.beatPositions.length).toBe(result.beats.length)
  expect(result.segments[0].start).toBe(0)
  expect(result.segments.at(-1).end).toBe(result.input.durationSeconds)
  expect(result.editingAnchors.at(-1).time).toBe(result.input.durationSeconds)
  expect(new Set(progress).size).toBe(progress.length)
  expect(progress.filter((key) => key.startsWith('decoding-audio/'))).toEqual(
    Array.from({ length: 9 }, (_, i) => 'decoding-audio/' + (i + 7)),
  )
  expect(progress.at(-1)).toBe('building-anchors/100')
  await test
    .info()
    .attach('music-structure.json', {
      body: JSON.stringify(result),
      contentType: 'application/json',
    })
  expect(stages).toContain('running-ensemble')
  expect(stages).toContain('building-anchors')
  expect(uploads).toEqual([])
})

test('PTC analyzes audio and video in source frames, interrupts a local Worker and leaves the project unchanged', async ({
  page,
}) => {
  test.setTimeout(120000)
  const uploads = await localAssets(page)
  await page.goto('/')
  await expect(page.locator('.workspace-name')).toHaveText('automation')
  await page.evaluate(async () => {
    const path = '/test/browser/opfsHarness.ts'
    return (await import(/* @vite-ignore */ path)).createProject()
  })
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const path = '/test/browser/opfsHarness.ts'
        return (await import(/* @vite-ignore */ path)).projectReady()
      }),
    )
    .toBe(true)
  const result = await page.evaluate(async () => {
    const path = '/test/browser/musicHarness.ts'
    return (await import(/* @vite-ignore */ path)).analyzeProject()
  })
  expect(result.silent.failure).toMatchObject({ code: 'unsupported_asset_type' })
  expect(result.short.failure).toMatchObject({ code: 'invalid_range' })
  expect(result.video.failure).toBeUndefined()
  expect(result.video.shown[0].text).toMatch(/^source 0 6[01]\n$/)
  expect(result.cancelled.failure).toMatchObject({ code: 'cancelled' })
  expect(result.cancelled.shown).toHaveLength(0)
  expect(result.stopped).toBe(1)
  expect(result.beats.failure).toBeUndefined()
  const detection = JSON.parse(result.beats.shown[0].text)
  expect(detection).toMatchObject({ timeBase: 'source', start: 45, stop: 450 })
  expect(detection.beats.length).toBeGreaterThan(0)
  expect(result.after).toBe(result.before)
  expect(uploads).toEqual([])
})

test('recovers a corrupt Beat This cache and reports bounded monotonic progress across windows', async ({
  page,
}) => {
  test.setTimeout(120000)
  const uploads = await localAssets(page)
  await page.route('**/music-test.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  )
  await page.goto('/music-test.html')
  const { cold, warm, beatCount, restored } = await page.evaluate(async () => {
    const manifest = '/src/generated/model-manifest.ts'
    const harness = '/test/browser/musicHarness.ts'
    const client = '/src/core/agent/ptc/ai/beatthis/client.ts'
    const { modelManifest } = await import(/* @vite-ignore */ manifest)
    const { pulseFile } = await import(/* @vite-ignore */ harness)
    const { detectBeatThis } = await import(/* @vite-ignore */ client)
    const model = modelManifest.beat_this_small0
    const cache = await caches.open('lightcut-onnx-models-v1')
    const key = '/__onnx_model_cache__/beat_this_small0/' + model.version
    await cache.put(key, new Response('bad'))
    type Event = { current: number; stage: string; audioCurrentSeconds?: number }
    const cold: Event[] = []
    const warm: Event[] = []
    const beats = await detectBeatThis({ start: 0, stop: 3600 }, pulseFile(120), {
      onProgress: (event: Event) => cold.push(event),
    })
    const restored = (await (await cache.match(key))?.arrayBuffer())?.byteLength === model.size
    await detectBeatThis({ start: 0, stop: 300 }, pulseFile(10), {
      onProgress: (event: Event) => warm.push(event),
    })
    return { cold, warm, beatCount: beats.length, restored }
  })
  expect(restored).toBe(true)
  expect(cold.map((e) => e.stage)).toContain('downloading-model')
  expect(warm.map((e) => e.stage)).toContain('loading-from-cache')
  expect(warm.map((e) => e.stage)).not.toContain('downloading-model')
  expect(beatCount).toBeGreaterThan(0)
  expect(cold.length).toBeLessThan(110)
  expect(cold.find((e) => e.stage === 'detecting-beats')?.current).toBeLessThan(40)
  expect(cold.find((e) => e.current === 80)?.audioCurrentSeconds).toBeGreaterThan(118)
  for (const events of [cold, warm]) {
    for (let i = 1; i < events.length; i++) {
      const a = events[i - 1]!,
        b = events[i]!
      expect(b.current).toBeGreaterThanOrEqual(a.current)
      if (a.stage === b.stage) expect(b.current).toBeGreaterThan(a.current)
    }
    expect(events.at(-1)?.current).toBe(100)
  }
  expect(uploads).toEqual([])
})
