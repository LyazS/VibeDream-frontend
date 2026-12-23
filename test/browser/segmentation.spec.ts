import { measureMaskScrub } from './measureMaskScrub'
import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
test.describe.configure({ timeout: 150000 })

for (const mode of ['opfs', 'directory'] as const) {
  for (const [width, height, count] of [
    [320, 180, 61],
    [65, 47, 1],
  ] as const) {
    test(`mask ${mode} ${width}x${height} x ${count}`, async ({ page }) => {
      await page.goto('/')
      page.on('console', (msg) => {
        if (msg.type() === 'error') console.log(msg.text())
      })
      console.log(
        await page.evaluate(
          async (args) => {
            const entry = '/test/browser/segmentationHarness.ts'
            const { exercise } = await import(/* @vite-ignore */ entry)
            return exercise(...args)
          },
          [mode, width, height, count],
        ),
      )
    })
  }
}

test('measure 1080p mask storage and random seeks', async ({ page }) => {
  test.skip(!process.env.MASK_BENCH, 'Set MASK_BENCH=1 to run the 1800-frame benchmark')
  test.setTimeout(900_000)
  await page.goto('/')
  const session = await page.context().newCDPSession(page)
  let peak = 0
  const monitor = setInterval(async () => {
    const heap = await session.send('Runtime.getHeapUsage').catch(() => undefined)
    if (heap) peak = Math.max(peak, heap.usedSize + heap.backingStorageSize)
  }, 250)
  try {
    const result = await page.evaluate(async () => {
      const entry = '/test/browser/segmentationHarness.ts'
      const { exercise } = await import(/* @vite-ignore */ entry)
      return exercise('opfs', 1920, 1080, 1800)
    })
    console.log({ ...result, peakJsAndBackingBytes: peak })
  } finally {
    clearInterval(monitor)
    await session.detach()
  }
})

test('retains an unbound shared mask and neighboring prompts after partial rewrite and reload', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.locator('.workspace-name')).toHaveText('automation')
  const project = async (action: 'createProject' | 'projectReady') =>
    page.evaluate(async (method) => {
      const entry = '/test/browser/opfsHarness.ts'
      const harness = await import(/* @vite-ignore */ entry)
      return harness[method]()
    }, action)
  await project('createProject')
  const check = async (id?: string) => {
    await expect.poll(() => project('projectReady')).toBe(true)
    return page.evaluate(async (mediaId) => {
      const entry = '/test/browser/segmentationHarness.ts'
      const harness = await import(/* @vite-ignore */ entry)
      return harness.exerciseProject(mediaId)
    }, id)
  }
  const stored = await check()
  expect(stored).toMatchObject({ name: 'renamed', values: [0, 89, 255], prompts: [3, 5] })
  await page.reload()
  expect(await check(stored.id)).toEqual(stored)
})

test('portrait WebGPU packs odd frames byte-exactly and rejects invalid alpha', async ({
  page,
}) => {
  test.skip(!process.env.MASK_GPU)
  await page.goto('/')
  await page.evaluate(async () => {
    const entry = '/src/core/segmentation/portraitGpu.ts'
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

test('portrait GPU preview keeps orientation, compare boundary and alpha', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const entry = '/src/core/segmentation/portraitPreview.ts'
    const { createPortraitPreview } = await import(/* @vite-ignore */ entry)
    const preview = createPortraitPreview(3, 2)
    const source = document.createElement('canvas')
    source.width = 3
    source.height = 2
    const ctx = source.getContext('2d')!
    ctx.fillStyle = 'red'
    ctx.fillRect(0, 0, 3, 1)
    ctx.fillStyle = 'blue'
    ctx.fillRect(0, 1, 3, 1)
    const dest = new OffscreenCanvas(3, 2).getContext('2d')!
    const draw = (view: string) => {
      dest.globalCompositeOperation = 'copy'
      dest.drawImage(preview.draw(source, Uint8Array.of(0, 128, 255, 0, 0, 64), 1, view), 0, 0)
      return [...dest.getImageData(0, 0, 3, 2).data]
    }
    try {
      return [draw('cutout'), draw('matte'), draw('overlay')]
    } finally {
      preview.dispose()
    }
  })
  expect(result[0]).toEqual([
    255, 0, 0, 255, 255, 0, 0, 128, 255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0, 0, 0, 255, 64,
  ])
  expect(result[1].slice(0, 8)).toEqual([255, 0, 0, 255, 128, 128, 128, 255])
  expect(result[2].slice(4, 8)).toEqual([223, 64, 51, 255])
})

for (const model of ['rvm-mobilenetv3', 'edgetam', 'rvm-resnet50', 'sam2.1-bplus']) {
  test('model ' + model, async ({ page }) => {
    test.skip(!process.env.MASK_MODELS)
    test.setTimeout(240000)
    await page.goto('/')
    const portrait = model.startsWith('rvm-')
    const sample = process.env.MASK_SAMPLES
      ? (
          await readFile(
            process.env.MASK_SAMPLES +
              (portrait ? '/人像分割/public/portrait.jpg' : '/通用分割/public/dog.jpg'),
          )
        ).toString('base64')
      : undefined
    const backend = process.env.MASK_GPU ? 'webgpu' : 'wasm'
    const result = await page.evaluate(
      async ({ model, sample, backend, portrait }) => {
        const entry = '/src/core/segmentation/inference.ts'
        const { MaskInference } = await import(/* @vite-ignore */ entry)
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
        const results = []
        for (const video of [true, false]) {
          const engine = new MaskInference(model, video, () => {})
          engine.backend = backend
          try {
            for (let i = 0; i < (video ? 2 : 1); i++) {
              const pixels = await engine.infer(
                source,
                [{ frame: 0, kind: 'keep', x: 0.5, y: 0.5 }],
                i === 0,
                new AbortController().signal,
              )
              if (pixels.length !== source.width * source.height)
                throw Error('output size mismatch')
              const visible = pixels.filter((v: number) => v > 128).length / pixels.length
              if (sample && (visible <= 0.001 || visible >= 0.999))
                throw Error('empty or full result ' + visible)
              const edges = pixels.some((v: number) => v > 0 && v < 255)
              if (sample && edges !== portrait) throw Error('unexpected alpha quantization')
              results.push(visible)
            }
          } finally {
            engine.dispose()
          }
        }
        return results
      },
      { model, sample, backend, portrait },
    )
    console.log({ model, backend, coverage: result })
    expect(result).toHaveLength(3)
  })
}

async function setupClip(
  page: import('@playwright/test').Page,
  end = 8,
  tab = 'Cutout',
  video = 'red.webm',
) {
  await page.goto('/')
  await expect(page.locator('.workspace-name')).toHaveText('automation')
  await page.evaluate(async () => {
    const entry = '/test/browser/opfsHarness.ts'
    const h = await import(/* @vite-ignore */ entry)
    await h.createProject()
  })
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const entry = '/test/browser/opfsHarness.ts'
        return (await import(/* @vite-ignore */ entry)).projectReady()
      }),
    )
    .toBe(true)
  await page.evaluate(
    async ({ end, video }) => {
      const entry = '/test/browser/opfsHarness.ts'
      const h = await import(/* @vite-ignore */ entry)
      await h.selectTrackingClip((await h.importVideo(video)).mediaId, end, end - 4, 4)
    },
    { end, video },
  )
  await page.locator('.property-tabs').getByText(tab, { exact: true }).click({ timeout: 15000 })
}

