import { test, expect, type Page } from '@playwright/test'

async function openWorkspace(page: Page) {
  await page.addInitScript(() => {
    // 任何意外的原生目录选择、权限申请都会使测试失败。
    window.showDirectoryPicker = async () => {
      throw new Error('Unexpected directory picker')
    }
    FileSystemHandle.prototype.requestPermission = async () => {
      throw new Error('Unexpected permission request')
    }
    navigator.storage.persist = async () => {
      throw new Error('Unexpected persistence request')
    }
  })
  await page.goto('/')
  await expect(page.locator('.workspace-name')).toHaveText('automation')
  await expect(page.getByTitle('Click to change workspace directory')).toHaveCount(0)
}

async function callHarness<T>(page: Page, method: string, args: unknown[] = []): Promise<T> {
  return page.evaluate(
    async ({ method, args }) => {
      const entry = '/test/browser/opfsHarness.ts'
      const harness = await import(/* @vite-ignore */ entry)
      return harness[method](...args)
    },
    { method, args },
  )
}

test('imports and decodes a real video, then restores the project and attachment after reload', async ({
  page,
}, testInfo) => {
  await openWorkspace(page)
  await page.screenshot({ path: testInfo.outputPath('opfs-workspace.png') })
  const projectId = await callHarness<string>(page, 'createProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const imported = await callHarness<{
    mediaId: string
    status: string
    width: number
    height: number
    duration: number
    digest: string
    originalDigest: string
    bytes: number
    pixel: number[]
  }>(page, 'importVideo')
  expect(imported.status).toBe('ready')
  expect([imported.width, imported.height]).toEqual([64, 48])
  expect(imported.duration).toBeCloseTo(1, 1)
  expect(imported.bytes).toBeGreaterThan(100)
  expect(imported.digest).toBe(imported.originalDigest)
  // 有损视频的 YUV/RGB 转换允许少量偏色，检查红色占优即可。
  expect(imported.pixel[0]).toBeGreaterThan(200)
  expect(imported.pixel[1]).toBeLessThan(60)
  expect(imported.pixel[2]).toBeLessThan(60)
  const checkpoint = await callHarness<{ attachmentPath: string; imageDigest: string }>(
    page,
    'writeCheckpoint',
  )
  await page.reload()
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  await expect(page.locator('.loading-overlay')).toBeHidden()
  expect(await callHarness(page, 'inspectMedia', [imported.mediaId])).toEqual({
    mediaId: imported.mediaId,
    status: imported.status,
    width: imported.width,
    height: imported.height,
    duration: imported.duration,
    digest: imported.digest,
    bytes: imported.bytes,
    pixel: imported.pixel,
  })
  expect(await callHarness(page, 'readCheckpoint', [projectId, checkpoint.attachmentPath])).toEqual(
    {
      imageDigest: checkpoint.imageDigest,
      projects: [projectId],
      marker: 'saved',
      localStorage: 'saved',
    },
  )
  await page.screenshot({ path: testInfo.outputPath('opfs-editor-restored.png') })
})

test('isolates OPFS, Agent IndexedDB and Local Storage between browser contexts', async ({
  page,
  browser,
}) => {
  await openWorkspace(page)
  const projectId = await callHarness<string>(page, 'createProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  await callHarness(page, 'writeCheckpoint')
  const other = await browser.newContext({ baseURL: 'http://127.0.0.1:5183', locale: 'en-US' })
  try {
    const otherPage = await other.newPage()
    await openWorkspace(otherPage)
    expect(await callHarness(otherPage, 'isolationState')).toEqual({
      projects: [],
      marker: null,
      localStorage: null,
    })
    expect(await callHarness(page, 'isolationState')).toEqual({
      projects: [projectId],
      marker: 'saved',
      localStorage: 'saved',
    })
  } finally {
    await other.close()
  }
})

test('offers retry after OPFS initialization fails, without asking for a computer directory', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const getDirectory = navigator.storage.getDirectory.bind(navigator.storage)
    let first = true
    navigator.storage.getDirectory = async () => {
      if (first) {
        first = false
        throw new DOMException('Storage temporarily unavailable', 'NotAllowedError')
      }
      return getDirectory()
    }
  })
  await page.goto('/')
  await expect(page.getByText('Browser storage is unavailable.', { exact: false })).toBeVisible()
  await expect(page.getByText('Click to Set Directory')).toHaveCount(0)
  await page.getByRole('button', { name: 'Retry access' }).click()
  await expect(page.locator('.workspace-name')).toHaveText('automation')
})

test('subject tracks reuse the decoder worker and crop upright pixels without a model download', async ({
  page,
}) => {
  const models: string[] = []
  page.on('request', (request) => {
    if (/models\/(tgtrack-|sam2\.)/.test(request.url())) models.push(request.url())
  })
  await openWorkspace(page)
  const results = await page.evaluate(async () => {
    const entry = '/test/browser/trackingHarness.ts'
    const harness = await import(/* @vite-ignore */ entry)
    return harness.checkTrackingWorker()
  })
  expect(results).toEqual({ frames: [4, 18], previewsClosed: true, crops: 12 })
  expect(models).toEqual([])
})

async function checkTrackingFiles(page: Page, count: number) {
  const { tracks, files } = await callHarness<{
    tracks: { mediaItemId: string; track: { dataHash: string; count: number } }[]
    files: Record<string, number>
  }>(page, 'trackingDiskState')
  expect(tracks).toHaveLength(count)
  for (const { mediaItemId, track } of tracks) {
    expect(track).not.toHaveProperty('frames')
    expect(track).not.toHaveProperty('source')
    expect(track.dataHash).toMatch(/^[a-f0-9]{64}$/)
    expect(files[`${mediaItemId}-${track.dataHash}.bin`]).toBe(24 + track.count * 21)
  }
  return files
}

