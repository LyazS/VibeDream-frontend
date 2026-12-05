import { expect, test } from '@playwright/test'

interface SmokeResult {
  ok: boolean
  error?: string
  blankDiff?: number
  diffs: Record<string, number>
  corners?: Record<string, number[]>
  stateRestored?: boolean
  halfFloatError?: number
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

  for (const presetId of [
    'neon-pulse',
    'glitch-slice',
    'vintage-vhs',
    'teal-orange',
    'parameter-demo',
  ]) {
    expect(result.diffs[presetId], `${presetId} should change the input`).toBeGreaterThan(4)
  }
})
