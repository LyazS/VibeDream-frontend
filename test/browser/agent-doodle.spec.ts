import { expect, test, type Page } from '@playwright/test'

async function openEditor(page: Page) {
  page.on('pageerror', (err) => console.error(err))
  await page.route('**/api/**', (route) => {
    if (route.request().url().endsWith('/api/users/me')) {
      return route.fulfill({ json: { id: 'doodle', username: 'test', balance: '0' } })
    }
    // 只测试真实本地提交，阻止供应商请求。
    return route.fulfill({ status: 503, json: {} })
  })
  await page.goto('/')
  await expect(page.locator('.workspace-name')).toHaveText('automation')
  await page.evaluate(async () => {
    const path = '/test/browser/customEffectUiHarness.ts'
    await (await import(/* @vite-ignore */ path)).createEffectProject()
  })
  await ready(page)
}

async function ready(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const path = '/src/core/unifiedStore.ts'
        return (await import(/* @vite-ignore */ path)).useUnifiedStore().agentReady
      }),
    )
    .toBe(true)
  await expect(page.locator('.loading-overlay')).toHaveCount(0)
  await page.waitForFunction(async () => {
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    return store.isProjectTimelineReady && !store.showProjectLoadingProgress
  })
}

async function doubleV(page: Page) {
  await page.keyboard.press('v')
  await page.keyboard.press('v')
}

async function enter(page: Page) {
  await doubleV(page)
  await expect(page.locator('.doodle .surface')).toBeVisible()
  await page
    .locator('.doodle .preview')
    .evaluate(async (el) => Promise.all(el.getAnimations().map((a) => a.finished)))
}

test('releases the brush after a mouse click and preserves keyboard navigation', async ({
  page,
}) => {
  await openEditor(page)
  const chat = page.locator('.chat-textarea')
  const brush = page.getByRole('button', { name: '涂鸦剪辑' })
  const dialog = page.locator('dialog.doodle')
  const surface = dialog.locator('.surface')
  await expect(brush).toHaveAttribute('title', '涂鸦剪辑（连按两次 V）')
  await chat.fill('保留草稿')
  for (const exit of ['Escape', 'close']) {
    await brush.click()
    await expect(surface).toBeVisible()
    if (exit === 'Escape') await page.keyboard.press('Escape')
    else await dialog.locator('.toolbar button').last().click()
    await expect(dialog).toBeHidden()
    await expect(brush).not.toBeFocused()
    await expect(brush).toHaveCSS('outline-style', 'none')
    await expect(chat).not.toBeFocused()
    await page.keyboard.press('v')
    expect(await dialog.isVisible()).toBe(false)
    await page.keyboard.press('v')
    await expect(surface).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  }
  await expect(chat).toHaveValue('保留草稿')

  await chat.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(brush).toBeFocused()
  await expect(brush).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Enter')
  await expect(surface).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(brush).toBeFocused()
})

test('uses V with a focused playback button and leaves Space and paste shortcuts alone', async ({
  page,
}) => {
  await openEditor(page)
  const dialog = page.locator('dialog.doodle')
  const play = page.locator('.preview-window .center-controls button').first()
  const note = dialog.locator('.note textarea')
  const modifiedV = () =>
    page.evaluate(() => {
      // 只派发按键，避免测试读取系统剪贴板。
      for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { isComposing: true }]) {
        for (const type of ['keydown', 'keyup', 'keydown', 'keyup']) {
          const event = new KeyboardEvent(type, {
            code: 'KeyV',
            key: 'v',
            cancelable: true,
            bubbles: true,
            ...modifiers,
          })
          if (!document.activeElement!.dispatchEvent(event)) return false
        }
      }
      return true
    })
  await page.keyboard.press('Space')
  await page.keyboard.press('Space')
  await expect(dialog).toBeHidden()
  await play.evaluate((el) => {
    el.addEventListener('click', () =>
      el.setAttribute('data-clicks', String(Number(el.getAttribute('data-clicks')) + 1)),
    )
  })
  await play.click()
  await page.mouse.move(420, 300)
  await expect(play).toBeFocused()
  expect(await modifiedV()).toBe(true)
  await expect(dialog).toBeHidden()
  await enter(page)
  await expect(play).toHaveAttribute('data-clicks', '1')
  await expect(dialog.locator('.guide kbd').first()).toHaveText('V')
  expect(await modifiedV()).toBe(true)
  await page.keyboard.press('Space')
  await page.keyboard.press('Space')
  await expect(note).toHaveCount(0)
  await doubleV(page)
  await expect(note).toBeFocused()
  await doubleV(page)
  await expect(note).toHaveValue('vv')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(play).toBeFocused()
  await page.keyboard.press('Space')
  await expect(play).toHaveAttribute('data-clicks', '2')
})

