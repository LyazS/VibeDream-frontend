import { expect, test, type Page } from '@playwright/test'

async function openWorkspace(page: Page): Promise<void> {
  await page.addInitScript(() => {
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
}

async function callHarness<T>(page: Page, method: string, args: unknown[] = []): Promise<T> {
  return page.evaluate(
    async ({ method, args }) => {
      const entry = '/test/browser/customEffectUiHarness.ts'
      const harness = await import(/* @vite-ignore */ entry)
      return harness[method](...args)
    },
    { method, args },
  )
}

test('selecting an effect clip shows properties without canvas box or in-clip buttons', async ({
  page,
}) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)

  const fixture = await callHarness<{
    itemId: string
    trackId: string
    directoryId: string
  }>(page, 'createSelectedEffectItem')

  const selected = await callHarness<{
    selectedId: string | null
    effectName: string | null
    effectStatus: string | null
  }>(page, 'selectedEffectState')
  expect(selected).toMatchObject({
    selectedId: fixture.itemId,
    effectName: 'Smoke Effect',
  })

  const properties = page.locator('.custom-effect-properties')
  await expect(properties).toBeVisible()
  await expect(properties.getByText('Smoke Effect').first()).toBeVisible()
  await expect(properties.getByText('Custom Effect')).toBeVisible()
  await expect(properties.getByText('Recompile Effect Package')).toHaveCount(0)
  for (const label of ['intensity', 'lutMix', 'patternMix', 'angle', 'invert', 'palette', 'tint']) {
    await expect(properties.getByText(label, { exact: true })).toBeVisible()
  }
  await expect(properties.locator('.rotation-knob')).toHaveCount(1)
  // 三个 number 参数（intensity / lutMix / patternMix）各一个滑杆。
  await expect(properties.locator('input[type="range"]')).toHaveCount(3)
  // The angle parameter reuses the media rotation knob and commits through history.
  const angleInput = properties.locator('input.rotation-input')
  await angleInput.fill('45')
  await angleInput.press('Enter')
  await expect.poll(() => callHarness(page, 'effectParamValue', [fixture.itemId, 'angle'])).toBe(45)
  await callHarness(page, 'undo')
  await expect.poll(() => callHarness(page, 'effectParamValue', [fixture.itemId, 'angle'])).toBe(0)

  // Effect clips must not draw the media transform box or their own action buttons.
  await expect(page.locator('.selection-indicator-container')).toHaveCount(0)
  await expect(page.locator('.custom-effect-clip__actions')).toHaveCount(0)

  // The effect clip reuses the shared timeline clip shell and audio track height.
  await expect(page.locator('.unified-timeline-clip.media-type-effect')).toHaveCount(1)
  const effectContent = page.locator('.unified-timeline-clip.media-type-effect .clip-content')
  await expect(effectContent).toHaveCSS('background-image', /linear-gradient/)
  const effectTrack = page.locator(`.track-content[data-track-id="${fixture.trackId}"]`)
  const audioTrack = page.locator('.track-content[data-track-type="audio"]').first()
  const [effectTrackBox, audioTrackBox] = await Promise.all([
    effectTrack.boundingBox(),
    audioTrack.boundingBox(),
  ])
  expect(effectTrackBox?.height).toBe(audioTrackBox?.height)

  // Resize handles depend on selection, not on whether the effect has compiled.
  await callHarness(page, 'setEffectTimelineStatus', [fixture.itemId, 'loading'])
  await expect(page.locator('.resize-handle-left')).toBeVisible()
  await expect(page.locator('.resize-handle-right')).toBeVisible()

  // Only deletion remains available for an effect.
  await expect(page.getByTitle('Split selected clip at current time position')).toHaveCount(0)
  await expect(page.getByTitle('Delete selected clip')).toHaveCount(1)
})