test('editor runs portrait inference, saves unbound, edits, binds and undoes', async ({
  page,
}, info) => {
  test.setTimeout(120000)
  await setupClip(page)
  const click = (name: string) =>
    page.getByRole('button', { name, exact: true }).click({ timeout: 30000 })
  await click('Add mask')
  await page.getByRole('menuitem', { name: 'Portrait' }).click()
  await expect(page.locator('.modal-header strong')).toHaveText('Portrait')
  await expect(page.locator('.editor')).toContainText('RVM MobileNetV3')
  await expect(page.locator('.editor .tools')).toHaveCount(0)
  await expect(page.locator('.editor .timecode')).toHaveText('00:00+04')
  await expect(page.locator('.editor .ruler span')).toHaveText([
    '00:00+04',
    '00:00+05',
    '00:00+06',
    '00:00+07',
  ])
  await click('Maximize')
  await click('Restore')
  await click('Preview frame')
  await expect(page.locator('.picture .divider')).toBeVisible({ timeout: 30000 })
  await page.locator('.picture').click({ position: { x: 80, y: 90 } })
  await expect
    .poll(async () =>
      page
        .locator('.picture .divider')
        .evaluate((node) => parseFloat((node as HTMLElement).style.left)),
    )
    .toBeLessThan(25)
  await page.screenshot({ path: info.outputPath('portrait-preview.png') })
  await click('Confirm frame')
  await click('Cut out both ways')
  await expect(page.locator('.strip .status i.done').last()).toBeVisible()
  await click('Save mask')
  await expect(page.locator('.masks .card')).toContainText('Complete')
  await expect(page.locator('.masks .card')).toContainText('00:00+04 – 00:00+08')
  const enable = page.getByLabel('Enable cutout')
  await expect(enable).not.toBeChecked()
  await page.locator('.masks .select-trigger').click()
  await page.locator('.masks [role=option]').nth(1).click()
  await expect(enable).not.toBeChecked()
  await enable.check()
  await page.getByLabel('Invert mask').check()
  await page.locator('.masks').screenshot({ path: info.outputPath('mask-panel.png') })
  await page.locator('.masks .card').click()
  await expect(page.locator('.modal-header strong')).toHaveText('Portrait')
  await expect(page.getByLabel('Compare')).toBeChecked()
  await page.getByLabel('Mask name').fill('Edited')
  await click('Save mask')
  await expect(page.locator('.masks .card')).toContainText('Edited')
  await expect(enable).toBeChecked()
  await expect(page.getByLabel('Invert mask')).toBeChecked()
  await page.evaluate(async () => {
    const entry = '/src/core/unifiedStore.ts'
    await (await import(/* @vite-ignore */ entry)).useUnifiedStore().undo()
  })
  await expect(page.getByLabel('Invert mask')).not.toBeChecked()
  await expect(enable).toBeChecked()
  await page.locator('.masks .delete').click()
  await expect(page.locator('.masks [role=status]')).toContainText('1 clip')
  await page.keyboard.press('Escape')
  await expect(page.locator('.masks [role=status]')).toHaveCount(0)
  await page.locator('.masks .delete').click()
  await click('Confirm delete')
  await expect(page.locator('.masks')).toContainText('Mask unavailable')
})

test('masked frames reach preview, capture, history and split copies', async ({ page }) => {
  await setupClip(page)
  const values = await page.evaluate(async () => {
    const entry = '/test/browser/segmentationHarness.ts'
    return (await import(/* @vite-ignore */ entry)).checkPixels()
  })
  expect(values[0]).toBeLessThan(15)
  expect(values[1]).toBeGreaterThan(180)
  expect(values[2]).toBeGreaterThan(180)
  expect(values[3]).toBeLessThan(15)
})

test('video exports pin the mask version at 30 and 60 fps', async ({ page }) => {
  test.setTimeout(150000)
  await setupClip(page)
  const values = await page.evaluate(async () => {
    const entry = '/test/browser/segmentationHarness.ts'
    return (await import(/* @vite-ignore */ entry)).exportMasks()
  })
  expect(values).toEqual([false, true, false, true, true, false, true, false])
})

test('image object mask persists one frame through stretching and project reload', async ({
  page,
}) => {
  test.setTimeout(150000)
  await setupClip(page)
  await page.evaluate(async () => {
    const entry = '/test/browser/segmentationHarness.ts'
    await (await import(/* @vite-ignore */ entry)).attachImage()
  })
  const click = (name: string) =>
    page.getByRole('button', { name, exact: true }).click({ timeout: 30000 })
  await click('Add mask')
  await page.getByRole('menuitem', { name: 'Select subject' }).click()
  await expect(page.locator('.modal-header strong')).toHaveText('Select subject')
  await expect(page.locator('.editor .strip')).toHaveCount(0)
  await expect(page.getByLabel('Compare')).toHaveCount(0)
  await expect(page.locator('.editor')).toContainText('EdgeTAM')
  const picture = page.locator('.editor .picture')
  await expect(page.locator('.viewport')).toHaveClass(/selecting/)
  await picture.hover()
  await page.keyboard.down('Alt')
  await page.mouse.wheel(0, -140)
  await page.keyboard.up('Alt')
  await expect(page.locator('.viewport .caption')).toHaveText(/20[01]%/)
  await page.getByTitle('Reset preview zoom').click()
  await click('Box')
  const rect = (await picture.boundingBox())!
  await page.mouse.move(rect.x + rect.width * 0.2, rect.y + rect.height * 0.2)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * 0.8, rect.y + rect.height * 0.8)
  await page.mouse.up()
  await expect(picture.locator('.handle')).toHaveCount(8, { timeout: 45000 })
  const corner = await picture.locator('[data-handle=se]').boundingBox()
  await page.mouse.move(corner!.x + 4, corner!.y + 4)
  await page.mouse.down()
  await page.mouse.move(corner!.x - 32, corner!.y - 32)
  await page.mouse.up()
  await expect(picture.locator('.handle')).toHaveCount(8)
  await expect(picture.locator('rect.candidate')).toHaveCount(1)
  await picture.click({ button: 'right', position: { x: 30, y: 30 } })
  await expect(picture.locator('.negative')).toHaveCount(1)
  await click('Confirm selection')
  await click('Save mask')
  await expect(page.locator('.masks .card')).toContainText('Complete')
  await page.locator('.masks .select-trigger').click()
  await page.locator('.masks [role=option]').nth(1).click()
  await page.getByLabel('Enable cutout').check()
  await page.evaluate(async () => {
    const entry = '/test/browser/opfsHarness.ts'
    await (await import(/* @vite-ignore */ entry)).saveTrackingProject()
  })
  await page.reload()
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const entry = '/test/browser/opfsHarness.ts'
        return (await import(/* @vite-ignore */ entry)).projectReady()
      }),
    )
    .toBe(true)
  const info = await page.evaluate(async () => {
    const entry = '/test/browser/segmentationHarness.ts'
    return (await import(/* @vite-ignore */ entry)).checkImage()
  })
  expect(info).toEqual({ start: 0, end: 1, enabled: true, first: 151 * 93, last: 151 * 93 })
})