test('chooses and remembers the brush without repainting earlier strokes or dragging the toolbar', async ({
  page,
}) => {
  await openEditor(page)
  await enter(page)
  const dialog = page.locator('dialog.doodle')
  const toolbar = dialog.locator('.toolbar')
  const grip = toolbar.locator('.grip')
  const brush = toolbar.locator('.brush-trigger')
  const palette = toolbar.locator('.palette')
  const blue = palette.getByRole('button', { name: '蓝色' })
  const thick = palette.getByRole('button', { name: '12 px' })
  const paper = dialog.locator('canvas.paper').first()
  const readLine = (y: number) =>
    paper.evaluate((canvas: HTMLCanvasElement, y) => {
      const ctx = canvas.getContext('2d')!
      const column = ctx.getImageData(350, y - 16, 1, 32).data
      return {
        color: [...ctx.getImageData(350, y, 1, 1).data],
        thickness: column.filter((v, i) => i % 4 === 3 && v > 0).length,
      }
    }, y)
  await page.mouse.move(180, 270)
  await page.mouse.down()
  await page.mouse.move(520, 270)
  await page.mouse.up()
  const first = await readLine(270)
  expect(first.color).toEqual([255, 220, 88, 255])

  await grip.hover()
  await expect(grip).toHaveCSS('cursor', 'grab')
  await expect(palette).toBeHidden()
  const original = (await toolbar.boundingBox())!
  await brush.hover()
  await expect(palette).toBeVisible()
  expect((await palette.boundingBox())!.y).toBeGreaterThan(original.y + original.height)
  await expect(palette.getByRole('button', { name: '4.5 px' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await blue.click()
  await thick.click()
  await expect(brush).toHaveCSS('color', 'rgb(90, 182, 255)')
  expect(await toolbar.boundingBox()).toEqual(original)
  await page.mouse.move(180, 340)
  await expect(palette).toBeHidden()
  await grip.focus()
  await page.keyboard.down('v')
  await page.mouse.move(520, 340)
  await page.keyboard.up('v')
  const second = await readLine(340)
  expect(second.color).toEqual([90, 182, 255, 255])
  expect(second.thickness).toBeGreaterThan(first.thickness)
  expect(await readLine(270)).toEqual(first)
  await page.keyboard.press('Control+z')
  expect((await readLine(340)).thickness).toBe(0)
  await page.keyboard.press('Control+Shift+z')
  expect(await readLine(340)).toEqual(second)

  await grip.hover()
  await page.mouse.down()
  await page.mouse.move(260, 800)
  await page.mouse.up()
  await brush.hover()
  await expect(palette).toBeVisible()
  const moved = (await toolbar.boundingBox())!
  const menu = (await palette.boundingBox())!
  expect(moved.y).toBeGreaterThan(original.y)
  expect(menu.y + menu.height).toBeLessThan(moved.y)
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  await page.reload()
  await ready(page)
  await enter(page)
  await brush.hover()
  await expect(blue).toHaveAttribute('aria-pressed', 'true')
  await expect(thick).toHaveAttribute('aria-pressed', 'true')
  await expect(toolbar.locator('.finish')).toBeDisabled()

  await page.mouse.move(180, 340)
  await page.mouse.down()
  await page.mouse.move(520, 340)
  await page.mouse.up()
  expect((await readLine(340)).color).toEqual(second.color)
  await expect(toolbar.locator('.finish')).toBeEnabled()
  await page.keyboard.press('Enter')
  await page.locator('.doodle-badge').click()
  const pixel = await page
    .locator('.doodle-preview .picture img')
    .evaluate(async (img: HTMLImageElement) => {
      await img.decode()
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.drawImage(img, 350, 340, 1, 1, 0, 0, 1, 1)
      return [...ctx.getImageData(0, 0, 1, 1).data]
    })
  // 附件预览经过 WebP 编码，允许少量通道量化误差。
  for (const [i, channel] of pixel.entries()) {
    expect(Math.abs(channel - second.color[i]!)).toBeLessThanOrEqual(5)
  }
})

test('matches the editor ruler, frame grid, row separators and playhead in the floating timeline', async ({
  page,
}) => {
  await openEditor(page)
  await page.evaluate(async () => {
    const harness = '/test/browser/customEffectUiHarness.ts'
    await (await import(/* @vite-ignore */ harness)).createSelectedEffectItem('blank', '淡出', 120)
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    // 两个视口宽度不同，6 秒的可见范围都应落在整秒主刻度、逐帧网格这一级。
    store.setZoomLevel(store.totalDurationFrames / 180, store.TimelineContentWidth)
    store.seekToFrame(10)
  })
  await expect(page.locator('.timeline-scale .mark-label').nth(1)).toHaveText('00:01')
  await enter(page)
  const result = await page.locator('canvas.ruler').evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext('2d')!
    const header = 114
    const scale = document.querySelector<HTMLElement>('.timeline-scale')!
    const row = document.querySelector('.track-row')!
    const style = (selector: string) => getComputedStyle(document.querySelector(selector)!)
    const pixel = (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data[0]
    const red = (rgb: string) => Number(rgb.match(/\d+/)![0])
    const ticks = [...scale.querySelectorAll<HTMLElement>('.time-mark')]
    const checkTick = (tick: HTMLElement) => {
      const line = tick.querySelector<HTMLElement>('.mark-line')!
      const x =
        header +
        Math.round(
          (parseFloat(tick.style.left) / scale.clientWidth) *
            (canvas.getBoundingClientRect().width - header),
        )
      const y = scale.offsetHeight - line.offsetHeight
      return {
        start: pixel(x, y),
        above: pixel(x, y - 1),
        expected: red(getComputedStyle(line).backgroundColor),
      }
    }
    const x = (frame: number) =>
      header + Math.round(((canvas.getBoundingClientRect().width - header) * frame) / 180)
    const corner = ctx.getImageData(4, 4, header - 16, scale.offsetHeight - 8)
    return {
      blankHeader: new Set(new Uint32Array(corner.data.buffer)).size === 1,
      major: checkTick(ticks.find((tick) => tick.textContent?.trim() === '00:01')!),
      minor: checkTick(ticks[1]!),
      background: red(getComputedStyle(scale).backgroundColor),
      grid: pixel(x(31), 52),
      lane: pixel(x(31) + 3, 52),
      border: pixel(x(31) + 3, 79),
      expectedBorder: red(getComputedStyle(row).borderBottomColor),
      head: Math.max(pixel(x(10), 52), pixel(x(10) - 1, 52)),
      expectedHead: red(style('.playhead-line').backgroundColor),
    }
  })
  expect(result.blankHeader).toBe(true)
  // 画布像素取整时会有亚像素混色。
  for (const tick of [result.major, result.minor]) {
    expect(Math.abs(tick.start - tick.expected)).toBeLessThan(15)
    expect(tick.above).toBe(result.background)
  }
  expect(result.grid).toBeGreaterThan(result.lane + 8)
  expect(result.border).toBe(result.expectedBorder)
  expect(result.head).toBeGreaterThan(result.expectedHead - 20)
})

test('opens on the same partially visible track and keeps vertical scrolling local', async ({
  page,
}) => {
  await openEditor(page)
  await page.evaluate(async () => {
    const harness = '/test/browser/customEffectUiHarness.ts'
    const { createSelectedEffectItem, addTrack, createEffectItem } = await import(
      /* @vite-ignore */ harness
    )
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    const { directoryId, trackId } = await createSelectedEffectItem('blank', '参考', 120)
    store.renameTrack(trackId, '底层')
    for (let i = 9; i > 0; i--) {
      const id = await addTrack('effect')
      store.renameTrack(id, '轨道' + i)
      if (i === 2) store.setTrackHeight(id, 70)
      if (i === 4) store.setTrackHeight(id, 80)
      if (i !== 2) await createEffectItem(directoryId, id, 120)
    }
  })
  const scroll = page.locator('.timeline-scrollbar .n-scrollbar-container')
  // 已滚过前三轨（含一条空轨）和第四轨的一半。
  const offset = await scroll.evaluate((el) => {
    const row = el.querySelectorAll<HTMLElement>('.track-row')[3]!
    el.scrollTop = row.offsetTop + row.offsetHeight / 2
    return el.scrollTop
  })
  expect(offset).toBe(230)
  const dialog = page.locator('dialog.doodle')
  const timeline = dialog.locator('canvas.ruler')
  const checkTrack = async (y: number, name: string) => {
    const box = (await timeline.boundingBox())!
    await page.mouse.dblclick(box.x + 200, box.y + y)
    await expect(dialog.locator('.note header span')).toContainText(name + ' ·')
    await page.keyboard.press('Escape')
  }
  await enter(page)
  // 32px 刻度尺下，第四轨还应露出 48px 的一半。
  await checkTrack(32 + 20, '轨道4')
  await checkTrack(32 + 28, '轨道5')
  await page.mouse.wheel(0, 48)
  await checkTrack(32 + 20, '轨道5')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(scroll).toHaveJSProperty('scrollTop', offset)

  await scroll.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await enter(page)
  await checkTrack((await timeline.boundingBox())!.height - 18, '底层')
})

test('remembers both icon toggles, reclaims both dimensions and keeps the paper fixed', async ({
  page,
}) => {
  await openEditor(page)
  await enter(page)
  const dialog = page.locator('dialog.doodle')
  const library = dialog.locator('canvas.library')
  const timeline = dialog.locator('canvas.ruler')
  const preview = dialog.locator('canvas.preview')
  const toggle = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
  const buttons = dialog.locator('.panel-toggle')
  await expect(buttons).toHaveText(['', ''])
  await expect(buttons.locator('svg')).toHaveCount(2)
  await expect(library).toBeVisible()
  await expect(timeline).toBeVisible()
  const full = (await timeline.boundingBox())!
  const both = (await preview.boundingBox())!
  const side = (await library.boundingBox())!
  expect(side.height).toBe(both.height)
  expect(both.x + both.width).toBeCloseTo(full.x + full.width, 1)
  await page.mouse.dblclick(146, 120)
  const field = dialog.locator('textarea')
  await expect(dialog.locator('.note header')).toContainText('资产库')
  await field.fill('标注位置固定')
  await field.press('Enter')
  const marker = dialog.locator('.marker')
  const position = await marker.boundingBox()
  await toggle('收起资产库')
  await expect(library).toBeHidden()
  expect(await timeline.boundingBox()).toEqual(full)
  expect(await preview.boundingBox()).toEqual({ ...both, x: full.x, width: full.width })
  await toggle('收起时间轴')
  await expect(timeline).toBeHidden()
  const alone = (await preview.boundingBox())!
  expect(alone.width).toBe(full.width)
  expect(alone.height).toBe(850 - 24)
  expect(await marker.boundingBox()).toEqual(position)
  await toggle('展开资产库')
  expect(await library.boundingBox()).toEqual({ ...side, height: alone.height })
  expect(await preview.boundingBox()).toEqual({ ...both, height: alone.height })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.reload()
  await ready(page)
  await enter(page)
  await expect(marker).toHaveCount(0)
  await expect(library).toBeVisible()
  await expect(timeline).toBeHidden()
  await toggle('收起资产库')
  await page.mouse.dblclick(420, 320)
  await field.fill('只有画面')
  await field.press('Enter')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  const data = await page.evaluate(async () => {
    const path = '/src/core/unifiedStore.ts'
    return (await import(/* @vite-ignore */ path)).useUnifiedStore().agentDraft.images[0].doodle
  })
  expect(data.timeline).toBeNull()
  expect(data).not.toHaveProperty('library')
  await page.keyboard.press('Escape')
  await enter(page)
  await expect(library).toBeHidden()
  await expect(timeline).toBeHidden()
  await toggle('展开时间轴')
  await expect(library).toBeHidden()
  await expect(timeline).toBeVisible()
})

test('keeps text file icons and extension badges in the doodle grid and list', async ({ page }) => {
  await openEditor(page)
  await page.evaluate(async () => {
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    for (const ext of ['.json', '.md', '.txt']) {
      const result = await store.createTextFile({
        name: '素材' + ext,
        ext,
        parentDirectoryId: store.currentDir.id,
      })
      if (!result.success) throw new Error(result.error)
    }
    store.selectLibraryAssets([], 'replace')
  })
  // 用独立的纯色验证角标也会跟随素材库样式，不受半透明背景混色影响。
  await page.addStyleTag({
    content: '.text-asset-badge.ext-txt { background-color: rgb(40, 135, 91) !important }',
  })
  for (const mode of ['medium-icon', 'list']) {
    await page.evaluate(async (mode) => {
      const path = '/src/core/unifiedStore.ts'
      const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
      store.setViewMode(mode)
    }, mode)
    await expect(page.locator('.text-asset-icon path')).toHaveCount(3)
    await enter(page)
    const missing = await page.locator('canvas.library').evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d')!
      const { data } = ctx.getImageData(0, 32, canvas.width, canvas.height - 32)
      const colors = new Set<string>()
      for (let i = 0; i < data.length; i += 4)
        colors.add(`rgb(${data[i]}, ${data[i + 1]}, ${data[i + 2]})`)
      const expected = [...document.querySelectorAll('.text-asset-icon path')].map(
        (path) => getComputedStyle(path).fill,
      )
      expected.push('rgb(40, 135, 91)')
      return expected.filter((color) => !colors.has(color))
    })
    expect(missing).toEqual([])
    await page.keyboard.press('Escape')
    await expect(page.locator('dialog.doodle')).toBeHidden()
  }
})

