import { expect, test } from '@playwright/test'

interface SmokeResult {
  ok: boolean
  error?: string
  blankDiff?: number
  diffs: Record<string, number>
  corners?: Record<string, number[]>
  imageCorners?: Record<string, number[]>
  svgAssetPixel?: number[]
  dataUrlError?: string
  stateRestored?: boolean
  halfFloatError?: number
  resourceFeature?: {
    glError: number
    minFilter: number
    anisotropy: number | null
    anisotropySupported: boolean
    srgbRaw: number[]
    outputPixel: number[]
  }
}

test('all presets execute through Lua + WebGL and restore host state', async ({ page }) => {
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

  for (const presetId of [
    'neon-pulse',
    'glitch-slice',
    'vintage-vhs',
    'teal-orange',
    'parameter-demo',
    'image-sampler',
    'lut-grade',
    'text-layout',
    'vector-badge',
  ]) {
    expect(result.diffs[presetId], `${presetId} should change the input`).toBeGreaterThan(4)
  }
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