test('uses original source timestamps for 24/30/60, variable rate and offset video', async ({
  page,
}) => {
  await page.goto('/')
  await page.evaluate(async () => {
    const entry = '/test/browser/segmentationHarness.ts'
    await (await import(/* @vite-ignore */ entry)).checkSourceTimes()
  })
})

test('slot texture uses the upright mask with inversion, expansion, shrink and feather', async ({
  page,
}) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const entry = '/test/browser/segmentationHarness.ts'
    return (await import(/* @vite-ignore */ entry)).checkSlot()
  })
  expect(result).toEqual([
    [255, 255, 255, 0, 0, 0],
    [0, 0, 0, 255, 255, 255],
    [255, 255, 255, 255, 0, 0],
    [255, 255, 0, 0, 0, 0],
    [255, 255, 191, 64, 0, 0],
    [255, 255, 255, 191, 64, 0],
  ])
})

test('hovering a keep or exclusion point shows a yellow minus and removes only that point', async ({
  page,
}, info) => {
  await setupClip(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Add mask').click()
  await page.getByRole('menuitem', { name: 'Select subject' }).click()
  const picture = page.locator('.editor .picture')
  const remove = button('Remove keep point')
  const removeExclude = button('Remove exclusion point')
  const checkPointColors = async () => {
    await expect(picture.locator('circle:not(.negative)')).toHaveCSS('fill', 'rgb(76, 175, 80)')
    await expect(picture.locator('circle.negative')).toHaveCSS('fill', 'rgb(231, 76, 60)')
  }
  const confirm = button('Confirm frame')
  const modal = page.locator('.modal-overlay')
  await expect(page.locator('.viewport')).toHaveClass(/selecting/)
  const pixels = () =>
    picture
      .locator('canvas')
      .first()
      .evaluate((el: HTMLCanvasElement) => el.toDataURL())
  const original = await pixels()
  await picture.click()
  await expect(confirm).toBeEnabled({ timeout: 45000 })
  await remove.hover()
  await page.keyboard.down('Alt')
  await page.mouse.wheel(0, -140)
  await page.keyboard.up('Alt')
  await expect(page.locator('.viewport .caption')).toHaveText(/20[01]%/)
  await remove.hover()
  await expect(remove).toHaveCSS('background-color', 'rgb(255, 219, 69)')
  expect(await remove.evaluate((el) => getComputedStyle(el, '::after').width)).toBe('9px')
  await page.screenshot({ path: info.outputPath('remove-keep-point.png') })
  await page.mouse.move(1, 1)
  await expect(remove).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await remove.click()
  await expect(picture.locator('circle')).toHaveCount(0)
  await expect(confirm).toHaveCount(0)
  expect(await pixels()).toBe(original)
  await expect(button('Preview frame')).toBeDisabled()
  await expect(page.locator('.editor .strip')).not.toHaveClass(/locked/)
  await modal.getByTitle('Undo', { exact: true }).click()
  await expect(confirm).toBeEnabled()
  await expect(remove).toHaveCount(1)
  await modal.getByTitle('Redo', { exact: true }).click()
  await expect(picture.locator('circle')).toHaveCount(0)
  await page.getByTitle('Reset preview zoom').click()
  await picture.click({ button: 'right', position: { x: 30, y: 30 } })
  await picture.click()
  await expect(confirm).toBeEnabled()
  await picture.click({ position: { x: 110, y: 100 } })
  await expect(remove).toHaveCount(2)
  await remove.first().click()
  await expect(confirm).toBeEnabled()
  await expect(remove).toHaveCount(1)
  await expect(picture.locator('circle.negative')).toHaveCount(1)
  await removeExclude.hover()
  await expect(removeExclude).toHaveCSS('background-color', 'rgb(255, 219, 69)')
  expect(await removeExclude.evaluate((el) => getComputedStyle(el, '::after').width)).toBe('9px')
  await removeExclude.click()
  await expect(confirm).toBeEnabled()
  await expect(remove).toHaveCount(1)
  await expect(picture.locator('circle.negative')).toHaveCount(0)
  await modal.getByTitle('Undo', { exact: true }).click()
  await expect(removeExclude).toHaveCount(1)
  await checkPointColors()
  await confirm.click()
  await expect(page.locator('.strip .anchor')).toHaveCount(1)
  await checkPointColors()
  await button('Save mask').click()
  await page.locator('.masks .card').click()
  await page.locator('.strip .anchor').click()
  await expect(button('Correct mask')).toBeEnabled()
  await checkPointColors()
  await expect(remove).toHaveCount(0)
  await expect(removeExclude).toHaveCount(0)
  await button('Correct mask').click()
  await checkPointColors()
  await remove.click()
  await expect(picture.locator('circle.negative')).toHaveCount(1)
  await expect(button('Preview frame')).toBeDisabled()
  expect(await pixels()).toBe(original)
  await modal.getByTitle('Undo', { exact: true }).click()
  await expect(remove).toHaveCount(1)
  await expect(button('Save mask')).toBeEnabled()
})

test('object video fills only between anchors, supports draft undo and cancellation', async ({
  page,
}, info) => {
  await setupClip(page)
  const click = (name: string) =>
    page.getByRole('button', { name, exact: true }).click({ timeout: 45000 })
  await click('Add mask')
  await page.getByRole('menuitem', { name: 'Select subject' }).click()
  const canvas = page.locator('.editor .picture')
  await expect.poll(async () => (await canvas.boundingBox())?.width).toBeGreaterThan(500)
  await expect(page.locator('.viewport')).toHaveClass(/selecting/)
  await canvas.click()
  await click('Confirm frame')
  await expect(page.locator('.strip .anchor')).toHaveCount(1)
  await expect(page.locator('.editor .strip')).not.toHaveClass(/locked/)
  await page.keyboard.press('End')
  await expect(page.locator('.editor .timecode')).toHaveText('00:00+07')
  await expect(page.locator('.editor .frame-info')).toContainText('Frame 8')
  await expect(page.locator('.editor .viewport')).toHaveClass(/selecting/)
  await expect(page.locator('.viewport')).toHaveClass(/selecting/)
  await canvas.click()
  await click('Confirm frame')
  await expect(page.locator('.strip .anchor')).toHaveCount(2)
  await page.locator('.strip .anchor').first().click()
  await expect(page.locator('.editor .frame-info')).toContainText('Frame 5')
  await click('Track forward')
  await expect(page.locator('.strip .status i.done')).toHaveCount(1, { timeout: 60000 })
  await expect(page.locator('.strip .status i.confirmed')).toHaveCount(2)
  await page.screenshot({ path: info.outputPath('mask-editor.png') })
  await click('Prev. anchor')
  await expect(page.locator('.editor .frame-info')).toContainText('Frame 5')
  await page.locator('.editor .controls').getByTitle('Play', { exact: true }).click()
  await expect(page.locator('.editor .frame-info')).toContainText('Frame 8')
  await expect(page.locator('.editor .controls').getByTitle('Play', { exact: true })).toBeVisible()
  await page.locator('.modal-overlay').getByTitle('Undo', { exact: true }).click()
  await expect(page.locator('.strip .status i.done')).toHaveCount(0)
  await page.locator('.modal-overlay').getByTitle('Redo', { exact: true }).click()
  await click('Save mask')
  await expect(page.locator('.masks .card')).toContainText('Complete')
  await page.locator('.masks .card').click()
  await expect(page.locator('.strip .anchor')).toHaveCount(2)
  await page.getByLabel('Mask name').fill('Discard this')
  await click('Cancel')
  await click('Discard')
  await expect(page.locator('.masks .card')).toContainText('Mask 1')
})

test('stopping portrait processing saves a continuous prefix and reports the uncovered tail', async ({
  page,
}) => {
  await setupClip(page, 30)
  const click = (name: string) =>
    page.getByRole('button', { name, exact: true }).click({ timeout: 45000 })
  await click('Add mask')
  await page.getByRole('menuitem', { name: 'Portrait' }).click()
  // 26 帧无法被 8 个刻度等分，每个刻度仍要对齐到实际的素材帧。
  await expect(page.locator('.editor .ruler span')).toHaveText([
    '00:00+04',
    '00:00+07',
    '00:00+10',
    '00:00+13',
    '00:00+17',
    '00:00+20',
    '00:00+23',
    '00:00+26',
  ])
  await click('Cut out forward')
  await page.locator('.editor').getByRole('button', { name: 'Stop and keep', exact: true }).click()
  await click('Save mask')
  await expect(page.locator('.masks .card')).toContainText('Partial')
  await page.locator('.masks .select-trigger').click()
  await page.locator('.masks [role=option]').nth(1).click()
  await expect(page.locator('.masks .options')).toContainText(
    /Uncovered · 00:00\+\d{2} – 00:01\+00/,
  )
})

test('scrubbing coalesces slow seeks, paints during a drag and settles on the released frame', async ({
  page,
}) => {
  await setupClip(page, 30)
  await page.evaluate(async () => {
    const entry = '/test/browser/segmentationHarness.ts'
    await (await import(/* @vite-ignore */ entry)).saveScrubMask()
  })
  await page.locator('.masks .card').click()
  await expect(page.getByRole('button', { name: 'Cut out both ways' })).toBeEnabled()
  const clock = page.locator('.editor .timecode')
  const canvas = page.locator('.editor .picture canvas').first()
  const alpha = () =>
    canvas.evaluate(
      (el: HTMLCanvasElement) => el.getContext('2d')!.getImageData(50, 5, 1, 1).data[3],
    )
  expect(await alpha()).toBe(32)
  const gate = await page.evaluateHandle(async () => {
    const entry = '/test/browser/segmentationHarness.ts'
    return (await import(/* @vite-ignore */ entry)).delayScrubReads()
  })
  const rect = (await page.locator('.editor .strip').boundingBox())!
  const move = (frame: number) =>
    page.mouse.move(rect.x + (rect.width * (frame - 4 + 0.5)) / 26, rect.y + 6)
  await move(6)
  await page.mouse.down()
  await move(9)
  await move(14)
  await expect(clock).toHaveText('00:00+14')
  expect(await gate.evaluate((g) => g.reads)).toEqual([6])
  await gate.evaluate((g) => g.resume())
  await expect.poll(alpha).toBe(6 * 8)
  await expect.poll(() => gate.evaluate((g) => g.reads)).toEqual([6, 14])
  await move(25)
  await move(18)
  await page.mouse.up()
  await expect(clock).toHaveText('00:00+18')
  await expect.poll(alpha).toBe(18 * 8)
  await gate.evaluate((g) => g.resume())
  await expect.poll(() => gate.evaluate((g) => g.finished)).toBe(3)
  expect(await alpha()).toBe(18 * 8)
  expect(await gate.evaluate((g) => g.reads)).toEqual([6, 14, 18])
  await expect(page.locator('.editor [role=alert]')).toHaveCount(0)
  await gate.dispose()
})

test('failed GPU inference discards the partial draft and restarts on WASM', async ({ page }) => {
  test.skip(!process.env.MASK_GPU)
  await setupClip(page, 8)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Add mask').click()
  await page.getByRole('menuitem', { name: 'Portrait' }).click()
  const trace = await page.evaluateHandle(() => {
    const calls: string[] = []
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, self, args) {
        const job = args[0]
        if (job?.model === 'rvm-mobilenetv3' && job.image) {
          calls.push([job.backend, job.image.constructor.name, job.reset].join('/'))
          if (calls.length === 3 && job.backend === 'webgpu') throw Error('Simulated GPU failure')
        }
        return Reflect.apply(target, self, args)
      },
    })
    return calls
  })
  await button('Cut out forward').click()
  await expect(button('Save mask')).toBeEnabled({ timeout: 60000 })
  await expect(page.locator('.modal-overlay .details')).toContainText('WASM')
  expect(await trace.jsonValue()).toEqual([
    'webgpu/VideoFrame/true',
    'webgpu/VideoFrame/false',
    'webgpu/VideoFrame/false',
    'wasm/ImageData/true',
    'wasm/ImageData/false',
    'wasm/ImageData/false',
    'wasm/ImageData/false',
  ])
  await trace.dispose()
  await button('Save mask').click()
  await expect(page.locator('.masks .card')).toContainText('00:00+04 – 00:00+08')
})