test('scrolls the captured library independently and attaches just its visible items in display order', async ({
  page,
}) => {
  await openEditor(page)
  await page.evaluate(async () => {
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    store.setViewMode('list')
    for (let n = 0; n < 45; n++)
      store.createDirectory('镜头' + String(n).padStart(2, '0'), store.currentDir.id)
  })
  const list = page.locator('.media-grid__scroll-viewport .n-scrollbar-container')
  const cards = list.locator('[data-library-item-id]')
  await expect(cards).toHaveCount(45)
  const names = await cards.locator('.list-item-name').allTextContents()
  await page.evaluate(
    async (id) => {
      const path = '/src/core/unifiedStore.ts'
      const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
      store.selectLibraryAssets([id], 'replace')
    },
    await cards.nth(10).getAttribute('data-library-item-id'),
  )
  const scrollTop = await list.evaluate((el) => {
    const item = el.querySelectorAll('[data-library-item-id]')[6]!
    el.scrollTop = item.getBoundingClientRect().top - el.getBoundingClientRect().top + 4
    return el.scrollTop
  })
  expect(scrollTop).toBeGreaterThan(0)
  await enter(page)
  const dialog = page.locator('dialog.doodle')
  const library = dialog.locator('canvas.library')
  const fingerprint = () => library.evaluate((c: HTMLCanvasElement) => c.toDataURL())
  const before = await fingerprint()
  await dialog
    .locator('.paper')
    .last()
    .dispatchEvent('wheel', { deltaY: 88, clientX: 120, clientY: 190 })
  expect((await fingerprint()) === before).toBe(false)
  await dialog.getByRole('button', { name: '收起时间轴' }).click()
  await page.mouse.move(190, 210)
  await page.mouse.down()
  await page.mouse.move(780, 260, { steps: 10 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  expect(await list.evaluate((el) => el.scrollTop)).toBe(scrollTop)
  const data = await page.evaluate(async () => {
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    return store.agentDraft.images[0].doodle
  })
  expect(data.library.path).toBe('/')
  const items = data.library.items
  expect(items.length).toBeGreaterThan(10)
  expect(items.length).toBeLessThan(22)
  expect(items).toEqual(
    names.slice(8, 8 + items.length).map((name, index) => ({
      name: name.trim(),
      directory: true,
      ...(index === 2 && { selected: true }),
    })),
  )
  expect(data.timeline).toBeNull()
  await page.locator('.doodle-badge').click()
  const pixel = await page
    .locator('.doodle-preview img')
    .evaluate(async (img: HTMLImageElement) => {
      await img.decode()
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 56, 720, 1, 1, 0, 0, 1, 1)
      return [...ctx.getImageData(0, 0, 1, 1).data]
    })
  // WebP 重新编码会有少量色差。时间轴收起后，左下角仍然是延长的资产库。
  for (const [channel, value] of [32, 32, 34, 255].entries()) {
    expect(Math.abs(pixel[channel]! - value)).toBeLessThanOrEqual(3)
  }
})

test('keeps the ink fixed and attaches the final view to the existing input until manual send', async ({
  page,
}, testInfo) => {
  await openEditor(page)
  const clip = await page.evaluate(async () => {
    const path = '/test/browser/customEffectUiHarness.ts'
    const effects = await import(/* @vite-ignore */ path)
    const opfs = '/test/browser/opfsHarness.ts'
    const media = await import(/* @vite-ignore */ opfs)
    const { mediaId } = await media.importVideo()
    await media.selectTrackingClip(mediaId, 28)
    const clip = await effects.createSelectedEffectItem('blank', '淡出', 120)
    const storePath = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ storePath)).useUnifiedStore()
    store.seekToFrame(0)
    store.setZoomLevel(store.totalDurationFrames / 300, store.TimelineContentWidth)
    store.setAgentDraftText('私有草稿')
    const privateImage = new OffscreenCanvas(32, 32)
    const ctx = privateImage.getContext('2d')!
    ctx.fillStyle = '#ff00dc'
    ctx.fillRect(0, 0, 32, 32)
    store.addAgentDraftImages([await privateImage.convertToBlob()])
    return clip
  })
  await expect(page.locator('.draft-image img')).toBeVisible()
  const chat = page.locator('.chat-textarea')
  const dialog = page.locator('dialog.doodle')
  const note = dialog.locator('textarea')
  await enter(page)
  await dialog.getByRole('button', { name: '收起资产库' }).click()
  const preview = dialog.locator('canvas.preview')
  const rect = (await preview.boundingBox())!
  const toolbar = (await dialog.locator('.toolbar').boundingBox())!
  expect(rect.y).toBeLessThan(toolbar.y + toolbar.height)
  // 面板边距会产生亚像素，先对齐浏览器的整数鼠标坐标。
  const x = Math.round(rect.x + rect.width / 2)
  const y = Math.round(rect.y + rect.height / 2)
  const pictureWidth = Math.min(rect.width, rect.height * (16 / 9))
  const leftEdge = () =>
    preview.evaluate((el: HTMLCanvasElement) => [
      ...el.getContext('2d')!.getImageData(8, el.height / 2, 1, 1).data,
    ])
  await expect
    .poll(() =>
      preview.evaluate(
        (el: HTMLCanvasElement) =>
          el.getContext('2d')!.getImageData(el.width / 2, el.height / 2, 1, 1).data[0],
      ),
    )
    .toBeGreaterThan(220)
  await expect(dialog).toHaveCSS('background-color', 'rgb(20, 20, 22)')
  expect(await leftEdge()).toEqual([20, 20, 22, 255])
  await expect(preview).toHaveCSS('box-shadow', 'none')
  await expect(preview).toHaveCSS('border-radius', '0px')
  await page.mouse.move(x + 35, y - 48)
  await page.mouse.down()
  for (let i = 0; i <= 34; i++) {
    const angle = (i / 32) * Math.PI * 2 - Math.PI / 2
    await page.mouse.move(x + 35 + 52 * Math.cos(angle), y + 47 * Math.sin(angle))
  }
  await page.mouse.up()
  await page.mouse.dblclick(x - 30, y)
  await note.fill('圈出这里')
  await page.screenshot({ path: testInfo.outputPath('note.png') })
  await note.press('Enter')
  const axis = dialog.locator('canvas.ruler')
  const area = (await axis.boundingBox())!
  expect(rect.x).toBe(area.x)
  expect(rect.width).toBe(area.width)
  const tx = Math.round(area.x + 114 + (area.width - 114) / 2)
  const ty = area.y + 56
  await page.mouse.dblclick(tx, ty)
  await note.fill('在这里结束')
  await note.press('Enter')
  const marker = dialog.locator('.marker').first()
  const before = await marker.boundingBox()
  const ink = () =>
    dialog
      .locator('.paper')
      .first()
      .evaluate((el: HTMLCanvasElement) => el.toDataURL())
  const inkBefore = await ink()
  await dialog
    .locator('.paper')
    .last()
    .dispatchEvent('wheel', { ctrlKey: true, deltaY: -90, clientX: x, clientY: y })
  expect((await leftEdge())[0]).toBeGreaterThan(220)
  await page.mouse.move(x, y + 32)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(x - 90, y + 32, { steps: 3 })
  await page.mouse.up({ button: 'middle' })
  await dialog
    .locator('.paper')
    .last()
    .dispatchEvent('wheel', { ctrlKey: true, deltaY: -90, clientX: tx, clientY: ty })
  await dialog
    .locator('.paper')
    .last()
    .dispatchEvent('wheel', { deltaX: 80, clientX: tx, clientY: ty })
  expect(await marker.boundingBox()).toEqual(before)
  expect(await ink()).toBe(inkBefore)
  await page.screenshot({ path: testInfo.outputPath('drawing.png') })
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(chat).toBeFocused()
  await expect(chat).toHaveValue('私有草稿')
  await expect(page.locator('.draft-image img')).toHaveCount(2)
  await expect(page.locator('.chat-message.user')).toHaveCount(0)
  const badge = page.locator('.doodle-badge')
  await expect(badge).toHaveText('2')
  await expect(badge.locator('svg')).toBeVisible()
  await expect(page.getByRole('button', { name: '预览涂鸦，2 条注释' })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('input.png') })
  await badge.click()
  const content = page.locator('.doodle-preview .content')
  await expect(content.locator('img')).toBeVisible()
  await expect(content.locator('button, [role="button"]')).toHaveCount(0)
  await expect(page.locator('.doodle-preview .picture')).toHaveCSS(
    'background-color',
    'rgb(20, 20, 22)',
  )
  await expect(page.locator('.doodle-preview li')).toHaveText(['1圈出这里', '2在这里结束'])
  await page.screenshot({ path: testInfo.outputPath('attachment.png') })
  await page.keyboard.press('Escape')
  // 完成后再修改工程，消息中的涂鸦信息仍应对应定稿图。
  const initial = await page.evaluate(async () => {
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    const before = { frame: store.currentFrame, scroll: store.scrollOffset }
    store.clearTimelineSelection()
    store.seekToFrame(27)
    return before
  })
  expect(initial).toEqual({ frame: 0, scroll: 0 })
  await chat.fill('另外补充文字')
  await chat.press('Enter')
  await expect(page.locator('.chat-message.user')).toHaveCount(1)
  await expect(page.locator('.chat-message.user .message-content')).toHaveText('另外补充文字')
  await expect(page.locator('.chat-message.user img')).toHaveCount(2)
  const result = await page.evaluate(async () => {
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    return {
      sessionId: store.agentSessionId,
      parts: store.agentMessages[0].parts,
      frame: store.currentFrame,
    }
  })
  expect(result.frame).toBe(27)
  const zoom = Math.exp(0.72)
  const span = 300 / zoom
  const start = 150 - span / 2 + (80 * span) / (area.width - 114)
  const pixelsPerPoint = 640 / (pictureWidth * zoom)
  expect(result.parts).toMatchObject([
    { type: 'image' },
    {
      type: 'doodle',
      frame: 0,
      timeline: { start: Math.floor(start), end: Math.ceil(start + span) },
      canvas: {
        width: 640,
        height: 360,
        visible: [
          Math.round(320 + (90 - rect.width / 2) * pixelsPerPoint),
          Math.round(180 - 180 / zoom),
          Math.round(320 + (90 + rect.width / 2) * pixelsPerPoint),
          Math.round(180 + 180 / zoom),
        ],
      },
      selectedClips: [{ id: clip.itemId, name: '淡出' }],
    },
    { type: 'text', text: '另外补充文字' },
    {
      type: 'background_context',
      text: expect.stringMatching(
        /^# 工程上下文\n[\s\S]*播放头位置：00:00\+27（帧号 27）[\s\S]*当前选中：无$/,
      ),
    },
  ])
  expect(result.parts[1].annotations).toEqual([
    { number: 1, text: '圈出这里' },
    { number: 2, text: '在这里结束' },
  ])
  const pixels = await page.locator('.doodle-card img').evaluate(
    async (img: HTMLImageElement, { x, y, left, top }) => {
      await img.decode()
      const el = document.createElement('canvas')
      el.width = img.naturalWidth
      el.height = img.naturalHeight
      const ctx = el.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const rgba = ctx.getImageData(0, 0, el.width, el.height).data
      let privatePixels = 0
      for (let i = 0; i < rgba.length; i += 4)
        if (rgba[i] > 245 && rgba[i + 1] < 10 && rgba[i + 2] > 210) privatePixels++
      return {
        privatePixels,
        preview: ctx.getImageData(x, y, 1, 1).data[0],
        expandedPreview: ctx.getImageData(left + 8, y, 1, 1).data[0],
        previewCorner: ctx.getImageData(left + 2, top + 1, 1, 1).data[0],
        behindToolbar: ctx.getImageData(x, 36, 1, 1).data[0],
        background: [...ctx.getImageData(4, 4, 1, 1).data],
        marker: ctx.getImageData(x - 38, y, 1, 1).data[1],
      }
    },
    { x, y, left: rect.x, top: rect.y },
  )
  expect(pixels).toEqual({
    privatePixels: 0,
    preview: 255,
    expandedPreview: 255,
    previewCorner: 255,
    behindToolbar: 255,
    background: [20, 20, 22, 255],
    marker: 220,
  })
  await page.reload()
  await ready(page)
  await page.evaluate(async (id) => {
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    if (!(await store.selectAgentSession(id))) throw Error('Saved chat missing')
  }, result.sessionId)
  await expect(page.locator('.doodle-card .annotation')).toHaveCount(2)
  await page.locator('.doodle-card img').click()
  await expect(page.locator('.doodle-preview')).toContainText('在这里结束')
  await expect(content.locator('button, [role="button"]')).toHaveCount(0)
})