test('edits static clip properties in the panel and keeps them after reload', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { mediaId } = await callHarness<{ mediaId: string }>(page, 'importVideo')
  await callHarness(page, 'selectTrackingClip', [mediaId, 14])
  const panel = page.locator('.unified-clip-properties')
  const x = panel.locator('.position-input-group input').first()
  const volume = panel.locator('.volume-controls input[type=number]')
  await expect(x).toHaveValue('0')
  await x.fill('42')
  await x.press('Enter')
  await expect(x).toHaveValue('42')
  const action = (value: number | 'undo' | 'redo') =>
    callHarness(page, 'motionAction', ['tracking', value])
  await action('undo')
  await expect(x).toHaveValue('0')
  await action('redo')
  await action(8)
  await expect(x).toHaveValue('42')
  await volume.fill('0.35')
  await volume.blur()
  await action(0)
  await expect(volume).toHaveValue('0.35')
  await callHarness(page, 'saveTrackingProject')
  await page.reload()
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const restored = await callHarness<{ baseRenderConfig: unknown }>(page, 'selectTrackingClip')
  expect(restored.baseRenderConfig).toMatchObject({
    visual: { x: 42, rotation: 30 },
    audio: { volume: 0.35 },
  })
})

test('editing trimmed subject tracks keeps hidden frames and updates the shared asset', async ({
  page,
}) => {
  await openWorkspace(page)
  await callHarness(page, 'createProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { mediaId } = await callHarness<{ mediaId: string }>(page, 'importVideo')
  await callHarness(page, 'selectTrackingClip', [mediaId, 10])
  const copyId = await callHarness<string>(page, 'copyAndTrimTrack')
  expect(copyId).toBe('original')
  await callHarness(page, 'saveTrackingProject')
  const shared = await checkTrackingFiles(page, 1)
  expect(Object.values(shared)).toEqual([150])
  await page.locator('.property-tabs').getByText('Tracking', { exact: true }).click()
  // The only low-confidence sample is hidden by the trim.
  await expect(page.locator('.properties-panel .entry')).toContainText('Complete')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await expect(button('Edit Subject')).toContainText('00:00+08 – 00:00+10')
  await button('Edit Subject').click()
  await expect(page.locator('.modal-overlay .ruler span').first()).toHaveText('00:00+08')
  await expect(page.getByText('Tracked 2 / 2 frames')).toBeVisible()
  await button('Correct subject').click()
  const box = page.locator('.candidate')
  await box.hover()
  await page.mouse.down()
  const picture = (await page.locator('.picture').boundingBox())!
  await page.mouse.move(picture.x + picture.width * 0.6, picture.y + picture.height * 0.6, {
    steps: 4,
  })
  await page.mouse.up()
  await button('Save track').click()
  await expect(button('Save track')).toBeHidden()
  await callHarness(page, 'saveTrackingProject')
  expect(Object.values(await checkTrackingFiles(page, 1))).toEqual([150, 150])
  const { tracks } = await callHarness<{
    tracks: { track: { id: string; dataHash: string; reviewCount: number } }[]
  }>(page, 'trackingDiskState')
  const { track } = tracks[0]
  expect(track.id).toBe(copyId)
  expect(`${mediaId}-${track.dataHash}.bin`).not.toBe(Object.keys(shared)[0])
  expect(track.reviewCount).toBe(1)
  await button('Edit Subject').click()
  await expect(page.locator('.strip .anchor')).toHaveCount(1)
  await expect(page.locator('.strip .anchor')).toHaveAttribute('title', /confirmed frame/)
  const aside = page.locator('.modal-overlay aside')
  const previousCheck = aside.getByRole('button', { name: 'Previous flagged range' })
  await expect(previousCheck).toBeDisabled()
  await aside.getByRole('button', { name: 'Include earlier' }).click()
  await expect(page.locator('.strip .anchor')).toHaveCount(1)
  await previousCheck.click()
  await expect(page.getByText('Frame 5', { exact: true })).toBeVisible()
  await page.locator('.strip .anchor').click()
  await aside.getByRole('button', { name: 'Next flagged range' }).click()
  await expect(page.getByText('Frame 5', { exact: true })).toBeVisible()
  await button('Cancel').click()
  await button('Delete').click()
  await expect(page.getByRole('status').filter({ hasText: 'affects 2' })).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await callHarness(page, 'trackingFragments')).toMatchObject([
    { start: 4, tracks: [{ frames: [4, 5, 6, 7, 8, 9] }] },
    { start: 8, tracks: [{ id: copyId, frames: [8, 9] }] },
  ])
})

