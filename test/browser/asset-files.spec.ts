import { verifyAssetMovie } from './verifyAssetMovie'
import { test, expect, type Page } from '@playwright/test'
async function run(page: Page, name: string) {
  return page.evaluate(async (method) => {
    const path = '/test/browser/assetFilesHarness.ts'
    return (await import(/* @vite-ignore */ path))[method]()
  }, name)
}
test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.workspace-name')).toHaveText('automation')
  await run(page, 'createProject')
  await expect.poll(() => run(page, 'projectReady')).toBe(true)
})
test('reopens text, JSON, NPY, marked images and 90-frame silent WebM and lossless Gray8', async ({
  page,
}, info) => {
  const formats = await run(page, 'writeSamples')
  await page.reload()
  await expect.poll(() => run(page, 'projectReady')).toBe(true)
  const samples = await run(page, 'inspectSamples')
  expect(samples).toMatchObject({
    dtype: 'int32',
    shape: [2, 2],
    data: [1, 3, 2, 4],
    text: '\ufeff标题\r\n正文\r\n',
    json: '{"cuts":[1,45,89]}',
  })
  for (const image of samples.images) {
    expect(image).toMatchObject({ width: 64, height: 48 })
    if (image.path === '/gray.png') expect(image.marker).toBe(88)
    else {
      expect(image.marker).toBeGreaterThan(200)
      expect(image.bottom).toBeLessThan(60)
    }
  }
  expect(samples.videos.length).toBe(formats.length)
  for (const { meta, reds } of samples.videos) {
    expect(meta).toMatchObject({ width: 64, height: 48, frames: 90, fps: 30, hasAudio: false })
    expect(meta.seconds).toBeCloseTo(3, 2)
    for (const [i, v] of [40, 120, 210].entries()) expect(Math.abs(reds[i] - v)).toBeLessThan(12)
  }
  expect(samples.gray).toMatchObject({ width: 65, height: 47, frames: 3, fps: 30, hasAudio: false })
  expect(formats).toEqual(['media.webm'])
  if (process.env.LIGHTCUT_VERIFY_FFMPEG === '1') {
    const bytes = await run(page, 'persistedMovieSample')
    verifyAssetMovie(info, bytes)
  }
})
if (process.env.LIGHTCUT_VERIFY_FFMPEG === '1') {
  test('FFmpeg reads all numbered frames in order from a reopened 720p WebM', async ({
    page,
  }, info) => {
    test.setTimeout(120000)
    await run(page, 'writeNumberedMovie')
    await page.reload()
    await expect.poll(() => run(page, 'projectReady')).toBe(true)
    const bytes = await run(page, 'persistedMovieSample')
    verifyAssetMovie(info, bytes, true)
  })
}