test('isolates shortcuts, drawing, note editing and per-user tips after discard', async ({
  page,
}, testInfo) => {
  await openEditor(page)
  const note = page.locator('.note textarea')
  const marker = page.locator('.marker')
  const guide = page.locator('.doodle .guide')
  const finish = page.locator('.doodle .finish')
  const chat = page.locator('.chat-textarea')
  await chat.focus()
  await doubleV(page)
  await expect(chat).toHaveValue('vv')
  await expect(page.locator('.doodle')).toBeHidden()
  await chat.fill('保留这段草稿')
  await chat.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
  await expect(chat).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(chat).not.toBeFocused()
  await expect(chat).toHaveValue('保留这段草稿')
  await enter(page)
  await expect(finish).toBeDisabled()
  await page.keyboard.press('Enter')
  await expect(page.locator('.doodle .notice')).toContainText('画一笔')
  await page.mouse.move(120, 230)
  await page.mouse.click(120, 230)
  await page.keyboard.press('v')
  await expect(note).toHaveCount(0)
  await page.mouse.down()
  await page.mouse.move(240, 230)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(finish).toBeDisabled()
  await page.keyboard.down('v')
  await page.mouse.move(260, 210)
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await page.keyboard.up('v')
  await page.mouse.move(300, 230)
  await expect(finish).toBeDisabled()

  const hint = (await guide.boundingBox())!
  const axis = page.locator('.doodle canvas.ruler')
  const original = (await axis.boundingBox())!
  expect(original.y + original.height).toBeGreaterThan(hint.y + hint.height)
  const start = hint.x + 70
  const y = hint.y + hint.height / 2
  await page.mouse.click(start, y)
  await page.mouse.down()
  await page.mouse.move(hint.x + hint.width + 10, y, { steps: 8 })
  await page.mouse.up()
  await expect(note).toHaveCount(0)
  await expect(guide).toBeVisible()
  await expect(finish).toBeEnabled()
  await page.keyboard.press('Control+z')
  await expect(finish).toBeDisabled()
  await page.keyboard.press('Control+Shift+z')
  await expect(finish).toBeEnabled()
  await page.mouse.dblclick(start, y)
  await expect(note).toBeFocused()
  await note.fill('中文')
  await note.dispatchEvent('compositionstart')
  await page.keyboard.press('Enter')
  await expect(note).toBeFocused()
  await note.dispatchEvent('compositionend')
  await note.fill('调整')
  await note.press('Shift+Enter')
  await note.press('Space')
  await page.keyboard.insertText('饱和度')
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(marker).toHaveCount(1)
  await expect(page.locator('.bubble')).toHaveCount(0)
  await page.mouse.move(100, 140)
  await marker.hover()
  await expect(page.locator('.bubble')).toHaveText('调整 饱和度')
  await marker.click()
  await note.fill('不保存')
  await note.press('Escape')
  await marker.click()
  await expect(note).toHaveValue('调整\n 饱和度')
  await page.getByRole('button', { name: '删除注释' }).click()
  await expect(marker).toHaveCount(0)
  await page.keyboard.press('Meta+z')
  await expect(marker).toHaveCount(1)
  await guide.locator('button').click()
  await expect(guide).toHaveCount(0)
  expect(await axis.boundingBox()).toEqual(original)
  await page.keyboard.press('Escape')
  await expect(page.locator('.doodle')).toBeHidden()
  await page.getByRole('button', { name: '涂鸦剪辑' }).click()
  await expect(marker).toHaveCount(0)
  await expect(finish).toBeDisabled()
  await expect(guide).toHaveCount(0)
  await expect(page.locator('.draft-image')).toHaveCount(0)
  await page.setViewportSize({ width: 420, height: 720 })
  await page.mouse.dblclick(100, 350)
  await expect(note).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('narrow.png') })
  await note.press('Escape')
  await page.locator('.doodle .toolbar button').last().click()
  await expect(page.locator('.doodle')).toBeHidden()
})

