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

test('subject tracks decode source frames and crop upright pixels without a model download', async ({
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
  expect(results).toEqual({ frames: [4, 18], crops: 12 })
  expect(models).toEqual([])
})

test('edits static clip properties in the panel and keeps them after reload', async ({
  page,
}, info) => {
  await openWorkspace(page)
  await callHarness(page, 'createProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { mediaId } = await callHarness<{ mediaId: string }>(page, 'importVideo')
  await callHarness(page, 'selectTrackingClip', [mediaId, 14])
  const panel = page.locator('.unified-clip-properties')
  const x = panel.locator('.position-input-group input').first()
  const volume = panel.locator('.volume-controls input[type=number]')
  await expect(x).toHaveValue('0')
  await expect(page.locator('.properties-panel [role=tab]')).toHaveCount(0)
  await expect(page.locator('.video-editor-view > .loading-overlay')).toBeHidden()
  await page.locator('.properties-panel').screenshot({
    path: info.outputPath('clip-properties.png'),
    animations: 'disabled',
  })
  await x.fill('42')
  await x.press('Enter')
  await expect(x).toHaveValue('42')
  const action = (value: number | 'undo' | 'redo') => callHarness(page, 'clipAction', [value])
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

test('batch scene decoding and bidirectional tracking match individual samples across frame rates', async ({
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

for (const platform of ['Win32', 'MacIntel']) {
  test(`editor shortcuts respect focus, modal state and history on ${platform}`, async ({
    page,
  }) => {
    await page.addInitScript((value) => {
      Object.defineProperty(navigator, 'platform', { value })
    }, platform)
    const mac = platform === 'MacIntel'
    const primary = mac ? 'Meta' : 'Control'
    const label = mac ? '⌘' : 'Ctrl'
    await openWorkspace(page)
    await callHarness(page, 'createProject')
    await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
    const { mediaId } = await callHarness<{ mediaId: string }>(page, 'importVideo')
    await callHarness(page, 'selectTrackingClip', [mediaId, 14])
    const clip = page.locator('[data-timeline-item-id="tracking"]')
    await expect(clip).toBeVisible()
    await expect(page.locator(`button[title$="(${label}+Shift+Z)"]`)).toBeVisible()
    await expect(page.locator(`button[title$="(${label}+S)"]`)).toBeEnabled()
    await expect(page.locator('[data-block-editor-shortcuts]')).toHaveCount(0)

    const save = page.waitForEvent('console', (msg) => msg.text().includes('项目已手动保存'))
    await page.keyboard.press(`${primary}+s`)
    await save
    await page.keyboard.press(`${primary}+e`)
    await expect(page.locator('#export-title')).toBeVisible()
    await page.locator('#export-title').blur()
    await page.keyboard.press('Delete')
    await expect(clip).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-block-editor-shortcuts]')).toHaveCount(0)

    // 在弹窗之外验证输入保护，浏览器应继续处理文本删除和空格。
    await page.evaluate(() => {
      const input = document.body.appendChild(document.createElement('textarea'))
      input.id = 'shortcut-input'
      input.value = 'abc'
      input.focus()
      input.setSelectionRange(1, 1)
    })
    await page.keyboard.press('Delete')
    await page.keyboard.press('Space')
    await expect(page.locator('#shortcut-input')).toHaveValue('a c')
    await expect(clip).toBeVisible()
    await page.locator('#shortcut-input').evaluate((el) => el.remove())

    const ignored = await page.evaluate((mac) => {
      const mod = mac ? { metaKey: true } : { ctrlKey: true }
      return [
        { key: 'b', ...mod },
        { key: 'y', ...mod },
        { key: ' ' },
        { key: 'Delete', shiftKey: true },
        { key: 'Delete', isComposing: true },
        { key: 'e', ...mod, altKey: true },
        { key: 's', ctrlKey: mac, metaKey: !mac },
      ].map((init) =>
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            ...init,
            bubbles: true,
            cancelable: true,
          }),
        ),
      )
    }, mac)
    expect(ignored.every(Boolean)).toBe(true)
    await expect(clip).toBeVisible()

    // 删除时选区会随之变化，确保不会漏掉第二个片段。
    await page.evaluate(async () => {
      const path = '/src/core/unifiedStore.ts'
      const { useUnifiedStore } = await import(/* @vite-ignore */ path)
      const store = useUnifiedStore()
      await store.duplicateTimelineItemWithHistory('tracking')
      store.selectTimelineSelections(
        store.timelineItems.map(({ id }: { id: string }) => `clip:${id}`),
      )
    })
    const clips = page.locator('.unified-timeline-clip[data-timeline-item-id]')
    await expect(clips).toHaveCount(2)
    await page.keyboard.press('Delete')
    await expect(clips).toHaveCount(0)
    await page.keyboard.press(`${primary}+z`)
    await expect(clips).toHaveCount(1)
    await page.keyboard.press(`${primary}+Shift+z`)
    await expect(clips).toHaveCount(0)
  })
}