test('serializes edits independently of undo, moves, deletes and builds effects', async ({
  page,
}) => {
  expect(await run(page, 'transactions')).toEqual({
    history: {
      undone: 1,
      redone: true,
      text: 'override\n1\n2',
      intermediate: true,
      stale: 'content_conflict',
      same: true,
      writes: [true, true, false, true, true],
    },
    conflict: 'duplicate_name',
    before: '/new.md',
    recreated: 'created',
    nested: 'invalid_parent',
    script: 'permission_denied',
  })
})
test('isolates damaged metadata and missing, unregistered or orphan files', async ({ page }) => {
  await run(page, 'invalidFiles')
  await page.reload()
  await expect.poll(() => run(page, 'projectReady')).toBe(true)
  const result = await run(page, 'restored')
  expect(result).toMatchObject({ text: 'updated', orphan: 'untracked' })
  expect(result.statuses.sort()).toEqual(['invalid', 'missing', 'ready', 'unsupported'])
})
test('filters paths, search, execution and originals and preserves UTF-8 bytes', async ({
  page,
}) => {
  expect(await run(page, 'authorization')).toEqual({
    original: '\ufeffa\r\nb\n',
    over: 'content_too_large',
    bytes: 1048576,
    names: ['/a.npy', '/visible.js'],
    hits: [{ path: '/visible.js', line: 2, text: 'line2', revision: expect.any(String) }],
    page: 'line2\n',
    mixed: {
      path: '/source.md',
      revision: expect.any(String),
      content: 'b\n',
      totalLines: 2,
      truncated: true,
    },
    same: true,
    script: 'line1\nline2\n',
    denied: 'permission_denied',
    protectedPath: 'internal_read_only',
    doc: 'sample',
    blocked: 'invalid_data',
    copy: '/attached (2).png',
    preview: 'permission_denied',
    other: 'permission_denied',
  })
})
test('cleans incomplete writes, rejects quotas and preserves concurrent targets', async ({
  page,
}) => {
  expect(await run(page, 'writeFailures')).toEqual({
    extension: 'unsupported_format',
    channel: 'input_mismatch',
    length: 'input_mismatch',
    emptyError: 'invalid_data',
    mismatch: 'input_mismatch',
    again: 'writer_closed',
    conflict: 'path_exists',
    memory: 'resource_limit',
    storage: 'resource_limit',
    expired: 'permission_denied',
    race: ['ok', 'path_exists'],
    staging: 0,
    remaining: ['/same.png', '/same.webm'],
  })
})
test('image insertion and a split keep their own undo and redo across saves', async ({ page }) => {
  expect(await run(page, 'clipAndFileHistory')).toEqual({
    afterSplit: 2,
    afterUndo: 1,
    afterRedo: 2,
    text: 'two\nthree',
    latest: 'four',
  })
})
test('cleans up partial writes and refuses cancelled and stale project contexts', async ({
  page,
}) => {
  expect(await run(page, 'storageErrors')).toEqual({
    error: 'persistence_failed',
    quota: 'resource_limit',
    budget: 'resource_limit',
    denied: 'permission_denied',
    orphan: 0,
    cancellation: 'cancelled',
    switched: 'workspace_changed',
  })
})