test('handles delayed preview cancellation, new sessions and failed encoding without sending', async ({
  page,
}) => {
  await openEditor(page)
  await page.evaluate(async () => {
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    store.setChatPanelVisible(false)
    const copy = store.copyPreviewFrame
    store.copyPreviewFrame = (_frame: number, signal: AbortSignal) => {
      store.copyPreviewFrame = copy
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      )
    }
  })
  await enter(page)
  const dialog = page.locator('dialog.doodle')
  const finish = dialog.locator('.finish')
  const stroke = async () => {
    await page.mouse.move(320, 210)
    await page.mouse.down()
    await page.mouse.move(540, 340, { steps: 5 })
    await page.mouse.up()
  }
  await stroke()
  await expect(finish).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await enter(page)
  await expect(finish).toBeDisabled()
  await stroke()
  await page.evaluate(async () => {
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    store.newAgentChat()
  })
  await expect(dialog).toBeHidden()
  await enter(page)
  await expect(finish).toBeDisabled()
  await stroke()
  await page.evaluate(async () => {
    const path = '/src/core/managers/filesystem/fileSystemService.ts'
    const { fileSystemService: fs } = await import(/* @vite-ignore */ path)
    const write = fs.writeAgentAttachment
    fs.writeAgentAttachment = () => {
      fs.writeAgentAttachment = write
      throw Error('write failed')
    }
  })
  await finish.click()
  await expect(page.locator('.retry-image')).toBeVisible()
  await page.locator('.retry-image').click()
  await expect(page.locator('.doodle-badge')).toHaveText('0')
  await expect(page.locator('.chat-message.user')).toHaveCount(0)
  await page.locator('.remove-image').click()
  await expect(page.locator('.draft-image')).toHaveCount(0)
  await expect(page.locator('.chat-textarea')).toHaveValue('')
})