test('effect edge drags commit once, clamp to a frame, and save only the active interval', async ({
  page,
}) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { itemId } = await callHarness<{ itemId: string }>(page, 'createSelectedEffectItem', [
    'parameter-demo',
    'Resize',
    30,
  ])
  const range = () => callHarness<{ start: number; end: number }>(page, 'effectItemRange', [itemId])
  const drag = async (side: string, delta: number) => {
    const handle = page.locator('.media-type-effect .resize-handle-' + side)
    await handle.hover()
    const box = (await handle.boundingBox())!
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2, { steps: 5 })
    await page.mouse.up()
  }
  expect(await range()).toEqual({ start: 30, end: 120 })
  await drag('right', 70)
  await expect.poll(async () => (await range()).end).toBeGreaterThan(120)
  const extended = await range()
  const clip = page.locator('.unified-timeline-clip.media-type-effect')
  await drag('left', (await clip.boundingBox())!.width + 20)
  await expect.poll(range).toEqual({ start: extended.end - 1, end: extended.end })
  await callHarness(page, 'undo')
  expect(await range()).toEqual(extended)
  await callHarness(page, 'undo')
  expect(await range()).toEqual({ start: 30, end: 120 })
  await callHarness(page, 'redo')
  expect(await callHarness(page, 'saveAndReadEffectRange', [itemId])).toEqual({
    timelineStartTime: 30,
    timelineEndTime: extended.end,
  })
  await page.reload()
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  expect(await range()).toEqual(extended)
})

test('paused preview, out-of-order capture and video export share project frame timing', async ({
  page,
}) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { itemId } = await callHarness<{ itemId: string }>(page, 'createSelectedEffectItem')
  const result = await callHarness<{ preview: unknown[]; capture: unknown[]; video: unknown[] }>(
    page,
    'sampleEffectTiming',
    [itemId],
  )
  const timing = (frame: number) => ({
    frame,
    timelineFrame: frame,
    durationFrames: 90,
    fps: 30,
    time: frame / 30,
    duration: 3,
    progress: frame / 89,
  })
  expect(result.preview).toEqual(expect.arrayContaining([45, 89, 15].map(timing)))
  expect(result.capture).toEqual([45, 15].map(timing))
  expect(result.video).toEqual([0, 15, 30, 45, 60, 75].map(timing))
})

test('parameter demo exposes number, angle, boolean, enum and text controls', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)

  const fixture = await callHarness<{
    itemId: string
    trackId: string
    directoryId: string
  }>(page, 'createSelectedEffectItem', ['parameter-demo', 'Parameter Demo'])

  const properties = page.locator('.custom-effect-properties')
  await expect(properties).toBeVisible()
  await expect(properties.getByText('Parameter Demo').first()).toBeVisible()

  for (const label of ['intensity', 'lutMix', 'patternMix', 'angle', 'invert', 'palette', 'tint']) {
    await expect(properties.getByText(label, { exact: true })).toBeVisible()
  }

  await expect(properties.locator('.rotation-knob')).toHaveCount(1)
  await expect(properties.locator('input[type="range"]')).toHaveCount(3)
  await expect(properties.locator('.n-switch')).toHaveCount(1)
  await expect(properties.locator('.effect-param-select')).toHaveCount(1)
  await expect(properties.locator('.effect-param-text input')).toHaveCount(1)

  await properties.locator('.n-switch').click()
  await expect
    .poll(() => callHarness(page, 'effectParamValue', [fixture.itemId, 'invert']))
    .toBe(true)

  const tintInput = properties.locator('.effect-param-text input')
  await tintInput.fill('#ff8800')
  await tintInput.blur()
  await expect
    .poll(() => callHarness(page, 'effectParamValue', [fixture.itemId, 'tint']))
    .toBe('#ff8800')

  await properties.locator('.effect-param-select .select-trigger').click()
  await page.locator('.select-dropdown .option-item').filter({ hasText: 'Sunset' }).click()
  await expect
    .poll(() => callHarness(page, 'effectParamValue', [fixture.itemId, 'palette']))
    .toBe('sunset')
})

