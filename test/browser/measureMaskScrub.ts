import type { Page } from '@playwright/test'

/** 在 64 帧测试片段上往返拖动。只计画布更新，不把读数当作显示器实际帧率。 */
export async function measureMaskScrub(
  page: Page,
  label: 'tracking' | 'source' | 'draft' | 'reopened',
) {
  const strip = page.locator('.modal-overlay .strip')
  const rect = (await strip.boundingBox())!
  const x = (i: number) => rect.x + (rect.width * (i + 0.5)) / 64
  const y = rect.y + 6
  await page.mouse.move(x(0), y)
  const measure = await page.evaluateHandle(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('.modal-overlay .picture canvas')!
    const ctx = canvas.getContext('2d')!
    const method = 'drawImage'
    const start = performance.now()
    let last = start
    let longest = 0
    let updates = 0
    Object.defineProperty(ctx, method, {
      configurable: true,
      value: new Proxy(ctx[method], {
        apply(target, self, args) {
          const result = Reflect.apply(target, self, args)
          const now = performance.now()
          longest = Math.max(longest, now - last)
          last = now
          updates++
          return result
        },
      }),
    })
    return () => {
      const now = performance.now()
      Reflect.deleteProperty(ctx, method)
      return {
        ms: Math.round(now - start),
        updates,
        maxGapMs: Math.round(Math.max(longest, now - last)),
      }
    }
  })
  await page.mouse.down()
  await page.mouse.move(x(63), y, { steps: 63 })
  await page.mouse.move(x(0), y, { steps: 63 })
  console.log('Scrub', label, await measure.evaluate((stop) => stop()))
  await page.mouse.up()
  await measure.dispose()
  await page
    .locator(
      label === 'tracking'
        ? '.modal-overlay .viewport.selecting'
        : '.editor .directions .both:enabled',
    )
    .waitFor()
}