test('keeps text read-only in the library and refreshes its preview after Agent edits', async ({
  page,
}) => {
  await page.locator('.media-grid .empty-state').click({ button: 'right' })
  const menu = page.locator('.mx-context-menu')
  await menu.getByText('New', { exact: true }).hover()
  await expect(menu.getByText('New Folder', { exact: true })).toBeVisible()
  await expect(menu.getByText('New Custom Effect', { exact: true })).toBeVisible()
  await expect(menu.getByText('New Text File', { exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')

  await run(page, 'createPreviewText')
  const item = page
    .locator('.media-grid .content-item')
    .filter({ hasText: 'draft.txt' })
    .locator('.item-draggable-area')
  await item.dblclick()
  const properties = page.locator('.text-asset-properties')
  const preview = properties.locator('pre code')
  await expect(preview).toHaveText('one')
  await expect(page.locator('.text-editor-textarea')).toHaveCount(0)
  await expect(properties.locator('textarea,input,[contenteditable=true]')).toHaveCount(0)
  await expect(properties.getByRole('button', { name: 'Open Editor' })).toHaveCount(0)
  await item.click({ button: 'right' })
  await expect(menu.getByText('Rename', { exact: true })).toBeVisible()
  await expect(menu.getByText('Edit', { exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  const results = await run(page, 'editDraft')
  expect(results).toMatchObject([{ changed: true }, { changed: true }, { changed: false }])
  await expect(preview).toHaveText('tool\nnew')
  expect(await run(page, 'savedText')).toBe('tool\nnew')
})

test('shows SVG as an image and updates its existing clip and thumbnail through Agent source edits', async ({
  page,
}) => {
  await run(page, 'createManagedSvg')
  const item = page.locator('.media-grid .content-item').filter({ hasText: 'logo.svg' })
  const thumbnail = item.locator('.thumbnail-image')
  await expect(thumbnail).toBeVisible()
  const previous = await thumbnail.getAttribute('src')
  await item.locator('.item-draggable-area').dblclick()
  await expect(page.locator('canvas.preview-image')).toBeVisible()
  await expect(page.locator('.text-asset-properties')).toHaveCount(0)
  await page.keyboard.press('Escape')
  const result = await run(page, 'editSvg')
  expect(result).toMatchObject({
    before: {
      path: '/logo.svg',
      totalLines: 3,
      revision: expect.any(String),
    },
    edited: { format: 'media.svg', changed: true },
    blue: 255,
    found: [{ path: '/logo.svg', line: 2 }],
    updated: { format: 'media.svg', changed: true },
    created: { format: 'media.svg', changed: true },
    noChange: true,
    content: true,
    hits: 2,
    denied: 'permission_denied',
    deniedRead: 'permission_denied',
    deniedSearch: 0,
    sameClip: true,
    clipGreen: 255,
    clipWidth: 64,
  })
  await expect(thumbnail).not.toHaveAttribute('src', previous!)
  await page.reload()
  await expect.poll(() => run(page, 'projectReady')).toBe(true)
  expect(await run(page, 'inspectSvg')).toMatchObject({
    id: result.id,
    storage: 'binary',
    source: expect.stringContaining('lime'),
    stat: { family: 'media', format: 'media.svg', width: 64, height: 16, status: 'ready' },
    color: [0, 255, 0, 255],
  })
})

test('rejects malformed SVG and restores the previous image if metadata fails', async ({
  page,
}) => {
  const result = await run(page, 'svgFailures')
  expect(result).toMatchObject({
    rejected: 'invalid_data',
    invalid: 'invalid_data',
    budget: 'resource_limit',
    rollback: 'persistence_failed',
    files: ['/logo.svg'],
  })
  expect(result.after).toEqual(result.before)
  await page.reload()
  await expect.poll(() => run(page, 'projectReady')).toBe(true)
  expect(await run(page, 'inspectSvg')).toEqual(result.before)
})

test('assembles edited viewBox-only SVG as image bytes in an effect package', async ({ page }) => {
  expect(await run(page, 'packageSvg')).toEqual({ matched: true, blue: 255 })
})

test('cancelled library operations skip their turn and leave the reopened files and history intact', async ({
  page,
}) => {
  expect(await run(page, 'cancelLibraryQueue')).toEqual({
    outcomes: Array(3).fill([true, false]),
    historyDelta: 0,
  })
  await page.reload()
  await expect.poll(() => run(page, 'projectReady')).toBe(true)
  expect(await run(page, 'inspectLibraryQueue')).toEqual({
    number: 7,
    body: 'old',
    paths: ['/a.npy', '/keep.txt'],
  })
})
test('stops recursive deletion after one asset and cleans only the unfinished template', async ({
  page,
}) => {
  expect(await run(page, 'cancelLibraryGroups')).toEqual({
    removed: 1,
    created: 1,
    incomplete: false,
  })
  await page.reload()
  await expect.poll(() => run(page, 'projectReady')).toBe(true)
  expect(await run(page, 'inspectLibraryGroups')).toEqual({
    count: 1,
    remaining: 'two',
    other: 'unrelated',
  })
})
test('interrupts encoding and verification, then reopens a video cancelled after registration', async ({
  page,
}) => {
  for (const phase of ['start', 'add', 'finalize', 'verify', 'publishing', 'registered']) {
    const result = await page.evaluate(async (stage) => {
      const path = '/test/browser/assetFilesHarness.ts'
      return (await import(/* @vite-ignore */ path)).cancelEncoding(stage)
    }, phase)
    expect(result, phase).toEqual({ found: phase === 'registered', staging: 0 })
  }
  await page.reload()
  await expect.poll(() => run(page, 'projectReady')).toBe(true)
  expect(await run(page, 'readRegisteredVideo')).toEqual([64, 48])
})