test('subject tracks show only the trimmed range with absolute 30 fps timecodes', async ({
  page,
}) => {
  await openWorkspace(page)
  await callHarness(page, 'createProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { mediaId } = await callHarness<{ mediaId: string }>(page, 'importVideo', ['track-60.mp4'])
  // Use seconds 3–7 of a 10-second, 60 fps video at double speed.
  await callHarness(page, 'selectTrackingClip', [mediaId, 210, 60, 90])
  await page.locator('.property-tabs').getByText('Tracking', { exact: true }).click()
  await page.getByRole('button', { name: 'Add track' }).click()
  const strip = page.locator('.modal-overlay .strip')
  await expect(strip.locator('.ruler span')).toHaveText([
    '00:03+00',
    '00:03+15',
    '00:04+00',
    '00:04+15',
    '00:05+00',
    '00:05+15',
    '00:06+00',
    '00:06+15',
  ])
  const clock = page.locator('.modal-overlay .transport .timecode')
  const { width } = (await strip.boundingBox())!
  for (const [x, expected] of [
    [width - 1, '00:06+29'],
    [1, '00:03+00'],
  ] as const) {
    await strip.click({ position: { x, y: 6 } })
    await expect(clock).toHaveText(expected)
  }
})

test('scrubs and stops subject tracks on the source clock of a retimed clip', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { mediaId } = await callHarness<{ mediaId: string }>(page, 'importVideo')
  // Source frames [4, 24) occupy ten timeline frames at 2x speed.
  await callHarness(page, 'selectTrackingClip', [mediaId, 24, 10])
  await page.locator('.property-tabs').getByText('Tracking', { exact: true }).click()
  await page.getByRole('button', { name: 'Add track' }).click()
  await page.getByRole('button', { name: 'Box', exact: true }).click()
  const viewport = page.locator('.viewport.selecting')
  await expect(viewport).toBeVisible()
  const clock = page.locator('.modal-overlay .transport > span')
  // Show only [4, 24) on the original 30 fps clock, even at 2x speed.
  await expect(page.locator('.modal-overlay .ruler span')).toHaveText([
    '00:00+04',
    '00:00+07',
    '00:00+10',
    '00:00+13',
    '00:00+16',
    '00:00+19',
    '00:00+22',
  ])
  await expect(clock).toHaveText('00:00+04')
  const transport = page.locator('.modal-overlay .transport')
  await expect(transport.getByRole('button')).toHaveCount(3)
  const bar = (await transport.boundingBox())!
  const play = (await transport.getByTitle('Play', { exact: true }).boundingBox())!
  const readout = (await clock.boundingBox())!
  expect(Math.abs(play.x + play.width / 2 - (bar.x + bar.width / 2))).toBeLessThan(1)
  expect(Math.abs(readout.x - bar.x)).toBeLessThan(1)
  const canvas = page.locator('.picture canvas').first()
  // The fixture is solid red. Record the timestamp of the actual frame drawn.
  await canvas.evaluate((node) => {
    const ctx = (node as HTMLCanvasElement).getContext('2d')!
    const draw = ctx.drawImage.bind(ctx)
    ctx.drawImage = new Proxy(draw, {
      apply(target, thisArg, args) {
        if (args[0] instanceof VideoFrame) {
          node.dataset.sample = String(args[0].timestamp)
        }
        return Reflect.apply(target, thisArg, args)
      },
    })
  })
  const strip = (await page.locator('.modal-overlay .strip').boundingBox())!
  const move = (i: number) => page.mouse.move(strip.x + ((i + 0.5) * strip.width) / 20, strip.y + 6)
  await move(1)
  await page.mouse.down()
  for (const i of [4, 10, 18, 13, 6]) await move(i)
  await expect(canvas).toHaveAttribute('data-sample', '333000')
  await move(19)
  // At 23/30 s the WebM sample at 767 ms hasn't started. The sample at 733 ms is current.
  await expect(canvas).toHaveAttribute('data-sample', '733000')
  await expect(page.getByText('Frame 24', { exact: true })).toBeVisible()
  await move(2)
  await expect(canvas).toHaveAttribute('data-sample', '200000')
  await page.mouse.up()
  await expect(viewport).toBeVisible()
  await expect(page.getByText('Frame 7', { exact: true })).toBeVisible()
  // Release immediately on a new target without waiting for a preview paint.
  await page.mouse.down()
  await move(15)
  await page.mouse.up()
  await expect(viewport).toBeVisible()
  await expect(page.getByText('Frame 20', { exact: true })).toBeVisible()
  await expect(canvas).toHaveAttribute('data-sample', '633000')
  await expect(clock).toHaveText('00:00+19')
  const picture = (await canvas.boundingBox())!
  await page.mouse.move(picture.x + picture.width / 4, picture.y + picture.height / 4)
  await page.mouse.down()
  await page.mouse.move(picture.x + picture.width / 2, picture.y + picture.height / 2)
  await page.mouse.up()
  await expect(page.locator('.picture .handle')).toHaveCount(8)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Standard S224').click()
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText([
    'Standard S224',
    'High precision B384',
  ])
  await page.getByRole('option', { name: 'High precision B384' }).click()
  await expect(button('High precision B384')).toBeVisible()
  for (const [direction, range] of [
    ['Track backward', 'Frames 5–20'],
    ['Track forward', 'Frames 20–24'],
    ['Track both ways', 'Frames 5–24'],
  ]) {
    const action = button(direction)
    await expect(action).toBeEnabled()
    await expect(action).toContainText(range)
  }

  await page.evaluate(async () => {
    const entry = '/test/browser/trackingHarness.ts'
    const harness = await import(/* @vite-ignore */ entry)
    harness.simulateTrackingUntilStop()
  })
  await button('Track forward').click()
  await expect(button('Stop and keep')).toBeVisible({ timeout: 3000 })
  await button('Stop and keep').click()
  const anchors = page.locator('.strip .anchor')
  await expect(anchors).toHaveCount(1)
  const orange = 'rgb(255, 144, 31)'
  const green = 'rgb(76, 175, 80)'
  const anchor20 = button('Jump to confirmed frame 20')
  await expect(anchor20.locator('span')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(anchor20.locator('span')).toHaveCSS('border-top', '1px solid rgb(0, 0, 0)')
  await expect(page.locator('.strip i.confirmed')).toHaveCSS('background-color', orange)
  await expect(page.locator('.picture svg rect')).toHaveCSS('stroke', green)
  await expect(page.locator('.picture svg rect')).toHaveCSS('stroke-width', '2px')
  await expect(page.getByText('Frame 21', { exact: true })).toBeVisible()
  await expect(page.getByText('Tracked 3 / 20 frames')).toBeVisible()
  await anchor20.click()
  await expect(page.getByText('Frame 20', { exact: true })).toBeVisible()
  await expect(canvas).toHaveAttribute('data-sample', '633000')
  await expect(clock).toHaveText('00:00+19')
  await expect(page.locator('.picture svg rect')).toHaveCSS('stroke-width', '3px')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByText('Frame 21', { exact: true })).toBeVisible()
  await expect(button('Track backward')).toBeDisabled()
  await button('Correct subject').click()
  await expect(button('High precision B384')).toHaveCount(0)
  await expect(anchors).toHaveCount(1)
  // An automatic box becomes an anchor only after its handle is released.
  const handle = page.locator('.picture [data-handle="se"]')
  await handle.hover()
  await page.mouse.down()
  await page.mouse.move(picture.x + picture.width * 0.6, picture.y + picture.height * 0.6, {
    steps: 5,
  })
  await expect(anchors).toHaveCount(1)
  await page.mouse.up()
  await expect(anchors).toHaveCount(2)
  await expect(page.locator('aside .confirmed')).toHaveCSS('color', orange)
  await expect(page.locator('.picture .candidate')).toHaveCSS('stroke', orange)
  await expect(page.locator('.picture .candidate')).toHaveCSS('stroke-width', '3px')
  await expect(handle).toHaveCSS('fill', orange)
  await expect(page.locator('.viewport .caption')).toHaveCSS('color', 'rgb(204, 204, 204)')
  await expect(button('Save track')).toBeEnabled()
  await button('Cancel change').click()
  await expect(button('High precision B384')).toBeVisible()
  await expect(anchors).toHaveCount(1)
  await expect(page.locator('.picture svg rect')).toHaveCSS('stroke', green)

  await button('Correct subject').click()
  await button('Point').click()
  await page.mouse.click(picture.x + 20, picture.y + 20)
  await expect(anchors).toHaveCount(2)
  await button('Clear').click()
  await expect(anchors).toHaveCount(1)
  await button('Box').click()
  await page.mouse.move(picture.x + picture.width * 0.1, picture.y + picture.height * 0.1)
  await page.mouse.down()
  await page.mouse.move(picture.x + picture.width * 0.4, picture.y + picture.height * 0.4)
  await page.mouse.up()
  await expect(anchors).toHaveCount(2)
  await expect(page.locator('.modal-overlay aside .directions')).toHaveCount(0)
  await expect(button('High precision B384')).toHaveCount(0)
  await button('Done').click()
  await expect(button('High precision B384')).toBeVisible()
  await expect(button('Track forward')).toBeEnabled()
  await button('Track forward').click()
  await expect(button('Stop and keep')).toBeVisible({ timeout: 3000 })
  await expect(anchor20).toBeDisabled()
  await anchor20.click({ force: true })
  await expect(clock).toHaveText('00:00+21')
  await expect(page.locator('.modal-overlay aside .progress .done')).toHaveAttribute(
    'title',
    'Frame 22',
  )
  await button('Stop and keep').click()
  await expect(anchor20).toBeEnabled()
  await expect(page.getByText('Frame 22', { exact: true })).toBeVisible()
  await expect(page.getByText('Tracked 4 / 20 frames')).toBeVisible()
  await expect(anchors).toHaveCount(2)
  // Finishing the correction and tracking from it are separate draft edits.
  await page.locator('.modal-overlay').getByTitle('Undo', { exact: true }).click()
  await expect(anchors).toHaveCount(2)
  await expect(page.getByText('Tracked 3 / 20 frames')).toBeVisible()
  await page.locator('.modal-overlay').getByTitle('Undo', { exact: true }).click()
  await expect(anchors).toHaveCount(1)
  await page.locator('.modal-overlay').getByTitle('Redo', { exact: true }).click()
  await expect(anchors).toHaveCount(2)
  await page.locator('.modal-overlay').getByTitle('Redo', { exact: true }).click()
  await expect(anchors).toHaveCount(2)
  await expect(page.getByText('Tracked 4 / 20 frames')).toBeVisible()

  // A correction needs no further tracking to survive a seek or save.
  await button('Correct subject').click()
  await page.locator('.candidate').hover()
  await page.mouse.down()
  await page.mouse.move(picture.x + picture.width * 0.6, picture.y + picture.height * 0.6, {
    steps: 5,
  })
  await page.mouse.up()
  await expect(anchors).toHaveCount(3)
  await page.keyboard.press('ArrowRight')
  await expect(page.getByText('Frame 23', { exact: true })).toBeVisible()
  await expect(anchors).toHaveCount(3)
  await expect(button('Track backward')).toBeDisabled()
  await page.locator('.modal-overlay').getByTitle('Undo', { exact: true }).click()
  await expect(anchors).toHaveCount(2)
  await page.locator('.modal-overlay').getByTitle('Redo', { exact: true }).click()
  await expect(anchors).toHaveCount(3)
  await button('Correct subject').click()
  await button('Point').click()
  await page.mouse.click(picture.x + 20, picture.y + 20)
  await expect(anchors).toHaveCount(4)
  await button('Save track').click()
  await button('Edit Track 1').click()
  await expect(anchors).toHaveCount(4)
  await button('Cancel').click()

  // At 2x speed, timeline cuts 8 and 9 land on source frames 20 and 22.
  const original = await callHarness(page, 'trackingFragments')
  const beforeSplit = await checkTrackingFiles(page, 1)
  const split = await callHarness(page, 'trackingFragments', [[9, 8]])
  expect(split).toMatchObject([
    { start: 4, end: 20, tracks: [{ frames: [19] }] },
    { start: 20, end: 22, tracks: [{ frames: [20, 21] }] },
    { start: 22, end: 24, tracks: [{ frames: [22] }] },
  ])
  expect(await callHarness(page, 'trackingFragments', ['undo'])).toEqual(original)
  expect(await callHarness(page, 'trackingFragments', ['redo'])).toEqual(split)
  await callHarness(page, 'saveTrackingProject')
  // Splitting only changes clip ranges. Another open session blocks collection.
  const historyFiles = await checkTrackingFiles(page, 1)
  expect(historyFiles).toEqual(beforeSplit)
  const second = await page.context().newPage()
  await second.goto(page.url())
  await expect.poll(() => callHarness(second, 'projectReady')).toBe(true)
  expect(await checkTrackingFiles(second, 1)).toEqual(historyFiles)
  await second.close()
  await page.reload()
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  expect(Object.keys(await checkTrackingFiles(page, 1))).toHaveLength(1)
  expect(await callHarness(page, 'trackingFragments')).toEqual(split)
})