test('backward portrait starts at the playhead and stops with the suffix available', async ({
  page,
}) => {
  await setupClip(page, 30)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Add mask').click()
  await page.getByRole('menuitem', { name: 'Portrait' }).click()
  await expect(button('Cut out forward')).toBeEnabled()
  await expect(button('Cut out backward')).toBeDisabled()
  await page.keyboard.press('End')
  await expect(page.locator('.editor .timecode')).toHaveText('00:00+29')
  await expect(button('Cut out forward')).toBeDisabled()
  await button('Cut out backward').click()
  await page.locator('.editor').getByRole('button', { name: 'Stop and keep' }).click()
  await button('Save mask').click()
  await expect(page.locator('.masks .card')).toContainText(/00:00\+([1-2]\d|0[5-9]) – 00:01\+00/)
  await page.locator('.masks .card').click()
  await expect(page.locator('.editor .timecode')).toHaveText('00:00+04')
  await expect(page.locator('.editor .frame-info')).toContainText('Uncovered')
  await page.keyboard.press('End')
  await expect(page.locator('.editor .frame-info')).toContainText('Complete')
})

async function stopAfterHalf(page: import('@playwright/test').Page) {
  await page.locator('progress').evaluate(async (bar: HTMLProgressElement) => {
    await new Promise<void>((resolve, reject) => {
      const check = () => {
        if (!bar.isConnected) return reject(Error('progress disappeared'))
        if (bar.value <= 0.5) return
        observer.disconnect()
        bar.parentElement!.querySelector('button')!.click()
        resolve()
      }
      const observer = new MutationObserver(check)
      observer.observe(bar, { attributes: true })
      check()
    })
  })
}

