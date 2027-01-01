import { test, expect, type Page } from '@playwright/test'
import type * as Harness from './linkedMediaHarness'

type Method = keyof typeof Harness
async function call<M extends Method>(
  page: Page,
  method: M,
  ...args: Parameters<(typeof Harness)[M]>
): Promise<Awaited<ReturnType<(typeof Harness)[M]>>> {
  return page.evaluate(
    async ({ method, args }) => {
      const entry = '/test/browser/linkedMediaHarness.ts'
      const harness = await import(/* @vite-ignore */ entry)
      return harness[method](...args)
    },
    { method, args },
  )
}

async function project(page: Page) {
  await page.goto('/')
  await expect(page.locator('.workspace-name')).toHaveText('automation')
  const projectId = await call(page, 'createProject')
  await expect.poll(() => call(page, 'projectReady')).toBe(true)
  await expect(page.locator('.loading-overlay')).toBeHidden()
  return projectId
}

async function pick(page: Page, label: string, importLabel = 'Import') {
  const library = page.locator('.media-grid__scroll-viewport')
  await expect(library).toBeVisible()
  const bounds = (await library.boundingBox())!
  await library.click({ button: 'right', position: { x: 12, y: Math.floor(bounds.height) - 20 } })
  await page.getByText(importLabel, { exact: true }).hover()
  await page.getByText(label, { exact: true }).click()
}

async function importFolder(page: Page, path: string) {
  await call(page, 'chooseDirectory', path)
  await pick(page, 'Import Folder')
}

async function importFiles(page: Page, paths: string[]) {
  await call(page, 'chooseFiles', paths)
  await pick(page, 'Import Files')
}

async function openProject(page: Page, id: string) {
  await page.goto(`/editor/${id}`)
  await expect.poll(() => call(page, 'projectReady')).toBe(true)
  await expect(page.locator('.loading-overlay')).toBeHidden()
}

function observeAnalysis(page: Page) {
  const activity: string[] = []
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (
      /^\/api\/(?:media\/indexing|ai\/tasks|providers\/dashscope\/uploads\/policy)|\/models\/|\.(?:onnx|ort)$|\/wasm\/(?:onnxruntime|mediapipe)\//.test(
        pathname,
      )
    )
      activity.push(pathname)
  })
  page.on('worker', (worker) => {
    if (
      /\/agent\/ptc\/|beatThis|musicAnalysis|transnetv2|mediapipe|inference\.worker|tracking\.worker/i.test(
        worker.url(),
      )
    )
      activity.push(worker.url())
  })
  return activity
}

test('edits, plays and reopens a marked clip without Agent or analysis services', async ({
  page,
}, testInfo) => {
  const activity = observeAnalysis(page)
  const id = await project(page)
  await call(page, 'seedMedia', 'ordinary.webm', 'green-tone')
  await importFiles(page, ['ordinary.webm'])
  await expect.poll(() => call(page, 'getMedia')).toMatchObject([{ status: 'ready' }])
  const [media] = await call(page, 'getMedia')
  expect(await call(page, 'lookupAsset', '/ordinary.webm')).toBe(media.id)
  await call(page, 'attachTrimmedClip', media.id, 32, 53)
  const { split, restored } = await call(page, 'editWithMarkers')
  expect(split).toEqual([[2], [10, 16]])
  expect(restored).toEqual([[2, 10, 16]])
  await openProject(page, id)
  expect(await call(page, 'markerState')).toEqual(split)
  await expect(page.locator('.timeline-markers-container > *')).toHaveCount(3)
  await expect(page.locator('.agent-icon')).toHaveCount(0)
  await expect(page.locator('.video-preview-engine .right-panel')).toBeHidden()
  const menu = page.locator('.mx-context-menu')
  await page.locator('input.zoom-slider').fill('100')
  await page.locator('.unified-timeline-clip').first().click({ button: 'right' })
  await expect(menu.getByText('Clear Manual Markers', { exact: true })).toBeVisible()
  await expect(menu).not.toContainText(/Scene Detection|Beat Marks|Music Structure/)
  await page.screenshot({ path: testInfo.outputPath('manual-marker-menu.png') })
  await menu.getByText('Show in Media Library', { exact: true }).click()
  await page.locator(`[data-library-asset-id="${media.id}"]`).click({ button: 'right' })
  await expect(menu.getByText('Rename', { exact: true })).toBeVisible()
  await expect(menu).not.toContainText(/Start Indexing|Music Structure/)
  await page.keyboard.press('Escape')
  await call(page, 'playback', 'play')
  await expect.poll(() => call(page, 'playback', 'position')).toBeGreaterThan(1)
  await call(page, 'playback', 'pause')
  const output = await call(page, 'exportAndInspect')
  expect(output.hasSound).toBe(true)
  expect(output.pixel[1]).toBeGreaterThan(200)
  expect(activity).toEqual([])
})

