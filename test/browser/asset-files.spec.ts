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
test('reopens text, JSON, NPY, marked images and 90-frame silent movies', async ({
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
  expect(formats).toEqual(['media.mp4', 'media.webm'])
  if (process.env.LIGHTCUT_VERIFY_FFMPEG === '1') {
    const files = await run(page, 'persistedMovieSamples')
    for (const ext of ['mp4', 'webm'] as const) verifyAssetMovie(info, ext, files[ext])
  }
})
if (process.env.LIGHTCUT_VERIFY_FFMPEG === '1') {
  test('FFmpeg reads all numbered frames in order from reopened 720p movies', async ({
    page,
  }, info) => {
    test.setTimeout(120000)
    await run(page, 'writeNumberedMovies')
    await page.reload()
    await expect.poll(() => run(page, 'projectReady')).toBe(true)
    const files = await run(page, 'persistedMovieSamples')
    for (const ext of ['mp4', 'webm'] as const) verifyAssetMovie(info, ext, files[ext], true)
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
      count: 4,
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
    page: 'line2',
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
  await expect(menu.getByText('New Folder', { exact: true })).toBeVisible()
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
  const results = await page.evaluate(async () => {
    const load = (name: string) => import(/* @vite-ignore */ '/src/core/' + name + '.ts')
    const { useUnifiedStore } = await load('unifiedStore')
    const { executeWriteFile } = await load('agent/tools/writeFile')
    const { executeEditFile } = await load('agent/tools/editFile')
    const store = useUnifiedStore()
    const context = {
      projectId: store.projectId,
      signal: new AbortController().signal,
      isCurrent: () => true,
      userId: 'fixture',
      sessionId: 'test',
      modelCallId: 'test',
      toolCallId: 'test',
    }
    const path = '/draft.txt'
    const before = store.getHistorySummary()
    const saved = await executeWriteFile({ path, content: 'tool' }, context)
    const edited = await executeEditFile({ path, edits: [{ op: 'append', text: 'new' }] }, context)
    const same = await executeWriteFile({ path, content: 'tool\nnew' }, context)
    if (before.totalCommands !== store.getHistorySummary().totalCommands)
      throw Error('Text changed project history')
    return [saved, edited, same].map((result) => JSON.parse(result.output))
  })
  expect(results).toMatchObject([
    { historyDescription: null, changed: true },
    { historyDescription: null, changed: true },
    { historyDescription: null, changed: false },
  ])
  await expect(preview).toHaveText('tool\nnew')
  expect(await run(page, 'savedText')).toBe('tool\nnew')
})

test('shows SVG as an image and updates its existing clip and thumbnail through Agent source edits', async ({
  page,
}) => {
  const source =
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="16">\n<rect width="32" height="16" fill="red"/>\n</svg>'
  await page.locator('.media-grid input[type=file]').setInputFiles({
    name: 'logo.svg',
    mimeType: '',
    buffer: Buffer.from(source),
  })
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
      family: 'media',
      format: 'media.svg',
      document: 'content',
      totalLines: 3,
      revision: expect.any(String),
    },
    edited: { format: 'media.svg', changed: true },
    blue: 255,
    found: [{ path: '/logo.svg', line: 2, source: 'text' }],
    updated: { format: 'media.svg', changed: true },
    created: { format: 'media.svg', action: 'created' },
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