test('right-click duplicate creates a second effect clip with a fresh id', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)

  const fixture = await callHarness<{
    itemId: string
    trackId: string
    directoryId: string
  }>(page, 'createSelectedEffectItem')

  const clip = page.locator(`.unified-timeline-clip[data-timeline-item-id="${fixture.itemId}"]`)
  await clip.click({ button: 'right' })
  await expect(page.getByText('Duplicate Clip', { exact: true })).toBeVisible()
  await page.getByText('Duplicate Clip', { exact: true }).click()

  const effectClips = page.locator('.unified-timeline-clip.media-type-effect')
  await expect(effectClips).toHaveCount(2)
  const ids = await effectClips.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute('data-timeline-item-id')),
  )
  expect(ids).toContain(fixture.itemId)
  expect(new Set(ids).size).toBe(2)
})

test('pastes an independent snapshot on another effect track at the playhead', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { itemId } = await callHarness<{ itemId: string }>(page, 'createSelectedEffectItem', [
    'parameter-demo',
    'Copy',
    30,
  ])
  const target = await callHarness<string>(page, 'addSecondEffectTrack')
  await page.locator('.unified-timeline-clip.media-type-effect').click({ button: 'right' })
  await page.getByText('Copy Effect', { exact: true }).click()
  await callHarness(page, 'changeOriginalEffect', [itemId])
  await page.locator(`.track-controls[data-track-id="${target}"]`).click({ button: 'right' })
  await page.getByText('Paste Effect at Playhead', { exact: true }).click()
  const { selectedId } = await callHarness<{ selectedId: string }>(page, 'selectedEffectState')
  expect(selectedId).not.toBe(itemId)
  expect(await callHarness(page, 'getEffectItemTrackId', [selectedId])).toBe(target)
  expect(await callHarness(page, 'effectItemRange', [selectedId])).toEqual({ start: 0, end: 90 })
  expect(await callHarness(page, 'effectParamValue', [selectedId, 'angle'])).toBe(0)
  await callHarness(page, 'undo')
  expect(await callHarness(page, 'effectItemRange', [selectedId])).toBeNull()
  expect(await callHarness(page, 'effectItemRange', [itemId])).toEqual({ start: 30, end: 60 })
  await callHarness(page, 'undo')
  expect(await callHarness(page, 'effectItemRange', [itemId])).toEqual({ start: 30, end: 120 })
})

test('dragging an effect clip moves it to another effect track', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)

  const fixture = await callHarness<{
    itemId: string
    trackId: string
    directoryId: string
  }>(page, 'createSelectedEffectItem')
  const secondTrackId = await callHarness<string>(page, 'addSecondEffectTrack')

  const clip = page.locator(`.unified-timeline-clip[data-timeline-item-id="${fixture.itemId}"]`)
  const targetTrack = page.locator(`.track-content[data-track-id="${secondTrackId}"]`)
  await expect(clip).toBeVisible()
  await expect(targetTrack).toBeVisible()

  const clipBox = await clip.boundingBox()
  const targetTrackBox = await targetTrack.boundingBox()
  if (!clipBox || !targetTrackBox) throw new Error('Effect clip or target track not visible')

  await clip.dragTo(targetTrack, {
    sourcePosition: { x: clipBox.width / 2, y: clipBox.height / 2 },
    targetPosition: { x: 240, y: targetTrackBox.height / 2 },
  })

  await expect
    .poll(() => callHarness(page, 'getEffectItemTrackId', [fixture.itemId]))
    .toBe(secondTrackId)
  await expect(targetTrack.locator(`[data-timeline-item-id="${fixture.itemId}"]`)).toHaveCount(1)
})