test('keeps subject tracks editable after OPFS reload without downloading models for a single box', async ({
  page,
}, testInfo) => {
  const models: string[] = []
  page.on('request', (request) => {
    if (/models\/(tgtrack-|sam2\.)/.test(request.url())) models.push(request.url())
  })
  await openWorkspace(page)
  await callHarness(page, 'createProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { mediaId } = await callHarness<{ mediaId: string }>(page, 'importVideo')
  await callHarness(page, 'selectTrackingClip', [mediaId])
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' })
  const tab = page.locator('.property-tabs').getByText('Tracking', { exact: true })
  await tab.click()
  const panel = page.locator('.properties-panel')
  const picture = page.locator('.picture')
  async function drawBox() {
    await button('Add track').click()
    await button('Box').click()
    await expect(picture).toBeVisible()
    await expect
      .poll(() =>
        picture
          .locator('canvas')
          .first()
          .evaluate(
            (node) =>
              (node as HTMLCanvasElement).getContext('2d')!.getImageData(4, 4, 1, 1).data[0],
          ),
      )
      .toBeGreaterThan(200)
    const bounds = (await picture.boundingBox())!
    await page.mouse.move(bounds.x + bounds.width * 0.25, bounds.y + bounds.height * 0.25)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width * 0.75, bounds.y + bounds.height * 0.75)
    await expect(page.locator('.strip .anchor')).toHaveCount(0)
    await page.mouse.up()
    await expect(picture.locator('.handle')).toHaveCount(8)
    await expect(page.locator('.strip .anchor')).toHaveCount(1)
    await expect(button('Confirm frame')).toHaveCount(0)
    await expect(button('Save track')).toBeEnabled()
    return bounds
  }
  const bounds = await drawBox()
  const x = bounds.x + bounds.width * 0.75
  const y = bounds.y + bounds.height * 0.75
  await page.mouse.move(x, y)
  await page.keyboard.down('Alt')
  await page.mouse.wheel(0, -277)
  await page.keyboard.up('Alt')
  await expect(page.locator('.viewport .caption')).toHaveText(/39[89]%|400%/)
  const zoomed = (await picture.boundingBox())!
  expect(Math.abs(zoomed.x + zoomed.width * 0.75 - x)).toBeLessThan(3)
  expect(Math.abs(zoomed.y + zoomed.height * 0.75 - y)).toBeLessThan(3)
  await page.getByTitle('Reset preview zoom').click()
  await expect(picture.locator('.handle')).toHaveCount(8)
  await page.locator('.modal-overlay').getByTitle('Undo', { exact: true }).click()
  await expect(page.locator('.strip .anchor')).toHaveCount(0)
  await expect(button('Save track')).toBeDisabled()
  await page.locator('.modal-overlay').getByTitle('Redo', { exact: true }).click()
  await expect(page.locator('.strip .anchor')).toHaveCount(1)
  await expect(button('Correct subject')).toBeVisible()
  await expect(picture.locator('svg rect')).toHaveCSS('stroke', 'rgb(255, 144, 31)')
  await expect(button('Previous flagged range')).toBeDisabled()
  await expect(button('Next flagged range')).toBeDisabled()
  const strip = page.locator('.modal-overlay .strip')
  await expect(strip.locator('canvas')).toHaveCount(0)
  await expect(page.locator('.modal-overlay .transport input[type="range"]')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('tracking-modal.png') })
  await expect(button('Mark lost range')).toHaveCount(0)
  await button('Correct subject').click()
  await expect(button('Confirm frame')).toBeEnabled()
  await expect(strip.locator('[data-edge]')).toHaveCount(0)
  await button('Cancel change').click()
  await callHarness(page, 'failNextTrackWrite')
  await button('Save track').click()
  await expect(page.getByText(/Could not write the track/)).toBeVisible()
  await expect(picture.locator('svg rect')).toBeVisible()
  await expect(panel.locator('.track-name')).toHaveCount(0)
  await button('Save track').click()
  await expect(panel.getByTitle('More')).toHaveCount(0)
  const name = page.getByLabel('Track name')
  const walker = panel.getByText('Walker', { exact: true })
  await panel.getByText('Track 1', { exact: true }).click()
  await expect(name).toHaveValue('Track 1')
  await expect(panel.getByLabel('Track name')).toHaveCount(0)
  await name.fill('   ')
  await expect(button('Save track')).toBeDisabled()
  await name.fill('  Walker  ')
  await callHarness(page, 'failNextTrackWrite', ['.meta'])
  await button('Save track').click()
  await expect(page.getByText(/Unable to save/)).toBeVisible()
  await expect(name).toHaveValue('  Walker  ')
  await expect(panel.getByText('Track 1', { exact: true })).toBeVisible()
  await button('Save track').click()
  await expect(walker).toBeVisible()
  await drawBox()
  await button('Save track').click()
  const card = button('Edit Walker')
  await expect(card).toContainText('00:00+04 – 00:00+05')
  await expect(panel.locator('.track-card')).toHaveCount(2)
  await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
  const remove = panel.getByRole('button', { name: 'Delete', exact: true })
  const cardBox = (await card.boundingBox())!
  const deleteBox = (await remove.first().boundingBox())!
  expect(cardBox.x + cardBox.width).toBeLessThan(deleteBox.x)
  expect(Math.min(cardBox.height, deleteBox.width, deleteBox.height)).toBeGreaterThanOrEqual(40)
  const surface = card.locator('.surface')
  await card.hover()
  await expect.poll(async () => (await surface.boundingBox())!.y).toBeLessThan(cardBox.y - 1)
  await expect(panel.getByRole('checkbox')).toHaveCount(0)
  await expect(page.locator('.preview-stage-content .guides')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('tracking-list.png') })
  await callHarness(page, 'saveTrackingProject')
  expect(Object.values(await checkTrackingFiles(page, 2))).toEqual([45])
  await page.reload()
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const restored = await callHarness<{
    tracks: {
      id: string
      name: string
      frames: Record<number, { confirmed: boolean; box: number[] }>
    }[]
    baseRenderConfig: { visual: { rotation: number } }
  }>(page, 'selectTrackingClip')
  expect(restored.baseRenderConfig.visual.rotation).toBe(30)
  expect(restored.tracks.map((track) => track.name)).toEqual(['Walker', 'Track 2'])
  expect(restored.tracks[0].id).not.toBe(restored.tracks[1].id)
  for (const track of restored.tracks) {
    expect(track.frames[4].confirmed).toBe(true)
    expect(track.frames[4].box[2]).toBeCloseTo(32, 0)
  }
  await tab.click()
  await callHarness(page, 'damageTrack')
  await card.press('Enter')
  await expect(panel.getByText('Track file missing or damaged.').first()).toBeVisible()
  await expect(button('Track again Walker')).toBeVisible()
  await expect(walker).toBeVisible()
  await callHarness(page, 'damageTrack', [true])
  await button('Retry').first().click()
  await button('Correct subject').click()
  await expect(button('Confirm frame')).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('tracking-correct.png') })
  await button('Cancel change').click()
  await page.getByLabel('Track name').fill('Renamed')
  await button('Cancel').click()
  const discardHint = page.getByText('Unsaved changes to this track will be lost.')
  await expect(discardHint).toHaveCSS('color', 'rgb(204, 204, 204)')
  await button('Discard').click()
  await expect(walker).toBeVisible()
  const confirm = panel.getByRole('button', { name: 'Confirm delete', exact: true })
  await expect(remove).toHaveCount(2)
  const history = await callHarness(page, 'trackingHistory')
  await remove.first().click()
  await expect(page.locator('.modal-overlay')).toHaveCount(0)
  await expect(confirm).toHaveCount(1)
  await panel.screenshot({ path: testInfo.outputPath('tracking-delete.png') })
  await panel.locator('h4').first().click()
  await expect(confirm).toHaveCount(0)
  await card.locator('.surface > .secondary').click()
  await expect(name).toHaveValue('Walker')
  await button('Cancel').click()
  await remove.first().click()
  await remove.last().click()
  await expect(panel.locator('.entry').last()).toContainText('Confirm delete')
  await page.keyboard.press('Escape')
  await expect(remove).toHaveCount(2)
  await remove.first().click()
  await confirm.click()
  await expect(remove).toHaveCount(1)
  await expect(walker).toHaveCount(0)
  await expect(panel.getByText('Track 2', { exact: true })).toBeVisible()
  expect(await callHarness(page, 'trackingHistory')).toEqual(history)
  expect(models).toEqual([])
  await callHarness(page, 'removeTrackingClip')
  await page.reload()
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  expect(Object.values(await checkTrackingFiles(page, 1))).toEqual([45])
  const reused = await callHarness<{ tracks: { name: string }[] }>(page, 'selectTrackingClip', [
    mediaId,
  ])
  expect(reused.tracks.map((t) => t.name)).toEqual(['Track 2'])
})