test('imports mixed files, links only media and keeps project copies after source deletion', async ({
  page,
}) => {
  const id = await project(page)
  await call(page, 'seedMedia', 'take.webm')
  const font = await call(page, 'seedDependency', 'title.otf')
  const lut = await call(page, 'seedDependency', 'look.cube')
  await call(page, 'seedMedia', 'draft.js', 'invalid')
  await call(page, 'seedMedia', 'broken.cube', 'invalid')
  await importFiles(page, ['take.webm', 'title.otf', 'look.cube', 'draft.js', 'broken.cube'])
  await expect(
    page.getByText('Imported 3 · Failed 0 · Not started 0 · Skipped 1', { exact: false }),
  ).toBeVisible()
  await expect(
    page.getByText('draft.js — This file format is not supported for manual import.', {
      exact: false,
    }),
  ).toBeVisible()
  await expect(
    page.getByText('broken.cube — Invalid file or mismatched extension.', { exact: false }),
  ).toBeVisible()
  expect(await call(page, 'getBindingIds')).toHaveLength(1)
  const [media] = await call(page, 'getMedia')
  expect(media.source.type).toBe('linked-file')
  expect(await call(page, 'mediaFolderEntries')).not.toContain(media.id + '.webm')
  await call(page, 'deleteFixture', 'title.otf')
  await call(page, 'deleteFixture', 'look.cube')
  await openProject(page, id)
  expect(await call(page, 'assetNames')).toEqual(['look.cube', 'take.webm', 'title.otf'])
  expect(await call(page, 'managedDigest', 'title.otf')).toBe(font)
  expect(await call(page, 'managedDigest', 'look.cube')).toBe(lut)
})

test('applies the same rules to dropped files and folders, skipping empty or protected trees', async ({
  page,
}) => {
  await project(page)
  await call(page, 'seedMedia', 'shots/ok/take.webm')
  await call(page, 'seedMedia', 'shots/.git/private.webm')
  await call(page, 'seedMedia', 'shots/bad/fake.png', 'invalid')
  await call(page, 'seedMedia', 'notes.txt', 'invalid')
  await call(page, 'seedDependency', 'shots/unused/skip.cube')
  const lut = await call(page, 'seedDependency', 'manual.cube')
  await call(page, 'dropEntries', ['manual.cube', 'notes.txt'], ['shots'])
  await expect(
    page.getByText('Imported 2 · Failed 0 · Not started 0 · Skipped 2', { exact: false }),
  ).toBeVisible()
  await expect(
    page.getByText(
      'shots/unused/skip.cube — Folder imports only include video, audio, and images.',
      { exact: false },
    ),
  ).toBeVisible()
  expect(await call(page, 'assetNames')).toEqual(['manual.cube', 'take.webm'])
  expect(await call(page, 'managedDigest', 'manual.cube')).toBe(lut)
  expect(await call(page, 'getMedia')).toMatchObject([
    { directory: 'ok', source: { handleKind: 'directory' } },
  ])
  await page.getByRole('button', { name: 'Confirm', exact: true }).click()
  await page
    .locator('.directory-item', { hasText: 'shots' })
    .locator('.item-draggable-area')
    .dblclick()
  await expect(page.locator('.media-grid .directory-item')).toHaveCount(1)
})