test('effect item cannot move to a non-effect track', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)

  const fixture = await callHarness<{
    itemId: string
    trackId: string
    directoryId: string
  }>(page, 'createSelectedEffectItem')
  const videoTrackId = await callHarness<string>(page, 'addTrack', ['video'])

  const error = await callHarness<string | null>(page, 'tryMoveEffectItem', [
    fixture.itemId,
    videoTrackId,
  ])
  expect(error).toContain('effect')
  await expect
    .poll(() => callHarness(page, 'getEffectItemTrackId', [fixture.itemId]))
    .toBe(fixture.trackId)
})

test('effect track auto-arranges clips from the track context menu', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)

  const fixture = await callHarness<{
    itemId: string
    trackId: string
    directoryId: string
  }>(page, 'createSelectedEffectItem')
  const secondItemId = await callHarness<string>(page, 'createEffectItem', [
    fixture.directoryId,
    fixture.trackId,
    300,
  ])

  const trackControls = page.locator(`.track-controls[data-track-id="${fixture.trackId}"]`)
  await trackControls.click({ button: 'right' })
  await page.getByText('Auto Arrange Clips', { exact: true }).click()

  await expect
    .poll(() => callHarness(page, 'effectItemRange', [fixture.itemId]))
    .toEqual({ start: 0, end: 90 })
  await expect
    .poll(() => callHarness(page, 'effectItemRange', [secondItemId]))
    .toEqual({ start: 90, end: 180 })

  await callHarness(page, 'undo')
  await expect
    .poll(() => callHarness(page, 'effectItemRange', [secondItemId]))
    .toEqual({ start: 300, end: 390 })
})

test('saving alone keeps the preview until the explicit button is clicked', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)

  const fixture = await callHarness<{
    itemId: string
    trackId: string
    directoryId: string
  }>(page, 'createSelectedEffectItem')
  await expect
    .poll(
      async () =>
        (await callHarness<{ effectStatus: string }>(page, 'selectedEffectState')).effectStatus,
    )
    .toBe('ready')

  const secondItemId = await callHarness<string>(page, 'createEffectItem', [
    fixture.directoryId,
    fixture.trackId,
    100,
  ])

  // 选中素材库里的效果包文件夹，按钮应出现在目录属性区。
  await callHarness(page, 'selectLibraryDirectory', [fixture.directoryId])
  const directoryProperties = page.locator('.custom-effect-directory-properties')
  await expect(directoryProperties).toBeVisible()

  const original = await callHarness<string | null>(page, 'compiledEffectFile', [
    fixture.itemId,
    'main.js',
  ])
  expect(original).toBeTruthy()
  const edited = `${original}\n// edited for explicit recompile\n`
  await callHarness(page, 'saveEffectTextFile', [fixture.directoryId, 'main.js', edited])

  // Even after the old 250ms version window, the running instance keeps the old source.
  await page.waitForTimeout(400)
  expect(await callHarness(page, 'compiledEffectFile', [fixture.itemId, 'main.js'])).toBe(original)
  expect(await callHarness(page, 'compiledEffectFile', [secondItemId, 'main.js'])).toBeNull()

  const recompileButton = directoryProperties.getByRole('button', {
    name: 'Recompile Effect Package',
  })
  await expect(recompileButton).toBeEnabled()
  await recompileButton.click()

  await expect
    .poll(() => callHarness(page, 'compiledEffectFile', [fixture.itemId, 'main.js']))
    .toContain('// edited for explicit recompile')
  // The package-level action also compiles the other clip sharing this directory.
  await expect
    .poll(() => callHarness(page, 'compiledEffectFile', [secondItemId, 'main.js']))
    .toContain('// edited for explicit recompile')
})