test('subject tracks expand to both sides without adding confirmations or clearing redo', async ({
  page,
}, testInfo) => {
  await openWorkspace(page)
  await callHarness(page, 'createProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { mediaId } = await callHarness<{ mediaId: string }>(page, 'importVideo')
  await callHarness(page, 'selectTrackingClip', [mediaId, 14])
  const history = await callHarness<{ canRedo: boolean }>(page, 'middleTrack')
  expect(history.canRedo).toBe(true)
  await page.locator('.property-tabs').getByText('Tracking', { exact: true }).click()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await expect(page.locator('.entry .track-name')).toHaveText(['Middle'])
  await button('Add track').click()
  await expect(page.getByLabel('Track name')).toHaveValue('Track 4')
  const sidebar = page.locator('.modal-overlay aside')
  const checkEditingOrder = async (correcting: boolean) => {
    await expect(sidebar.getByRole('heading')).toHaveText(
      correcting ? ['Correct subject'] : ['Model', 'Select subject'],
    )
    if (correcting) {
      await expect(button('Standard S224')).toHaveCount(0)
      await expect(sidebar.locator('.directions')).toHaveCount(0)
      await expect(button('Confirm frame')).toHaveCount(0)
    }
    const controls = [
      button('Point'),
      ...(correcting
        ? [button('Cancel change')]
        : [button('Standard S224'), button('Track forward'), button('Track both ways')]),
      sidebar.getByText('Frame 5', { exact: true }),
      button('Previous flagged range'),
      ...(correcting ? [button('Include earlier'), button('Include later')] : []),
    ]
    let bottom = -Infinity
    for (const control of controls) {
      const box = (await control.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(bottom)
      bottom = box.y + box.height
    }
  }
  await checkEditingOrder(false)
  await sidebar.screenshot({ path: testInfo.outputPath('tracking-add.png') })
  await button('Cancel').click()
  await button('Edit Middle').click({ position: { x: 4, y: 6 } })
  await expect(sidebar.locator('h4')).toHaveText(['Model', 'Inspect tracking'])
  const picker = (await button('Standard S224').boundingBox())!
  const inspect = (await sidebar.getByRole('heading', { name: 'Inspect tracking' }).boundingBox())!
  for (const name of ['Track backward', 'Track forward', 'Track both ways']) {
    const action = (await button(name).boundingBox())!
    expect(action.y).toBeGreaterThanOrEqual(picker.y + picker.height)
    expect(action.y + action.height).toBeLessThanOrEqual(inspect.y)
  }
  const correct = (await button('Correct subject').boundingBox())!
  expect(correct.y).toBeGreaterThanOrEqual(inspect.y + inspect.height)
  for (const name of ['Prev. anchor', 'Next anchor']) {
    const anchor = (await button(name).boundingBox())!
    expect(correct.y + correct.height).toBeLessThanOrEqual(anchor.y)
  }
  await button('Correct subject').click()
  await checkEditingOrder(true)
  await sidebar.screenshot({ path: testInfo.outputPath('tracking-correct-sidebar.png') })
  await button('Cancel change').click()
  const anchors = page.locator('.strip .anchor')
  await expect(anchors).toHaveCount(2)
  await expect(anchors.first()).toHaveAttribute('title', /temporarily protected/)
  await expect(page.locator('.picture svg rect')).toHaveCSS('stroke-width', '3px')
  const clock = page.locator('.modal-overlay .transport > span')
  const firstTick = page.locator('.modal-overlay .ruler span').first()
  await expect(firstTick).toHaveText('00:00+04')
  await expect(clock).toHaveText('00:00+04')
  await expect(page.getByText('Frame 5', { exact: true })).toBeVisible()
  await button('Include earlier').click()
  await expect(firstTick).toHaveText('00:00+00')
  await expect(clock).toHaveText('00:00+04')
  await expect(anchors).toHaveCount(1)
  await expect(page.getByText('Frame 5', { exact: true })).toBeVisible()
  await expect(page.locator('.clip-range')).toBeVisible()
  await button('Include later').click()
  await expect(anchors).toHaveCount(0)
  await expect(page.getByText('Tracked 20 / 20 frames')).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByText('Frame 4', { exact: true })).toBeVisible()
  await expect(button('Correct subject')).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('tracking-expanded.png') })
  await button('Exclude earlier').click()
  await expect(anchors).toHaveCount(1)
  await expect(page.getByText('Frame 5', { exact: true })).toBeVisible()
  await button('Exclude later').click()
  await expect(anchors).toHaveCount(2)
  await page.getByLabel('Track name').fill('New name')
  await button('Save track').click()
  await expect(page.locator('.entry .track-name')).toHaveText(['New name'])
  expect(await callHarness(page, 'trackingHistory')).toEqual(history)
  const result = await callHarness<{
    tracks: { frames: Record<number, { confirmed: boolean }> }[]
  }>(page, 'selectTrackingClip')
  expect(Object.values(result.tracks[0].frames).some((f) => f.confirmed)).toBe(false)
  await button('Edit New name').click()
  await button('Include earlier').click()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByText('Frame 4', { exact: true })).toBeVisible()
  await page.evaluate(async () => {
    const entry = '/test/browser/trackingHarness.ts'
    const harness = await import(/* @vite-ignore */ entry)
    harness.simulateTrackingUntilStop()
  })
  await button('Track forward').click()
  await expect(sidebar.getByRole('button')).toHaveText(['Stop and keep'])
  await expect(sidebar.getByRole('heading')).toHaveCount(0)
  await expect(sidebar.locator('.progress')).toContainText('Processed 2 /')
  await expect(sidebar.locator('.progress .done')).toHaveText('Complete')
  await sidebar.screenshot({ path: testInfo.outputPath('tracking-running.png') })
  await button('Stop and keep').click()
  await expect(button('Include later')).toBeEnabled()
  await expect(button('Exclude earlier')).toBeEnabled()
  await button('Cancel').click()
  await button('Discard').click()
  await button('Delete').click()
  await callHarness(page, 'failNextTrackWrite', ['.meta'])
  await button('Confirm delete').click()
  await expect(page.getByText(/Unable to save/)).toBeVisible()
  await expect(page.locator('.entry .track-name')).toHaveText(['New name'])
  await button('Delete').click()
  await button('Confirm delete').click()
  await expect(page.locator('.entry .track-name')).toHaveCount(0)
  expect(await callHarness(page, 'trackingHistory')).toEqual(history)
  expect(await callHarness(page, 'trackingFragments', ['redo'])).toMatchObject([
    { tracks: [] },
    { tracks: [] },
  ])
})