test('opens the folder and custom effect dialogs from the New submenu', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('preferred-language', 'zh-CN'))
  await project(page)
  const library = page.locator('.media-grid__scroll-viewport')
  const menu = page.locator('.mx-context-menu')
  for (const [label, input] of [
    ['新建文件夹', '#folder-name'],
    ['新建自定义效果', '#custom-effect-name'],
  ] as const) {
    await library.click({ button: 'right' })
    const action = menu.getByText(label, { exact: true })
    await expect(action).toBeHidden()
    await menu.getByText('新建', { exact: true }).hover()
    await expect(action).toBeVisible()
    if (label === '新建文件夹') {
      await page.screenshot({
        path: testInfo.outputPath('library-new-menu.png'),
        animations: 'disabled',
      })
    }
    await action.click()
    await expect(page.getByRole('heading', { name: label })).toBeVisible()
    await expect(page.locator(input)).toBeVisible()
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await expect(page.locator(input)).toBeHidden()
  }
})

test('keeps the import menu concise and stores pasted images without external handles', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('preferred-language', 'zh-CN'))
  await project(page)
  const digest = await call(page, 'setClipboardImage')
  const library = page.locator('.media-grid__scroll-viewport')
  await library.click({ button: 'right' })
  await page.getByText('导入', { exact: true }).hover()
  await expect(page.getByText('导入文件', { exact: true })).toBeVisible()
  await expect(page.getByText('导入目录', { exact: true })).toBeVisible()
  await expect(page.getByText(/^引入(文件|目录)$/)).toHaveCount(0)
  await page.screenshot({
    path: testInfo.outputPath('library-import-menu.png'),
    animations: 'disabled',
  })
  await page.getByText('粘贴导入图片', { exact: true }).click()
  await expect
    .poll(() => call(page, 'getMedia'))
    .toMatchObject([{ source: { type: 'user-selected' }, status: 'ready' }])
  const [name] = await call(page, 'assetNames')
  expect(await call(page, 'managedDigest', name)).toBe(digest)
  expect(await call(page, 'getBindingIds')).toEqual([])
})