test('object mask stops between neighboring confirmations and can finish backward', async ({
  page,
}) => {
  await setupClip(page, 15)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Add mask').click()
  await page.getByRole('menuitem', { name: 'Select subject' }).click()
  const strip = page.locator('.editor .strip')
  const anchors = strip.locator('.anchor')
  const confirm = async (count: number) => {
    await expect(page.locator('.editor .viewport')).toHaveClass(/selecting/)
    await page.locator('.editor .picture').click()
    await button('Confirm frame').click({ timeout: 60000 })
    await expect(anchors).toHaveCount(count)
    await expect(strip).not.toHaveClass(/locked/)
  }
  await confirm(1)
  await expect(button('Track backward')).toBeDisabled()
  const box = (await strip.boundingBox())!
  await strip.click({ position: { x: box.width / 2, y: 5 } })
  await expect(page.locator('.editor .timecode')).toHaveText('00:00+09')
  await confirm(2)
  await page.keyboard.press('End')
  await confirm(3)
  await expect(button('Track forward')).toBeDisabled()
  await anchors.nth(1).click()
  await expect(button('Track both ways')).toContainText('00:00+05 – 00:00+13')
  await button('Track both ways').click()
  await stopAfterHalf(page)
  await expect(strip).not.toHaveClass(/locked/, { timeout: 60000 })
  await expect(strip.locator('i.confirmed')).toHaveCount(3)
  await expect(strip.locator('i.done')).toHaveCount(2)
  await expect(button('Save mask')).toBeDisabled()
  await anchors.nth(1).click()
  await button('Track backward').click()
  await expect(button('Save mask')).toBeEnabled({ timeout: 60000 })
  await expect(strip.locator('i.confirmed')).toHaveCount(3)
  await button('Save mask').click()
  await expect(page.locator('.masks .card')).toContainText('00:00+04 – 00:00+15')
  await page.locator('.masks .card').click()
  await expect(anchors).toHaveCount(3)
})

test('stopping on the second pass retains a contiguous result and one undo step', async ({
  page,
}) => {
  await setupClip(page, 30)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Add mask').click()
  await page.getByRole('menuitem', { name: 'Portrait' }).click()
  const strip = page.locator('.editor .strip')
  await expect(button('Cut out both ways')).toBeEnabled()
  const bounds = (await strip.boundingBox())!
  await strip.click({ position: { x: (bounds.width * 13.5) / 26, y: 5 } })
  await expect(page.locator('.editor .timecode')).toHaveText('00:00+17')
  await button('Cut out both ways').click()
  // 13 帧正向、13 帧反向，在倒序数据刚写入时停止，避免依赖机器推理速度。
  await stopAfterHalf(page)
  await expect(button('Save mask')).toBeEnabled()
  await expect(strip.locator('i.done')).toHaveCount(2)
  await page.locator('.modal-overlay').getByTitle('Undo', { exact: true }).click()
  await expect(strip.locator('i.done')).toHaveCount(0)
  await page.locator('.modal-overlay').getByTitle('Redo', { exact: true }).click()
  await expect(strip.locator('i.done')).toHaveCount(2)
  await button('Save mask').click()
  await expect(page.locator('.masks .card')).toContainText(/00:00\+(0[5-9]|1[0-6]) – 00:01\+00/)
})