test('first point selection confirms a frame before running subject tracks', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { mediaId } = await callHarness<{ mediaId: string }>(page, 'importVideo')
  await callHarness(page, 'selectTrackingClip', [mediaId, 14])
  await page.evaluate(async () => {
    const entry = '/test/browser/trackingHarness.ts'
    const harness = await import(/* @vite-ignore */ entry)
    harness.simulateTrackingUntilStop()
  })
  await page.locator('.property-tabs').getByText('Tracking', { exact: true }).click()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Add track').click()
  const picture = page.locator('.viewport.selecting .picture')
  const anchors = page.locator('.strip .anchor')
  await picture.click({ modifiers: ['Shift'] })
  await expect(anchors).toHaveCount(0)
  await picture.click()
  await expect(anchors).toHaveCount(1)
  await expect(picture.locator('.candidate')).toHaveCSS('stroke', 'rgb(255, 144, 31)')
  await expect(button('Save track')).toBeEnabled()
  await picture.click()
  await expect(anchors).toHaveCount(1)
  await button('Clear').click()
  await expect(anchors).toHaveCount(0)
  await picture.click()
  await expect(anchors).toHaveCount(1)
  await page.keyboard.press('ArrowRight')
  await expect(page.getByText('Frame 6', { exact: true })).toBeVisible()
  await anchors.click()
  await expect(page.getByText('Frame 5', { exact: true })).toBeVisible()
  await button('Save track').click()
  await button('Edit Track 1').click()
  await expect(anchors).toHaveCount(1)
  await expect(page.getByText('Tracked 1 / 10 frames')).toBeVisible()
})