test('keeps the clip and reauthorizes a persisted directory after closing the editor', async ({
  page,
  context,
}, testInfo) => {
  const id = await project(page)
  const a = await call(page, 'seedMedia', 'shoot/card-a/take.webm', 'red')
  const b = await call(page, 'seedMedia', 'shoot/card-b/take.webm', 'green-tone')
  await importFolder(page, 'shoot')
  await expect.poll(async () => (await call(page, 'getMedia')).length).toBe(2)
  const assets = await call(page, 'getMedia')
  const first = assets.find((item) => item.directory === 'card-a')!
  const second = assets.find((item) => item.directory === 'card-b')!
  expect(first.source).toMatchObject({
    handleKind: 'directory',
    contentSha256: a,
    relativePath: 'card-a/take.webm',
  })
  expect(second.source).toMatchObject({
    handleKind: 'directory',
    contentSha256: b,
    relativePath: 'card-b/take.webm',
  })
  expect(assets.every((item) => item.thumbnail)).toBe(true)
  expect(await call(page, 'mediaFolderEntries')).toEqual(
    [`${first.id}.meta`, `${second.id}.meta`].sort(),
  )
  expect(await call(page, 'getBindingIds')).toHaveLength(1)
  await call(page, 'renameAndMove', second.id, 'Trimmed take.webm')
  const originalClip = (await call(page, 'attachTrimmedClip', second.id))!
  await call(page, 'removeMedia', first.id)
  expect(await call(page, 'readMedia', second.id)).toBe(b)
  const other = await call(page, 'createOtherLinkedProject', 'shoot')
  await page.close()

  const reopened = await context.newPage()
  await reopened.addInitScript(() => {
    const counts = { query: 0, request: 0 }
    Object.assign(window, { linkedPermissionCounts: counts })
    let granted = false
    const query = FileSystemHandle.prototype.queryPermission
    const request = FileSystemHandle.prototype.requestPermission
    FileSystemHandle.prototype.queryPermission = async function (options) {
      if (this.name !== 'shoot') return query.call(this, options)
      if (options?.mode !== 'read') throw new Error('Expected read permission query')
      counts.query++
      return granted ? 'granted' : 'prompt'
    }
    FileSystemHandle.prototype.requestPermission = async function (options) {
      if (this.name !== 'shoot') return request.call(this, options)
      if (options?.mode !== 'read' || !navigator.userActivation.isActive)
        throw new Error('Expected user-triggered read permission request')
      counts.request++
      granted = true
      return 'granted'
    }
  })
  await openProject(reopened, id)
  const counts = () =>
    reopened.evaluate(
      () =>
        (window as unknown as { linkedPermissionCounts: { query: number; request: number } })
          .linkedPermissionCounts,
    )
  expect(await counts()).toEqual({ query: 1, request: 0 })
  expect(await call(reopened, 'getMedia')).toMatchObject([
    {
      id: second.id,
      name: 'Trimmed take.webm',
      directory: 'root',
      status: 'missing',
      issue: 'permission',
    },
  ])
  expect(await call(reopened, 'getClip')).toMatchObject({
    mediaId: second.id,
    timeRange: originalClip.timeRange,
  })
  await reopened.screenshot({ path: testInfo.outputPath('linked-media-permission.png') })
  await expect(
    reopened.locator('.thumbnail-placeholder[title="Permission required"]'),
  ).toBeVisible()
  await reopened.getByRole('button', { name: 'Reauthorize' }).click()
  await expect.poll(() => call(reopened, 'getClip')).toEqual(originalClip)
  expect(await counts()).toEqual({ query: 2, request: 1 })
  const output = await call(reopened, 'exportAndInspect')
  expect(output.duration).toBeCloseTo(0.7, 1)
  expect(output.pixel[1]).toBeGreaterThan(200)
  expect(output.pixel[0]).toBeLessThan(60)
  expect(output.pixel[2]).toBeLessThan(60)
  expect(output.hasSound).toBe(true)
  await call(reopened, 'removeMedia', second.id)
  expect(await call(reopened, 'getBindingIds')).toEqual([])
  expect(await call(reopened, 'getBindingIds', other)).toHaveLength(1)
  expect(await call(reopened, 'originalDigest', 'shoot/card-a/take.webm')).toBe(a)
  expect(await call(reopened, 'originalDigest', 'shoot/card-b/take.webm')).toBe(b)
})

test('detects changed originals and saves the latest binding after a queued relink', async ({
  page,
}) => {
  const activity = observeAnalysis(page)
  const id = await project(page)
  const a = await call(page, 'seedMedia', 'a.webm')
  await call(page, 'seedMedia', 'b.webm')
  await importFiles(page, ['a.webm', 'b.webm'])
  await expect.poll(() => call(page, 'getBindingIds')).toHaveLength(2)
  await expect.poll(() => call(page, 'getMedia')).toHaveLength(2)
  const [first, second] = await call(page, 'getMedia')
  expect(first.source).toMatchObject({ handleKind: 'file', type: 'linked-file' })
  const clip = await call(page, 'attachTrimmedClip', first.id, 3, 19)
  await call(page, 'changeMedia', first.name, true)
  await call(page, 'changeMedia', second.name, false)
  await openProject(page, id)
  expect((await call(page, 'getMedia')).find((item) => item.id === second.id)).toMatchObject({
    status: 'missing',
    issue: 'changed',
  })
  expect((await call(page, 'getMedia')).find((item) => item.id === first.id)?.issue).toBeUndefined()
  await expect(call(page, 'readMedia', first.id)).rejects.toThrow('原件已变化')
  await page.locator('.status-bar').getByRole('button', { name: 'Export', exact: true }).click()
  await page.locator('.modal-footer').getByRole('button', { name: 'Export', exact: true }).click()
  await expect(
    page.getByText('The following linked media could not be exported', { exact: false }),
  ).toBeVisible()
  await expect(page.getByText(`${first.name} — Original changed`, { exact: false })).toBeVisible()
  await call(page, 'seedMedia', 'renamed-original.webm')
  await call(page, 'chooseFiles', ['renamed-original.webm'])
  await call(page, 'holdMetadataWrite')
  const relinking = call(page, 'relink', first.id, 'file')
  await expect.poll(() => call(page, 'waitingForMetadataWrite')).toBe(true)
  const saving = call(page, 'saveMediaMetaAndReleaseWrite', first.id)
  expect(await relinking).toEqual([{ name: first.name }])
  expect(await saving).toBe(true)
  await openProject(page, id)
  expect(await call(page, 'readMedia', first.id)).toBe(a)
  await expect.poll(() => call(page, 'getClip')).toEqual(clip)
  expect(activity).toEqual([])
})