test.describe('Chinese mask editor', () => {
  test.use({ locale: 'zh-CN' })
  test('corrects a propagated mask after reopening without losing the initial subject', async ({
    page,
  }, info) => {
    test.skip(!process.env.MASK_PORTRAIT_VIDEO)
    await page.route('**/test/browser/fixtures/portrait.mp4', (route) =>
      route.fulfill({ path: process.env.MASK_PORTRAIT_VIDEO!, contentType: 'video/mp4' }),
    )
    await setupClip(page, 16, '抠像', 'portrait.mp4')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const picture = page.locator('.editor .picture')
    const strip = page.locator('.editor .strip')
    const seek = async (frame: number) => {
      const bounds = (await strip.boundingBox())!
      await strip.click({ position: { x: (bounds.width * (frame - 4 + 0.5)) / 12, y: 5 } })
      await expect(page.locator('.editor .timecode')).toHaveText('00:00+' + frame)
      await expect(strip).not.toHaveClass(/locked/)
    }
    const point = async (x: number, y: number, exclude = false) => {
      const box = (await picture.boundingBox())!
      await picture.click({
        button: exclude ? 'right' : 'left',
        position: { x: box.width * x, y: box.height * y },
      })
    }
    const mask = async () => {
      await button('黑白蒙版').click()
      return picture
        .locator('canvas')
        .first()
        .evaluate((canvas: HTMLCanvasElement) => {
          const { width, height } = canvas
          const data = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
          const indices: number[] = []
          for (let i = 0; i < data.length; i += 4) if (data[i] === 255) indices.push(i / 4)
          return indices
        })
    }
    await button('新增蒙版').click()
    await page.getByRole('menuitem', { name: '自选主体' }).click()
    await expect(page.locator('.editor .viewport')).toHaveClass(/selecting/)
    await seek(10)
    await expect(page.locator('.editor .viewport')).toHaveClass(/selecting/)
    await point(0.667, 0.34)
    await button('确认当前帧').click({ timeout: 60000 })
    await button('向后抠图').click()
    await button('保存蒙版').click({ timeout: 60000 })
    await page.locator('.masks .card').click()
    await expect(strip.locator('.anchor')).toHaveCount(1)
    await seek(11)
    await expect(button('修正蒙版')).toBeEnabled()
    await page.screenshot({ path: info.outputPath('before.png') })
    const before = await mask()
    await button('修正蒙版').click()
    await expect(picture.locator('circle')).toHaveCount(0)
    await point(0.38, 0.43)
    await expect(button('确认当前帧')).toBeEnabled({ timeout: 60000 })
    await page.screenshot({ path: info.outputPath('added.png') })
    const after = new Set(await mask())
    const retained = before.filter((i) => after.has(i)).length
    await button('取消本次修改').click()
    await button('修正蒙版').click()
    await point(0.665, 0.33, true)
    await expect(picture.locator('circle.negative')).toHaveCount(1)
    await expect(page.locator('.mask-progress')).toHaveCount(0, { timeout: 60000 })
    await page.screenshot({ path: info.outputPath('excluded.png') })
    const canExclude = await button('确认当前帧').isVisible()
    console.log({ original: before.length, after: after.size, retained, canExclude })
    expect(before.length).toBeGreaterThan(100)
    expect(retained).toBe(before.length)
    expect(after.size).toBeGreaterThan(before.length + 100)
    expect(canExclude).toBe(true)
    const excluded = await mask()
    expect(excluded.length).toBeLessThan(before.length)
    await button('取消本次修改').click()
    await expect(button('修正蒙版')).toBeEnabled()
    expect(await mask()).toEqual(before)
    await button('修正蒙版').click()
    await point(0.38, 0.43)
    await button('确认当前帧').click()
    await button('保存蒙版').click()
    await page.locator('.masks .card').click()
    await expect(strip.locator('.anchor')).toHaveCount(2)
    await seek(11)
    await expect(button('修正蒙版')).toBeEnabled()
    expect(await mask()).toEqual([...after])
    await button('向后抠图').click()
    await expect(button('保存蒙版')).toBeEnabled({ timeout: 60000 })
    await seek(12)
    await expect(button('修正蒙版')).toBeEnabled()
    await button('绿色叠加').click()
    await page.screenshot({ path: info.outputPath('propagated.png') })
    const propagated = await mask()
    const left = propagated.filter((i) => i % 768 < 384).length
    console.log({
      excluded: excluded.length,
      propagated: propagated.length,
      left,
      right: propagated.length - left,
    })
    expect(left).toBeGreaterThan(100)
    expect(propagated.length - left).toBeGreaterThan(100)

    // 在没有原始标注的自动帧上只做排除，重开后以它为起点向两侧生成。
    await seek(13)
    await expect(button('修正蒙版')).toBeEnabled()
    const prior = await mask()
    await button('修正蒙版').click()
    await point(0.39, 0.43, true)
    await expect(button('确认当前帧')).toBeEnabled()
    const reduced = await mask()
    expect(reduced.length).toBeLessThan(prior.length - 100)
    expect(reduced.filter((i) => i % 768 >= 384)).toEqual(prior.filter((i) => i % 768 >= 384))
    await button('确认当前帧').click()
    await button('保存蒙版').click()
    await page.locator('.masks .card').click()
    await expect(strip.locator('.anchor')).toHaveCount(3)
    await seek(13)
    await expect(button('双向抠图')).toBeEnabled()
    expect(await mask()).toEqual(reduced)
    await button('双向抠图').click()
    await expect(button('保存蒙版')).toBeEnabled({ timeout: 60000 })
    for (const frame of [12, 14]) {
      await seek(frame)
      await expect(button('修正蒙版')).toBeEnabled()
      const current = await mask()
      const right = current.filter((i) => i % 768 >= 384).length
      console.log({ frame, right, left: current.length - right })
      expect(right).toBeGreaterThan(100)
      expect(current.length - right).toBeLessThan(left / 2)
    }
    await seek(11)
    await expect(button('修正蒙版')).toBeEnabled()
    expect(await mask()).toEqual([...after])
  })
  for (const model of ['edgetam', 'sam2.1-bplus'] as const) {
    test(
      'selected subject runs both ways from a confirmed frame and saves both sides in order · ' +
        model,
      async ({ page }, info) => {
        test.skip(
          !process.env.MASK_PORTRAIT_VIDEO ||
            (model === 'sam2.1-bplus' && !process.env.MASK_MODELS),
        )
        test.setTimeout(240000)
        await page.route('**/test/browser/fixtures/portrait.mp4', (route) =>
          route.fulfill({ path: process.env.MASK_PORTRAIT_VIDEO!, contentType: 'video/mp4' }),
        )
        await setupClip(page, 16, '抠像', 'portrait.mp4')
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        await button('新增蒙版').click()
        await page.getByRole('menuitem', { name: '自选主体' }).click()
        const strip = page.locator('.editor .strip')
        await expect(page.locator('.editor .viewport')).toHaveClass(/selecting/)
        await expect(button('双向抠图')).toHaveCount(0)
        if (model === 'sam2.1-bplus') {
          await page.locator('.editor .select-trigger').click()
          await page.getByRole('option', { name: 'SAM 2.1 Hiera Base Plus' }).click()
        }
        const bounds = (await strip.boundingBox())!
        await strip.click({ position: { x: (bounds.width * 6.5) / 12, y: 5 } })
        await expect(page.locator('.editor .timecode')).toHaveText('00:00+10')
        await expect(page.locator('.editor .viewport')).toHaveClass(/selecting/)
        const picture = page.locator('.editor .picture')
        const box = (await picture.boundingBox())!
        await picture.click({ position: { x: box.width * 0.667, y: box.height * 0.34 } })
        await button('确认当前帧').click({ timeout: 60000 })
        await expect(button('双向抠图')).toBeEnabled()
        await expect(button('向前抠图')).toContainText('00:00+04 – 00:00+10')
        await expect(button('向后抠图')).toContainText('00:00+10 – 00:00+15')
        await page.screenshot({
          animations: 'disabled',
          path: info.outputPath('object-directions-zh.png'),
        })
        await button('双向抠图').click()
        const progress = page.locator('.mask-progress')
        await expect(progress.locator('header')).toContainText('双向抠图')
        await expect(progress.locator('[data-step=verify], [data-step=check]')).toHaveCount(0)
        await expect(progress.locator('[data-step=pass-0].done')).toContainText('5 / 5', {
          timeout: 90000,
        })
        await expect(progress.locator('[data-step=pass-1]')).toContainText('向前抠图')
        await expect(progress.locator('.summary')).toContainText('/ 11 帧')
        await expect(progress.locator('[data-step=infer]')).toContainText('/ 6')
        await page.screenshot({
          animations: 'disabled',
          path: info.outputPath('object-processing-zh.png'),
        })
        await expect(button('保存蒙版')).toBeEnabled({ timeout: 90000 })
        const modal = page.locator('.modal-overlay')
        const backend = (await modal.locator('.details').innerText()).includes('WEBGPU')
          ? 'webgpu'
          : 'wasm'
        if (process.env.MASK_GPU) expect(backend).toBe('webgpu')
        await expect(strip.locator('i.confirmed')).toHaveCount(1)
        await expect(strip.locator('i.done')).toHaveCount(2)
        await expect(page.locator('.editor .timecode')).toHaveText('00:00+04')
        await modal.getByTitle('撤销', { exact: true }).click()
        await expect(strip.locator('i.done')).toHaveCount(0)
        await expect(strip.locator('i.confirmed')).toHaveCount(1)
        await modal.getByTitle('重做', { exact: true }).click()
        await expect(strip.locator('i.done')).toHaveCount(2)
        await button('保存蒙版').click()
        await expect(page.locator('.masks .card')).toContainText('00:00+04 – 00:00+16', {
          timeout: 60000,
        })
        await page.locator('.masks .card').click()
        await expect(strip.locator('.anchor')).toHaveCount(1)
        await expect(button('向前抠图')).toBeEnabled()
        await button('取消').click()
        const result = await page.evaluate(
          async ({ backend, model }) => {
            const entry = '/test/browser/segmentationHarness.ts'
            return (await import(/* @vite-ignore */ entry)).verifyMaskDirections(10, backend, model)
          },
          { backend, model },
        )
        console.log({ model, backend, ...result })
        expect(result.matched).toBe(12)
        expect(result.visible).toBeGreaterThan(0)
        expect(result.distinct).toBeGreaterThan(1)
      },
    )
  }

  test('real portrait video processes both directions, undoes together, and saves in source order', async ({
    page,
  }, info) => {
    test.skip(!process.env.MASK_PORTRAIT_VIDEO)
    test.setTimeout(240000)
    await page.route('**/test/browser/fixtures/portrait.mp4', (route) =>
      route.fulfill({ path: process.env.MASK_PORTRAIT_VIDEO!, contentType: 'video/mp4' }),
    )
    await setupClip(page, 68, '抠像', 'portrait.mp4')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    if (process.env.MASK_SCRUB) {
      await page.locator('.property-tabs').getByText('跟踪', { exact: true }).click()
      await button('新增轨迹').click()
      await page.locator('.modal-overlay .viewport.selecting').waitFor({ timeout: 15000 })
      await measureMaskScrub(page, 'tracking')
      await button('取消').click()
      await page.locator('.property-tabs').getByText('抠像', { exact: true }).click()
    }
    await button('新增蒙版').click()
    await page.getByRole('menuitem', { name: '人像抠图' }).click()
    await expect(button('双向抠图')).toBeEnabled()
    if (process.env.MASK_SCRUB) await measureMaskScrub(page, 'source')
    const strip = page.locator('.editor .strip')
    const bounds = (await strip.boundingBox())!
    await strip.click({ position: { x: (bounds.width * 32.5) / 64, y: 5 } })
    await expect(page.locator('.editor .timecode')).toHaveText('00:01+06')
    await expect(button('向前抠图')).toBeEnabled()
    await expect(button('向后抠图')).toBeEnabled()
    await expect(button('向前抠图')).toContainText('00:00+04 – 00:01+06')
    await expect(button('向后抠图')).toContainText('00:01+06 – 00:02+07')
    await page.screenshot({ animations: 'disabled', path: info.outputPath('directions-zh.png') })
    const start = Date.now()
    await button('双向抠图').click()
    const flow = page.locator('.mask-progress')
    await expect(flow.locator('[data-step=model]')).toHaveText('模型就绪', { timeout: 60000 })
    await expect(flow.locator('[data-step=verify], [data-step=check]')).toHaveCount(0)
    await expect(flow.locator('[data-step=pass-0]')).toContainText('向后抠图')
    await expect(flow.locator('[data-step=encode].active')).toContainText('VP9 编码')
    await expect(flow.locator('.summary')).toContainText(/已生成.*\d{2}:\d{2}\+\d{2}/)
    await expect(flow.locator('[data-step=pass-1].active')).toContainText('向前抠图', {
      timeout: 60000,
    })
    await expect(flow.locator('[data-step=pass-0].done')).toContainText('32 / 32')
    await expect(flow.locator('[data-step=pass-1]')).toContainText('00:01+06 → 00:00+04')
    await expect(flow.locator('[data-step=read]')).toContainText('读取画面')
    await expect(flow.locator('[data-step=infer]')).toContainText('模型推理')
    await page.screenshot({ animations: 'disabled', path: info.outputPath('processing-zh.png') })
    await expect(button('保存蒙版')).toBeEnabled({ timeout: 120000 })
    const elapsed = Date.now() - start
    await expect(page.locator('.editor .timecode')).toHaveText('00:00+04')
    await expect(strip.locator('.status i.done')).toHaveCount(2)
    const modal = page.locator('.modal-overlay')
    const backend = (await modal.locator('.details').innerText()).includes('WEBGPU')
      ? 'webgpu'
      : 'wasm'
    if (process.env.MASK_GPU) expect(backend).toBe('webgpu')
    await modal.getByTitle('撤销', { exact: true }).click()
    await expect(strip.locator('.status i.done')).toHaveCount(0)
    await modal.getByTitle('重做', { exact: true }).click()
    await expect(strip.locator('.status i.done')).toHaveCount(2)
    await expect(button('保存蒙版')).toBeEnabled()
    await page.screenshot({ animations: 'disabled', path: info.outputPath('bidirectional-zh.png') })
    if (process.env.MASK_SCRUB) await measureMaskScrub(page, 'draft')
    await button('保存蒙版').click()
    await expect(flow.locator('[data-step=encode]')).toContainText('合并并编码蒙版')
    await expect(flow.locator('[data-step=check]')).toContainText('检查蒙版尺寸和帧数')
    await expect(page.locator('.masks .card')).toContainText('00:00+04 – 00:02+08', {
      timeout: 60000,
    })
    await page.locator('.masks .card').click()
    await expect(page.locator('.editor .frame-info')).toContainText('已完成')
    if (process.env.MASK_SCRUB) await measureMaskScrub(page, 'reopened')
    await button('取消').click()
    const result = await page.evaluate(async (backend) => {
      const entry = '/test/browser/segmentationHarness.ts'
      return (await import(/* @vite-ignore */ entry)).verifyMaskDirections(36, backend)
    }, backend)
    console.log({ backend, elapsed, ...result })
    expect(result.matched).toBe(64)
    expect(result.distinct).toBeGreaterThan(2)
    expect(result.visible).toBeGreaterThan(0)
  })

  test('chooses the editor before opening a draft and dismisses the menu safely', async ({
    page,
  }, info) => {
    await setupClip(page, 8, '抠像')
    await expect(page.locator('.property-tabs .n-tabs-tab')).toHaveText(['基础', '抠像'])
    const add = page.getByRole('button', { name: '新增蒙版' })
    const menu = page.getByRole('menu', { name: '新增蒙版' })
    await add.click()
    await expect(menu.getByRole('menuitem')).toHaveText(['人像抠图', '自选主体'])
    await expect(page.locator('.editor')).toHaveCount(0)
    await expect(add).toHaveAttribute('aria-expanded', 'true')
    await menu.getByRole('menuitem', { name: '人像抠图' }).hover()
    await expect(menu).toHaveCSS('opacity', '1')
    await page
      .locator('.masks')
      .screenshot({ animations: 'disabled', path: info.outputPath('mask-menu-zh.png') })
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(add).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('.editor')).toHaveCount(0)
    await add.click()
    await menu.getByRole('menuitem', { name: '人像抠图' }).click()
    await expect(page.locator('.modal-header strong')).toHaveText('人像抠图')
    await expect(page.getByRole('button', { name: '双向抠图' })).toBeEnabled()
    await expect(page.getByRole('button', { name: '自选主体' })).toHaveCount(0)
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await expect(page.locator('.masks .card')).toHaveCount(0)
    await add.click()
    await menu.getByRole('menuitem', { name: '自选主体' }).click()
    await expect(page.locator('.modal-header strong')).toHaveText('自选主体')
    await expect(page.getByRole('button', { name: '框选' })).toBeEnabled()
    await expect(page.getByRole('button', { name: '双向抠图' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '人像抠图' })).toHaveCount(0)
  })
  async function openPhoto(page: import('@playwright/test').Page, sample: string) {
    test.skip(!process.env.MASK_SAMPLES)
    const jpeg = (await readFile(process.env.MASK_SAMPLES + '/' + sample)).toString('base64')
    await setupClip(page, 8, '抠像')
    await page.evaluate(async (jpeg) => {
      const entry = '/test/browser/segmentationHarness.ts'
      await (await import(/* @vite-ignore */ entry)).attachImage(jpeg)
    }, jpeg)
  }

  test('portrait image opens with a draggable comparison and no selection tools', async ({
    page,
  }, info) => {
    await openPhoto(page, '人像分割/public/portrait.jpg')
    await page.getByRole('button', { name: '新增蒙版' }).click()
    await page.getByRole('menuitem', { name: '人像抠图' }).click()
    await page.getByRole('button', { name: '预览当前帧' }).click()
    const divider = page.locator('.picture .divider')
    await expect(divider).toBeVisible({ timeout: 45000 })
    await expect(page.locator('.editor .tools, .editor .strip')).toHaveCount(0)
    await page.screenshot({ animations: 'disabled', path: info.outputPath('portrait-zh.png') })
    await page.getByLabel('对比原图').uncheck()
    await expect(divider).toBeHidden()
    await page.getByLabel('对比原图').check()
    await expect(divider).toBeVisible()
  })

  test('reviews a real object image and reopens the saved mask', async ({ page }, info) => {
    await openPhoto(page, '通用分割/public/dog.jpg')
    const click = (name: string) =>
      page.getByRole('button', { name, exact: true }).click({ timeout: 30000 })
    await click('新增蒙版')
    await page.getByRole('menuitem', { name: '自选主体' }).click()
    await page.getByLabel('蒙版名称').fill('小狗')
    await expect(page.locator('.viewport')).toHaveClass(/selecting/)
    await page.locator('.picture').click()
    await expect(page.getByRole('button', { name: '确认选区' })).toBeVisible({ timeout: 45000 })
    await page.screenshot({ path: info.outputPath('subject-zh.png') })
    await click('确认选区')
    await click('保存蒙版')
    await expect(page.locator('.masks .card')).toContainText('已完成')
    await page.locator('.masks .select-trigger').click()
    await page.locator('.masks [role=option]').nth(1).click()
    await page.getByLabel('启用抠像').check()
    const feather = page.getByRole('slider', { name: '边缘羽化' })
    await feather.press('ArrowRight')
    await expect(feather).toHaveValue('1')
    await page.locator('.masks').screenshot({ path: info.outputPath('mask-panel-zh.png') })
    await page.locator('.masks .card').click()
    await expect(page.locator('.modal-header strong')).toHaveText('自选主体')
    await click('透明背景')
    await expect(page.getByRole('button', { name: '修正蒙版' })).toBeEnabled()
    await expect(page.locator('.picture circle')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '透明背景' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await page.screenshot({ animations: 'disabled', path: info.outputPath('cutout-zh.png') })
    await click('黑白蒙版')
    const picture = page.locator('.editor .picture')
    const pixels = () =>
      picture
        .locator('canvas')
        .first()
        .evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
    const saved = await pixels()
    await click('修正蒙版')
    await expect(picture.locator('circle')).toHaveCount(1)
    await picture.click({ button: 'right' })
    await expect(page.getByRole('button', { name: '确认选区' })).toBeEnabled({ timeout: 45000 })
    await click('黑白蒙版')
    const excluded = await pixels()
    expect(excluded === saved).toBe(false)
    await click('绿色叠加')
    await click('删除排除点')
    await expect(picture.locator('circle.negative')).toHaveCount(0)
    await expect(picture.locator('circle')).toHaveCount(1)
    await click('黑白蒙版')
    expect((await pixels()) === saved).toBe(true)
    const modal = page.locator('.modal-overlay')
    await modal.getByTitle('撤销', { exact: true }).click()
    await expect(page.getByRole('button', { name: '确认选区' })).toBeEnabled()
    expect((await pixels()) === excluded).toBe(true)
    await modal.getByTitle('重做', { exact: true }).click()
    expect((await pixels()) === saved).toBe(true)
    await click('清空选择')
    await expect(picture.locator('circle')).toHaveCount(0)
    await click('取消本次修改')
    await expect(page.getByRole('button', { name: '修正蒙版' })).toBeEnabled()
    await click('黑白蒙版')
    expect((await pixels()) === saved).toBe(true)
  })
})