// 与 MP4 输出使用相同的像素坐标，减轻软件 WebGL 预览的负担。
const motionResolution = { name: 'Motion', width: 720, height: 360, aspectRatio: '2:1' }

test('subject tracks drive a second clip through drag, gaps, capture and history', async ({
  page,
}, testInfo) => {
  await openWorkspace(page)
  await callHarness(page, 'createProject', [motionResolution])
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { mediaId } = await callHarness<{ mediaId: string }>(page, 'importVideo')
  const id = await callHarness<string>(page, 'createMotionClips', [mediaId])
  const action = (op?: string | number) => callHarness(page, 'motionAction', [id, op])
  const panel = page.locator('.motion-follow')
  const toggle = panel.locator('.toggle input')
  await toggle.check()
  const drop = panel.locator('.dropzone')
  await drop.scrollIntoViewIfNeeded()
  await expect(drop).toHaveCSS('opacity', '1')
  await panel.screenshot({ path: testInfo.outputPath('motion-empty.png') })
  await page.locator('[data-timeline-item-id="tracking"]').dragTo(drop)
  await expect(drop).toContainText('red.webm')
  expect(await action()).toHaveProperty('binding.source', { clipId: 'tracking' })
  await panel.locator('.n-select').click()
  await page.getByText('Runner', { exact: true }).click()
  await expect.poll(() => action()).toMatchObject({ selected: id, x: 240 })
  const position = panel.getByRole('slider', { name: 'Position smoothing' })
  const size = panel.getByRole('slider', { name: 'Size smoothing' })
  await expect(position).toHaveValue('60')
  await expect(size).toHaveValue('70')
  await expect(size).toBeDisabled()
  const followSize = panel.getByRole('checkbox', { name: 'Follow size' })
  await followSize.check()
  await expect(size).toBeEnabled()
  await size.press('Home')
  await expect
    .poll(() => action())
    .toMatchObject({ binding: { followSize: true, sizeReferenceFrame: 4, sizeSmoothing: 0 } })
  await action('undo')
  await expect(size).toHaveValue('70')
  await action('redo')
  await expect(size).toHaveValue('0')
  await action(2)
  await expect.poll(() => action()).toMatchObject({ x: -240, scale: 1.5 })
  const enlarged = { x: -220, width: 180, height: 135 }
  expect(await callHarness(page, 'motionPreviewGeometry')).toEqual(enlarged)
  await followSize.uncheck()
  await expect.poll(() => action()).toMatchObject({ x: -240, scale: 1 })
  expect(await callHarness(page, 'motionPreviewGeometry')).toEqual({
    x: -220,
    width: 120,
    height: 90,
  })
  await action(0)
  await expect(size).toBeDisabled()
  await expect(size).toHaveValue('0')
  await followSize.check()
  await expect.poll(() => action()).toMatchObject({ binding: { sizeReferenceFrame: 4 } })
  await page.screenshot({ path: testInfo.outputPath('motion-follow.png') })
  await action(1)
  await expect.poll(() => action()).toMatchObject({ x: 0, status: 'gap' })
  await action(2)
  await expect.poll(() => action()).toMatchObject({ x: -240 })
  const expectedPixels = [
    { x: 260, width: 120, height: 90 },
    { x: 20, width: 120, height: 90 },
    enlarged,
  ]
  // Temporary source movement and follower opacity must affect only the live preview.
  await action('preview')
  await expect.poll(() => action()).toMatchObject({ x: -140, previewBlend: 0 })
  // Keep preview outside the tracked interval so it cannot warm the cache for exact output.
  await action(12)
  await expect.poll(() => action()).toMatchObject({ x: 0, status: 'gap' })
  for (const exportMp4 of [false, true]) {
    await expect(callHarness(page, 'motionPixels', [exportMp4, true])).rejects.toThrow(
      '无法读取跟踪轨迹',
    )
    expect(await callHarness(page, 'motionPixels', [exportMp4]), exportMp4 ? 'MP4' : 'PNG').toEqual(
      expectedPixels,
    )
  }
  await action(2)
  await expect.poll(() => action()).toMatchObject({ x: -140, previewBlend: 0 })
  await action('endPreview')
  await expect.poll(() => action()).toMatchObject({ x: -240 })
  const original = { binding: { source: { clipId: 'tracking', subjectTrackId: 'runner' } } }
  for (const op of ['split', 'redo']) {
    await action(op)
    await expect.poll(() => action()).toMatchObject({ ...original, x: 0, status: 'missingSource' })
    await expect(panel).toContainText('Source clip missing')
    await expect(panel.locator('.n-select')).toHaveCount(0)
    await action('undo')
    await expect.poll(() => action()).toMatchObject({ ...original, x: -240 })
    await expect(panel).toContainText('Runner')
  }
  await callHarness(page, 'saveTrackingProject')
  await page.evaluate(() => localStorage.setItem('preferred-language', 'zh-CN'))
  await page.reload()
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  await action('select')
  await expect.poll(() => action()).toMatchObject({ x: 240 })
  expect(await action()).toHaveProperty('binding.source', original.binding.source)
  await panel.scrollIntoViewIfNeeded()
  await expect(panel).toContainText('跟踪中')
  await panel.screenshot({ path: testInfo.outputPath('motion-follow-zh.png') })
  await toggle.uncheck()
  await action('delete')
  await action('undo')
  await expect(toggle).toBeChecked()
  await expect(panel).toContainText('找不到原跟踪轨迹')
  await panel.screenshot({ path: testInfo.outputPath('motion-missing-zh.png') })
  await action('redo')
  await expect(toggle).not.toBeChecked()
})