test('allocates unique names for concurrent links with the same source name', async ({ page }) => {
  await project(page)
  await call(page, 'seedMedia', 'same.webm')
  await importFiles(page, ['same.webm', 'same.webm'])

  await expect.poll(() => call(page, 'getMedia')).toHaveLength(2)
  expect((await call(page, 'getMedia')).map((item) => item.name).sort()).toEqual([
    'same (2).webm',
    'same.webm',
  ])
})

test('keeps only media when a directory is picked again and resolves folder collisions', async ({
  page,
}) => {
  await project(page)
  await call(page, 'seedMedia', 'shots/take.webm')
  await call(page, 'seedDependency', 'shots/grade.cube')
  for (let attempt = 0; attempt < 2; attempt++) {
    await importFolder(page, 'shots')
    await expect(
      page.getByText('Imported 1 · Failed 0 · Not started 0 · Skipped 1', { exact: false }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Confirm', exact: true }).click()
  }
  expect(await call(page, 'assetNames')).toEqual(['take.webm', 'take.webm'])
  expect((await call(page, 'getMedia')).map((item) => item.directory).sort()).toEqual([
    'shots',
    'shots (2)',
  ])
})

test('relinks matching items under a new root and reports missing and changed items separately', async ({
  page,
}) => {
  const projectId = await project(page)
  await call(page, 'seedMedia', 'shoot/one.webm')
  await call(page, 'seedMedia', 'shoot/two.webm')
  await call(page, 'seedMedia', 'shoot/three.webm')
  await importFolder(page, 'shoot')
  await expect.poll(() => call(page, 'getMedia')).toHaveLength(3)
  const assets = await call(page, 'getMedia')
  const one = assets.find((item) => item.name === 'one.webm')!
  const two = assets.find((item) => item.name === 'two.webm')!
  const clip = await call(page, 'attachTrimmedClip', one.id, 2, 16)
  await call(page, 'clearBindings')
  await openProject(page, projectId)
  expect((await call(page, 'getMedia')).every(({ issue }) => issue === 'unbound')).toBe(true)
  const digest = await call(page, 'seedMedia', 'new-shoot/one.webm')
  await call(page, 'seedMedia', 'new-shoot/three.webm')
  await call(page, 'changeMedia', 'new-shoot/three.webm', true)
  await call(page, 'chooseDirectory', 'new-shoot')
  await page
    .locator('.directory-item', { hasText: 'shoot' })
    .locator('.item-draggable-area')
    .dblclick()
  await page.locator('.linked-media-status').filter({ hasText: 'Relink required' }).first().click()
  await expect(page.getByText('Recovered 1 asset, 2 failed', { exact: true })).toBeVisible()
  await expect(page.getByText('two.webm — Original missing', { exact: false })).toBeVisible()
  await expect(page.getByText('three.webm — Original changed', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Confirm', exact: true }).click()
  expect(await call(page, 'getClip')).toEqual(clip)
  expect(await call(page, 'readMedia', one.id)).toBe(digest)
  expect(await call(page, 'getBindingIds')).toHaveLength(1)
  await call(page, 'seedMedia', 'two-renamed.webm')
  await call(page, 'chooseFiles', ['two-renamed.webm'])
  expect(await call(page, 'relink', two.id, 'file')).toEqual([{ name: 'two.webm' }])
  await call(page, 'removeMedia', two.id)
  expect(await call(page, 'readMedia', one.id)).toBe(digest)
})

test('rejects managed entries by handle and skips the protected subtree during enumeration', async ({
  page,
}) => {
  await project(page)
  await call(page, 'seedMedia', 'disk/workspace/projects/another-project/media/copy.webm')
  const original = await call(page, 'seedMedia', 'disk/projects/original.webm')
  await call(page, 'protectWorkspaceProjects', 'disk/workspace')
  await importFiles(page, ['disk/workspace/projects/another-project/media/copy.webm'])
  await expect(
    page.getByText('Skipped a protected item or an item in managed project storage.', {
      exact: false,
    }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Confirm', exact: true }).click()
  await importFolder(page, 'disk/workspace/projects/another-project')
  await expect(
    page.getByText('Skipped a protected item or an item in managed project storage.', {
      exact: false,
    }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Confirm', exact: true }).click()
  await importFolder(page, 'disk')
  await expect.poll(() => call(page, 'getMedia')).toMatchObject([{ name: 'original.webm' }])
  expect(await call(page, 'originalDigest', 'disk/projects/original.webm')).toBe(original)
})

test('does not publish an IndexedDB request that is rolled back after success', async ({
  page,
}) => {
  await project(page)
  await call(page, 'seedMedia', 'shot.webm')
  await call(page, 'abortBindingCommit')
  await importFiles(page, ['shot.webm'])
  await expect(page.getByText('Imported 0 · Failed 1', { exact: false })).toBeVisible()
  await expect(
    page.getByText('shot.webm — Could not import this file.', { exact: false }),
  ).toBeVisible()
  expect(await call(page, 'getMedia')).toEqual([])
  expect(await call(page, 'getBindingIds')).toEqual([])
  expect(await call(page, 'mediaFolderEntries')).toEqual([])
})

test('cleans up a failed initial meta write and localizes import details in Chinese', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('preferred-language', 'zh-CN'))
  await project(page)
  await call(page, 'seedMedia', 'shot.webm')
  await call(page, 'seedMedia', 'unsupported.txt', 'invalid')
  await call(page, 'failMetadataWrite')
  await call(page, 'chooseFiles', ['shot.webm', 'unsupported.txt'])
  await pick(page, '导入文件', '导入')
  await expect(page.getByText('成功 0 · 失败 1', { exact: false })).toBeVisible()
  await expect(page.getByText('shot.webm — 无法导入此文件。', { exact: false })).toBeVisible()
  await expect(
    page.getByText('unsupported.txt — 不支持手动导入此文件格式。', { exact: false }),
  ).toBeVisible()
  expect(await call(page, 'getMedia')).toEqual([])
  expect(await call(page, 'getBindingIds')).toEqual([])
  expect(await call(page, 'mediaFolderEntries')).toEqual([])
})

test('collects an orphaned binding on reopen after closing the page during the first metadata write', async ({
  page,
  context,
}) => {
  const id = await project(page)
  await call(page, 'seedMedia', 'good.webm')
  await call(page, 'seedMedia', 'interrupted.webm')
  await importFiles(page, ['good.webm'])
  await expect.poll(() => call(page, 'getMedia')).toHaveLength(1)
  const [good] = await call(page, 'getMedia')
  await call(page, 'holdMetadataWrite')
  await importFiles(page, ['interrupted.webm'])
  await expect.poll(() => call(page, 'waitingForMetadataWrite')).toBe(true)
  expect(await call(page, 'getBindingIds')).toHaveLength(2)
  await page.close()
  const reopened = await context.newPage()
  await openProject(reopened, id)
  expect(await call(reopened, 'getMedia')).toMatchObject([{ id: good.id }])
  expect(await call(reopened, 'getBindingIds')).toHaveLength(1)
  expect(await call(reopened, 'readMedia', good.id)).toBe(
    await call(reopened, 'originalDigest', 'good.webm'),
  )
})

test('lets only the two admitted files finish on cancel and refuses writes after project removal', async ({
  page,
}, testInfo) => {
  const id = await project(page)
  const library = page.locator('.media-grid')
  await expect(library.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0)
  const paths = ['a.webm', 'b.webm', 'c.webm', 'd.webm']
  for (const path of paths) await call(page, 'seedMedia', path)
  await call(page, 'holdMetadataWrite')
  await importFiles(page, paths)
  await expect.poll(() => call(page, 'waitingForMetadataWrite')).toBe(true)
  const progress = page.getByRole('dialog', { name: 'Importing Assets', exact: true })
  await expect(progress.getByText('Processed 0 / 4', { exact: true })).toBeVisible()
  await expect(progress.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0')
  await expect(library.getByRole('dialog', { name: 'Importing Assets', exact: true })).toHaveCount(
    0,
  )
  await progress.screenshot({ path: testInfo.outputPath('linked-media-progress.png') })
  const cancel = progress.getByRole('button', { name: 'Cancel', exact: true })
  await cancel.click()
  await expect(cancel).toBeDisabled()
  await expect(progress.getByText('Finishing files already started…')).toBeVisible()
  await call(page, 'releaseMetadataWrite')
  await expect(progress).toBeHidden()
  await expect.poll(() => call(page, 'getMedia')).toHaveLength(2)
  await expect(
    page.getByText('Imported 2 · Failed 0 · Not started 2', { exact: false }),
  ).toBeVisible()
  await call(page, 'holdMetadataWrite')
  await importFiles(page, ['c.webm'])
  await expect.poll(() => call(page, 'waitingForMetadataWrite')).toBe(true)
  const deleted = call(page, 'deleteProjectAndTestLateWrite', id)
  await call(page, 'releaseMetadataWrite')
  expect(await deleted).toEqual({
    rejectedWhileDeleting: true,
    rejectedAfterDeleting: true,
    exists: false,
    ids: [],
  })
  expect(await call(page, 'originalDigest', 'c.webm')).toBe(
    await call(page, 'originalDigest', 'a.webm'),
  )
})

test('preserves the clip when a linked asset loses its SHA-256', async ({ page }) => {
  const projectId = await project(page)
  await call(page, 'seedMedia', 'take.webm')
  await importFiles(page, ['take.webm'])
  await expect.poll(() => call(page, 'getMedia')).toHaveLength(1)
  const [media] = await call(page, 'getMedia')
  const clip = await call(page, 'attachTrimmedClip', media.id, 2, 15)
  await call(page, 'removeContentDigest', media.id)
  await openProject(page, projectId)
  expect(await call(page, 'getMedia')).toMatchObject([
    { id: media.id, status: 'missing', issue: 'damaged' },
  ])
  expect(await call(page, 'getClip')).toMatchObject({
    mediaId: media.id,
    timeRange: clip!.timeRange,
  })
  expect(await call(page, 'getBindingIds')).toHaveLength(1)
})

test('discards an import whose originating session expired before processing', async ({ page }) => {
  await project(page)
  await call(page, 'seedMedia', 'session/take.webm')
  await call(page, 'importWithExpiredSession', 'session')
  expect(await call(page, 'getMedia')).toEqual([])
  expect(await call(page, 'getBindingIds')).toEqual([])
  expect(await call(page, 'mediaFolderEntries')).toEqual([])
})

test('editing a linked SVG keeps the external original and moves the same asset to managed storage', async ({
  page,
}) => {
  await project(page)
  const path = 'shoot/logo.svg'
  const original = await call(page, 'seedSvg', path)
  await importFiles(page, [path])
  await expect.poll(async () => (await call(page, 'getMedia')).length).toBe(1)
  const [asset] = await call(page, 'getMedia')
  expect(asset!.source.type).toBe('linked-file')
  const result = await call(page, 'editLinkedSvg')
  expect(result).toMatchObject({
    same: false,
    changed: true,
    image: { id: asset!.id, color: [0, 255, 0, 255] },
  })
  expect(await call(page, 'originalDigest', path)).toBe(original)
  expect(await call(page, 'getBindingIds')).toHaveLength(0)
  await page.reload()
  await expect.poll(() => call(page, 'projectReady')).toBe(true)
  expect(await call(page, 'inspectSvg')).toEqual(result.image)
  expect((await call(page, 'getMedia'))[0]!.source.type).toBe('user-selected')
})