test('only explicit input submission can run the Agent, even after keyboard repeat', async ({
  page,
}) => {
  let requests = 0
  await page.addInitScript(() => localStorage.setItem('preferred-language', 'en-US'))
  await openEditor(page)
  await page.route('**/api/agent/provider?*', (route) => {
    requests++
    return route.fulfill({ status: 503, json: {} })
  })
  const input = page.locator('.chat-textarea')
  for (const title of ['第一张', '第二张']) {
    await page.locator('.attach-image').last().click()
    await expect(page.locator('.doodle .surface')).toBeVisible()
    await page.mouse.dblclick(500, 320)
    await page.locator('.note textarea').fill(title)
    await page.keyboard.press('Enter')
    await expect(page.locator('.finish')).toBeEnabled()
    await page.keyboard.down('Enter')
    await expect(input).toBeFocused()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
  }
  await expect(page.locator('.doodle-badge')).toHaveText(['1', '1'])
  await expect(
    page.getByRole('button', { name: 'Preview doodle with 1 note', exact: true }),
  ).toHaveCount(2)
  expect(requests).toBe(0)
  await expect(page.locator('.chat-message.user')).toHaveCount(0)
  await input.press('Enter')
  await expect(page.locator('.chat-message.user')).toHaveCount(1)
  await expect(page.locator('.doodle-card .annotation')).toHaveText(['1第一张', '1第二张'])
  await expect(page.locator('.doodle-card img')).toHaveCount(2)
  await expect(input).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(input).not.toBeFocused()
  await enter(page)
  await expect(page.locator('.chat-message.user')).toHaveCount(1)
})

test('retries frame capture without losing ink and drops the result on cancel', async ({
  page,
}) => {
  await openEditor(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(async () => {
    const path = '/src/core/unifiedStore.ts'
    const store = (await import(/* @vite-ignore */ path)).useUnifiedStore()
    const copy = store.copyPreviewFrame
    store.copyPreviewFrame = () => {
      store.copyPreviewFrame = copy
      return Promise.reject(Error('preview unavailable'))
    }
  })
  await enter(page)
  const dialog = page.locator('.doodle')
  await expect(dialog.locator('.retry')).toBeVisible()
  await page.mouse.dblclick(310, 250)
  await dialog.locator('textarea').fill('保留本次标注')
  await page.keyboard.press('Enter')
  await expect(dialog.locator('.finish')).toBeDisabled()
  await dialog.locator('.retry button').click()
  await expect(dialog.locator('.finish')).toBeEnabled()
  await expect(dialog.locator('.marker')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.locator('.draft-image')).toHaveCount(0)
})