test('subject tracks chain through a duplicate, reject loops and render hidden ancestors', async ({
  page,
}) => {
  await openWorkspace(page)
  await callHarness(page, 'createProject', [motionResolution])
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { mediaId } = await callHarness<{ mediaId: string }>(page, 'importVideo')
  const id = await callHarness<string>(page, 'createMotionClips', [mediaId])
  const action = (clipId: string, op?: string) => callHarness(page, 'motionAction', [clipId, op])
  const panel = page.locator('.motion-follow')
  const drop = panel.locator('.dropzone')
  const drag = async (clipId: string) => {
    await drop.scrollIntoViewIfNeeded()
    await page.locator(`[data-timeline-item-id="${clipId}"]`).dragTo(drop)
  }
  const bind = async (source: string) => {
    await drag(source)
    await expect.poll(() => action(id)).toHaveProperty('binding.source', { clipId: source })
    await panel.locator('.n-select').click()
    await page.getByText('Runner', { exact: true }).click()
  }
  await panel.locator('.toggle input').check()
  await bind('tracking')
  await expect.poll(() => action(id)).toMatchObject({ x: 240 })
  const copy = await callHarness<string>(page, 'duplicateMotionFollower', [id])
  await expect.poll(() => action(copy)).toMatchObject({ x: 120 })
  await bind(copy)
  await expect.poll(() => action(id)).toMatchObject({ x: 240 })
  await action(id, 'undo')
  await action(id, 'undo')
  await expect.poll(() => action(id)).toMatchObject({ x: 120 })
  await action(id, 'redo')
  await action(id, 'redo')
  await expect.poll(() => action(id)).toMatchObject({ x: 240 })

  await action('tracking', 'select')
  await panel.locator('.toggle input').check()
  await drag(id)
  expect(await action('tracking')).toHaveProperty('binding', {
    positionSmoothing: 60,
    sizeSmoothing: 70,
    followSize: false,
    enabled: true,
  })
  await action(copy, 'hide')
  await callHarness(page, 'saveTrackingProject')
  await page.reload()
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  await action(id, 'select')
  await expect.poll(() => action(id)).toMatchObject({ x: 240 })
  for (const exportMp4 of [false, true]) {
    expect(await callHarness(page, 'motionPixels', [exportMp4]), exportMp4 ? 'MP4' : 'PNG').toEqual(
      [
        { x: 260, width: 120, height: 90 },
        { x: 20, width: 120, height: 90 },
        { x: -220, width: 120, height: 90 },
      ],
    )
  }
})

test('subject tracks sample at 30 fps in both directions regardless of video frame rate', async ({
  page,
}) => {
  await openWorkspace(page)
  const check = (name: string, start = 0): Promise<number[]> =>
    page.evaluate(
      async ({ name, start }) => {
        const entry = '/test/browser/trackingHarness.ts'
        return (await import(/* @vite-ignore */ entry)).checkTrackingClock(name, start)
      },
      { name, start },
    )
  for (const fps of [24, 30, 60]) {
    const samples = await check(String(fps))
    expect(samples).toHaveLength(300)
    expect(samples[30]).toBe(1000000)
    // At 1/30 s a 24 fps clip still shows its first image, a 60 fps clip its third.
    expect(samples[1]).toBe(fps === 24 ? 0 : 33333)
  }
  expect(await check('vfr')).toEqual([0, 0, 40000, 100000])
  // First displayed frame starts at 250 ms. Frame 8 is the first 30 fps sample inside it.
  expect(await check('offset', 8)).toEqual([250000, 290000, 290000, 350000])
})