test('reports shader errors when recompiling a clip outside the playhead', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)

  const { directoryId, itemId } = await callHarness<{ directoryId: string; itemId: string }>(
    page,
    'createSelectedEffectItem',
    ['parameter-demo', 'Shader validation', 180],
  )
  const fragmentPath = 'shaders/effect.frag'
  expect(await callHarness(page, 'compiledEffectFile', [itemId, fragmentPath])).toBeNull()

  await callHarness(page, 'selectLibraryDirectory', [directoryId])
  const directoryProperties = page.locator('.custom-effect-directory-properties')
  const recompileButton = directoryProperties.getByRole('button', {
    name: 'Recompile Effect Package',
  })
  const error = directoryProperties.locator('.error-text')

  await callHarness(page, 'saveEffectTextFile', [
    directoryId,
    fragmentPath,
    '#version 300 es\nvoid main( {',
  ])
  await recompileButton.click()
  await expect(error).toContainText('Shader 编译失败 (shaders/effect.frag)')

  // A valid fragment shader with a varying that does not match the preset's vertex shader.
  await callHarness(page, 'saveEffectTextFile', [
    directoryId,
    fragmentPath,
    `#version 300 es
precision highp float;
in vec3 v_uv;
out vec4 color;
void main() { color = vec4(v_uv, 1.0); }`,
  ])
  await recompileButton.click()
  await expect(error).toContainText(
    'Program 链接失败 (shaders/fullscreen.vert / shaders/effect.frag)',
  )

  await callHarness(page, 'saveEffectTextFile', [
    directoryId,
    fragmentPath,
    `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 color;
void main() { color = vec4(v_uv, 0.0, 1.0); }`,
  ])
  await recompileButton.click()
  await expect(directoryProperties.getByText('Recompiled 1 clips.')).toBeVisible()
})

test('blocks affected captures and video export when an effect fails to compile', async ({
  page,
}) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)

  const { itemId, directoryId, trackId } = await callHarness<{
    itemId: string
    directoryId: string
    trackId: string
  }>(page, 'createSelectedEffectItem', ['parameter-demo', 'Broken shader', 180])
  const otherItemId = await callHarness<string>(page, 'createEffectItem', [
    directoryId,
    trackId,
    300,
  ])
  const fragmentPath = 'shaders/effect.frag'
  await callHarness(page, 'saveEffectTextFile', [directoryId, fragmentPath, 'invalid GLSL'])

  // Frame 0 misses both intervals. A capture at 180 must compile the shared package.
  expect(await callHarness(page, 'checkEffectOutput', ['capture', 0])).toMatchObject({ ok: true })
  for (const operation of ['capture', 'captureMany', 'export']) {
    expect(await callHarness(page, 'checkEffectOutput', [operation, 180])).toEqual({
      ok: false,
      failures: [itemId, otherItemId].map((id) => ({
        itemId: id,
        directoryId,
        message: expect.stringContaining(`Shader 编译失败 (${fragmentPath})`),
      })),
    })
  }
  expect(await callHarness(page, 'compiledEffectFile', [itemId, fragmentPath])).toBeNull()

  const fixed = `#version 300 es
precision highp float;
out vec4 color;
void main() { color = vec4(1.0); }`
  await callHarness(page, 'saveEffectTextFile', [directoryId, fragmentPath, fixed])
  for (const operation of ['capture', 'captureMany']) {
    expect(await callHarness(page, 'checkEffectOutput', [operation, 180])).toEqual({
      ok: true,
      rebuilt: true,
    })
  }
  for (const id of [itemId, otherItemId]) {
    expect(await callHarness(page, 'compiledEffectFile', [id, fragmentPath])).toBe(fixed)
  }

  const edited = fixed.replace('vec4(1.0)', 'vec4(0.0, 1.0, 0.0, 1.0)')
  await callHarness(page, 'saveEffectTextFile', [directoryId, fragmentPath, edited])
  expect(await callHarness(page, 'compiledEffectFile', [itemId, fragmentPath])).toBe(fixed)
  expect(await callHarness(page, 'checkEffectOutput', ['export'])).toEqual({
    ok: true,
    rebuilt: true,
  })
  for (const id of [itemId, otherItemId]) {
    expect(await callHarness(page, 'compiledEffectFile', [id, fragmentPath])).toBe(edited)
  }
})