test('measures selection, same-frame refinement and propagation from a confirmed mask', async ({
  page,
}) => {
  test.skip(!process.env.MASK_MODELS || !process.env.MASK_SAMPLES)
  test.setTimeout(360000)
  const sample = (await readFile(process.env.MASK_SAMPLES + '/通用分割/public/dog.jpg')).toString(
    'base64',
  )
  await page.goto('/')
  const requests = new Set<string>()
  page.on('request', (r) => {
    const model = r.url().match(/\/models\/([^/]+)\//)?.[1]
    if (model) requests.add(model)
  })
  const results = await page.evaluate(async (sample) => {
    const entry = '/src/core/segmentation/inference.ts'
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
        false,
        ({ part, stage }: { part: string; stage: string }) => {
          if (!starts.has(part)) starts.set(part, performance.now())
          if (stage === 'ready') loadMs += performance.now() - starts.get(part)!
        },
      )
      engine.backend = 'wasm'
      const t = performance.now()
      let alpha: Uint8Array
      const points = [{ frame: 0, kind: 'keep', x: 0.5, y: 0.5 }]
      let firstMs, refineMs
      try {
        const first = await engine.select(ctx.getImageData(0, 0, w, h), 1, points, signal)
        firstMs = performance.now() - t
        if (!Number.isFinite(first.score) || !first.alpha.includes(255))
          throw Error('empty selection')
        points.push({ frame: 0, kind: 'exclude', x: 0.05, y: 0.05 })
        const t2 = performance.now()
        alpha = (await engine.select(ctx.getImageData(0, 0, w, h), 1, points, signal)).alpha
        refineMs = performance.now() - t2
        if (starts.size !== 2 || !alpha.includes(255)) throw Error('invalid refinement')
      } finally {
        engine.dispose()
      }
      const propagation = new MaskInference(video, true, () => {})
      propagation.backend = 'wasm'
      try {
        const init = performance.now()
        const anchor = await propagation.infer(canvas, [], true, signal, { kind: 'anchor', alpha })
        if (!anchor.every((v: number, i: number) => v === alpha[i])) throw Error('changed seed')
        const step = performance.now()
        ctx.drawImage(img, 5, 0, w, h)
        const next = await propagation.infer(canvas, [], false, signal)
        if (!next.includes(255) || next.some((x: number) => x !== 0 && x !== 255))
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
        propagation.dispose()
      }
    }
    return results
  }, sample)
  console.log(results, [...requests])
  expect([...requests].filter((id) => id.startsWith('mask-')).sort()).toEqual(
    ['edgetam', 'sam2.1-bplus'].flatMap((m) =>
      ['attention', 'decoder', 'encoder', 'memory'].map((g) => 'mask-' + m + '-1024-' + g),
    ),
  )
})
