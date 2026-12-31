import { expect, test } from '@playwright/test'

interface SmokeResult {
  ok: boolean
  error?: string
  blankDiff?: number
  guidePixels?: number[][]
  diffs: Record<string, number>
  corners?: Record<string, number[]>
  imageCorners?: Record<string, number[]>
  svgAssetPixel?: number[]
  dataUrlError?: string
  stateRestored?: boolean
  halfFloatError?: number
  slotTransition?: {
    first: number[]
    last: number[]
    left: number[]
    right: number[]
    fallback: number[]
  }
  resourceFeature?: {
    glError: number
    minFilter: number
    anisotropy: number | null
    anisotropySupported: boolean
    srgbRaw: number[]
    outputPixel: number[]
  }
}

test('all presets execute through QuickJS + WebGL and restore host state', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.goto('/test/browser/fixtures/custom-effect-webgl.html')

  await page.waitForFunction(
    () =>
      (window as unknown as { __CUSTOM_EFFECT_SMOKE__?: SmokeResult }).__CUSTOM_EFFECT_SMOKE__ !==
      undefined,
    undefined,
    { timeout: 30_000 },
  )

  const result = await page.evaluate(
    () => (window as unknown as { __CUSTOM_EFFECT_SMOKE__: SmokeResult }).__CUSTOM_EFFECT_SMOKE__,
  )

  expect(pageErrors).toEqual([])
  if (!result.ok) throw new Error(result.error ?? 'custom effect smoke failed')
  expect(result.blankDiff).toBe(0)
  expect(result.guidePixels?.[0]).toEqual([0, 0, 255, 255])
  expect(result.guidePixels?.[1]?.slice(0, 3)).toEqual([
    expect.closeTo(127.5, -1),
    expect.closeTo(127.5, -1),
    expect.closeTo(127.5, -1),
  ])
  expect(result.guidePixels?.[2]).toEqual([255, 255, 0, 255])
  expect(result.stateRestored).toBe(true)
  expect(result.halfFloatError).toBe(0)

  // Blank template is a true passthrough: input quadrants keep their orientation.
  expect(result.corners?.bottomLeft).toEqual([0, 0, 255, 255])
  expect(result.corners?.bottomRight).toEqual([255, 255, 255, 255])
  expect(result.corners?.topLeft).toEqual([255, 0, 0, 255])
  expect(result.corners?.topRight).toEqual([0, 255, 0, 255])

  // Package image textures keep UV orientation and alpha through Blob URL upload.
  expect(result.imageCorners?.bottomLeft).toEqual([0, 0, 255, 128])
  expect(result.imageCorners?.bottomRight).toEqual([255, 255, 255, 255])
  expect(result.imageCorners?.topLeft).toEqual([255, 0, 0, 255])
  expect(result.imageCorners?.topRight).toEqual([0, 255, 0, 255])

  // Package .svg assets load through the same vector renderer.
  expect(result.svgAssetPixel).toEqual([34, 211, 238, 255])
  expect(result.dataUrlError).toContain('Blob URL')

  expect(result.diffs['parameter-demo']).toBeGreaterThan(4)
  expect(result.diffs['crossfade-transition']).toBe(0)
  // 纹理槽位：wipe 在 progress=0.5 时左半帧来自槽位 A、右半帧来自槽位 B；
  // 槽位清空后两个槽位都不可用，画面回落到主屏输入（绿）。
  const slotTransition = result.slotTransition
  if (!slotTransition) throw new Error('slot transition result missing')
  expect(slotTransition.first).toEqual([255, 0, 0, 255])
  expect(slotTransition.last).toEqual([0, 0, 255, 255])
  expect(slotTransition.left).toEqual([255, 0, 0, 255])
  expect(slotTransition.right).toEqual([0, 0, 255, 255])
  expect(slotTransition.fallback).toEqual([0, 255, 0, 255])

  const resourceFeature = result.resourceFeature
  if (!resourceFeature) throw new Error('resource feature result missing')
  expect(resourceFeature.glError).toBe(0)
  // LINEAR_MIPMAP_LINEAR proves the render target allocated a mip chain and
  // switched the sampler to mipmap filtering.
  expect(resourceFeature.minFilter).toBe(0x2703)
  if (resourceFeature.anisotropySupported) {
    expect(resourceFeature.anisotropy).toBe(4)
  }
  // textureLod(..., 1.0) samples a generated mip level; alpha carries the
  // sampled depth attachment value written by the scene pass.
  expect(resourceFeature.outputPixel[0]).toBeGreaterThan(100)
  expect(resourceFeature.outputPixel[1]).toBeGreaterThan(40)
  expect(resourceFeature.outputPixel[2]).toBeGreaterThan(10)
  expect(resourceFeature.outputPixel[3]).toBeGreaterThan(100)
  expect(resourceFeature.srgbRaw[0]).toBeGreaterThanOrEqual(120)
})

for (const withEffect of [false, true]) {
  test(`preview consumes borrowed video samples before yielding ${withEffect ? 'with a cold transition' : 'on two media tracks'}`, async ({
    page,
  }) => {
    await page.route('**/preview-frame-lifetime', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>WebGL preview</title>',
      }),
    )
    await page.goto('/preview-frame-lifetime')

    const result = await page.evaluate(async (withEffect) => {
      const entry = '/test/browser/fixtures/preview-frame-lifetime.ts'
      const { renderBorrowedPreviewFrames } = await import(entry)
      return renderBorrowedPreviewFrames(withEffect)
    }, withEffect)

    expect(result.effectError).toBeUndefined()
    expect(result.left).toEqual([255, 0, 0, 255])
    expect(result.right).toEqual([0, 0, 255, 255])
  })
}

test('does not recreate a removed effect or publish its pending preview frame', async ({
  page,
}) => {
  await page.route('**/preview-frame-lifetime', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>WebGL preview</title>',
    }),
  )
  await page.goto('/preview-frame-lifetime')
  const result = await page.evaluate(async () => {
    const entry = '/test/browser/fixtures/preview-frame-lifetime.ts'
    return (await import(entry)).removeDuringPreviewCompile()
  })
  expect(result).toEqual({ reads: 1, presented: false, error: undefined })
})