test('imports a PNG into an effect package and assembles its bytes', async ({ page }) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)

  const fixture = await callHarness<{ directoryId: string }>(page, 'createSelectedEffectItem')
  const result = await callHarness<{
    mediaId: string
    mediaType: string
    packageBytes: number
  }>(page, 'importImageIntoEffectPackage', [fixture.directoryId])

  expect(result.mediaId).toBeTruthy()
  expect(result.mediaType).toBe('image')
  expect(result.packageBytes).toBeGreaterThan(0)
})

test('transition preset renders texture slots and writes the slot value through history', async ({
  page,
}) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)

  const fixture = await callHarness<{
    itemId: string
    trackId: string
    directoryId: string
  }>(page, 'createSelectedEffectItem', ['crossfade-transition', 'Crossfade Transition'])

  const properties = page.locator('.custom-effect-properties')
  await expect(properties).toBeVisible()
  await expect(properties.getByText('起始画面')).toBeVisible()
  await expect(properties.getByText('结束画面')).toBeVisible()
  await expect(properties.locator('.effect-slot-dropzone')).toHaveCount(2)
  // 只支持从时间轴拖入片段，没有"选择片段"这类点选入口。
  await expect(properties.getByText('Drop a video or image clip')).toHaveCount(2)
  await expect(properties.locator('.effect-slot-action')).toHaveCount(0)

  // 槽位写入走 SetCustomEffectParamsCommand，可撤销回未绑定。
  const written = await callHarness<string>(page, 'setEffectSlotParam', [
    fixture.itemId,
    'from',
    'clip_slot_probe',
  ])
  expect(written).toBe('clip_slot_probe')
  // 失效绑定（这里指向一个不存在的片段）保持引用并显示失效态，只提供清除。
  await expect(properties.getByText('Source clip is missing')).toBeVisible()
  await expect(properties.locator('.effect-slot-action')).toHaveCount(1)

  await callHarness(page, 'undo')
  await expect.poll(() => callHarness(page, 'effectParamValue', [fixture.itemId, 'from'])).toBe('')
  await expect(properties.getByText('Drop a video or image clip')).toHaveCount(2)
})

test('subject spotlight binds a video without takeover and survives save, capture and scaled export', async ({
  page,
}) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const id = await callHarness<string>(page, 'createSpotlightFixture')
  const field = page.locator('.custom-effect-properties .subject-track')
  const drop = field.locator('.dropzone')
  const binding = () => callHarness(page, 'effectParamValue', [id, 'target'])
  await drop.scrollIntoViewIfNeeded()
  await page.locator('[data-timeline-item-id="tracking"]').dragTo(drop)
  await expect(drop).toContainText('red.webm')
  expect(await binding()).toEqual({ positionSmoothing: 60, sizeSmoothing: 70, clipId: 'tracking' })
  await expect(field.getByRole('slider')).toHaveCount(2)
  await expect(field.getByRole('slider').first()).toBeDisabled()
  await field.locator('.n-select').click()
  await page.locator('.n-base-select-option').filter({ hasText: 'Runner' }).click()
  const original = {
    positionSmoothing: 60,
    sizeSmoothing: 70,
    clipId: 'tracking',
    subjectTrackId: 'runner',
  }
  await expect.poll(binding).toEqual(original)
  const position = field.getByRole('slider', { name: 'Position smoothing' })
  const size = field.getByRole('slider', { name: 'Size smoothing' })
  await expect(size).toBeEnabled()
  await expect(field.getByRole('checkbox')).toHaveCount(0)
  await position.hover()
  const rect = (await position.boundingBox())!
  const drag = async () => {
    await page.mouse.move(rect.x + 0.6 * rect.width, rect.y + rect.height / 2)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width, rect.y + rect.height / 2, { steps: 6 })
  }
  await drag()
  await expect(position).toHaveValue('100')
  expect(await binding()).toEqual(original)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(position).toHaveValue('60')
  expect(await binding()).toEqual(original)
  await drag()
  await page.mouse.up()
  await expect.poll(binding).toMatchObject({ positionSmoothing: 100 })
  await callHarness(page, 'undo')
  await expect.poll(binding).toEqual(original)
  await size.press('Home')
  const bound = { ...original, positionSmoothing: 60, sizeSmoothing: 0 }
  await expect.poll(binding).toEqual(bound)
  await expect(field).toContainText('Needs review')
  await field.locator('.remove').click()
  expect(await binding()).toBeUndefined()
  await callHarness(page, 'undo')
  expect(await binding()).toEqual(bound)
  await callHarness(page, 'saveAndReadEffectRange', [id])
  await page.reload()
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  expect(await binding()).toEqual(bound)
  for (const exportMp4 of [false, true]) {
    expect(await callHarness(page, 'spotlightPixels', [exportMp4])).toEqual([
      [true, false, false],
      [false, false, true],
      [true, true, true],
      [true, true, true],
    ])
  }
  expect(await callHarness(page, 'spotlightNeighbourPixels', [id])).toEqual([
    [true, true, true],
    [true, true, true],
    [true, false, false],
    [true, true, true],
  ])
})

test('isolates an unsupported manifest and stops affected captures and exports on JS frame errors', async ({
  page,
}) => {
  await openWorkspace(page)
  await callHarness(page, 'createEffectProject')
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  const { itemId, directoryId } = await callHarness<{ itemId: string; directoryId: string }>(
    page,
    'createSelectedEffectItem',
    ['blank', 'JS effect', 0],
  )
  await expect
    .poll(() => callHarness(page, 'compiledEffectFile', [itemId, 'main.js']))
    .toContain('export function setup()')
  const config = await callHarness<string>(page, 'compiledEffectFile', [itemId, 'config.json'])
  expect(JSON.parse(config)).toEqual({
    schemaVersion: 3,
    entry: 'main.js',
    files: ['main.js', 'shaders/fullscreen.vert', 'shaders/effect.frag'],
  })

  await callHarness(page, 'saveEffectTextFile', [
    directoryId,
    'config.json',
    JSON.stringify({ ...JSON.parse(config), schemaVersion: 2 }),
  ])
  await callHarness(page, 'saveAndReadEffectRange', [itemId])
  await page.reload()
  await expect.poll(() => callHarness(page, 'projectReady')).toBe(true)
  await expect
    .poll(() => callHarness(page, 'effectItemStatus', [itemId]))
    .toMatchObject({
      status: 'error',
      error: expect.stringContaining('schemaVersion 必须为 3（检测到 2）'),
    })
  expect(await callHarness(page, 'checkEffectOutput', ['capture'])).toMatchObject({
    ok: false,
    failures: [{ itemId, message: expect.stringContaining('schemaVersion 必须为 3（检测到 2）') }],
  })
  expect(await callHarness(page, 'compiledEffectFile', [itemId, 'main.js'])).toBeNull()
  await callHarness(page, 'saveEffectTextFile', [directoryId, 'config.json', config])
  await callHarness(page, 'saveEffectTextFile', [
    directoryId,
    'main.js',
    'export function setup(){rg.outputTarget()}\nexport function render(){throw Error("bad frame")}',
  ])
  for (const operation of ['capture', 'export']) {
    await expect(callHarness(page, 'checkEffectOutput', [operation])).rejects.toThrow(
      /main\.js:2:.*bad frame/,
    )
  }
  await callHarness(page, 'saveEffectTextFile', [
    directoryId,
    'main.js',
    'export function setup(){rg.outputTarget().clear([0,1,0,1])}\nexport function render(){}',
  ])
  expect(await callHarness(page, 'checkEffectOutput', ['capture'])).toMatchObject({ ok: true })
})
