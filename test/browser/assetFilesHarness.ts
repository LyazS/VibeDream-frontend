import { createAssetFileService, type AssetFileHost } from '@/core/asset/files'
import { useUnifiedStore } from '@/core/unifiedStore'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { assetPersistenceService } from '@/core/asset/persistence'
import { customEffectPackageRepository } from '@/core/custom-effects/packageRepository'
import { resolveLibraryEntry } from '@/core/asset/files/libraryFileView'
export { createProject, projectReady } from './opfsHarness'

function service(extra: Partial<AssetFileHost> = {}) {
  return createAssetFileService({
    ...useUnifiedStore().captureLibraryContext(),
    allow: () => true,
    memory: () => 128 * 1024 ** 2,
    storage: () => 512 * 1024 ** 2,
    ...extra,
  })
}
function picture(red: number) {
  const data = new Uint8Array(64 * 48 * 4)
  for (let i = 0; i < 64 * 48; i++) {
    const marker = i % 64 < 16 && i < 64 * 16
    data.set([red, marker ? 240 : 20, 30, 255], i * 4)
  }
  return { width: 64, height: 48, data, layout: 'rgba8' as const }
}
async function save() {
  await useUnifiedStore().saveCurrentProject({
    configChanged: true,
    contentChanged: true,
    directoryChanged: true,
  })
}
export async function writeSamples() {
  const fs = service()
  await fs.mkdir('/分析')
  await fs.write('/正文.md', '\ufeff标题\r\n正文\r\n')
  await fs.write('/分析/切点.json', { cuts: [1, 45, 89] })
  await fs.writeArray('/分析/亮度.npy', {
    dtype: 'int32',
    shape: [2, 2],
    data: new Int32Array([1, 2, 3, 4]),
    strides: [1, 2],
  })
  for (const ext of ['png', 'jpg', 'webp']) await fs.writeImage('/mark.' + ext, picture(180))
  await fs.writeImage('/gray.png', {
    width: 64,
    height: 48,
    layout: 'gray8',
    data: new Uint8Array(64 * 48).fill(88),
  })
  const capabilities = await fs.available('/', 64, 48)
  const writer = await fs.createVideo('/clip.webm', {
    width: 64,
    height: 48,
    fps: 30,
    pixelFormat: 'rgba',
  })
  for (let i = 0; i < 90; i++) await writer.write(picture(i < 30 ? 40 : i < 60 ? 120 : 210))
  await writer.finish()
  await writer.abort()
  if ((await failure(() => writer.finish())) !== 'writer_closed') throw Error('double finish')
  const gray = await fs.createVideo('/gray.webm', {
    width: 65,
    height: 47,
    fps: 30,
    pixelFormat: 'gray8',
  })
  for (let i = 0; i < 3; i++)
    await gray.write({
      layout: 'gray8',
      width: 65,
      height: 47,
      data: Uint8Array.from({ length: 65 * 47 }, (_, j) => j + 37 * i),
    })
  await gray.finish()
  await save()
  await fs.close()
  return capabilities.video
}
// 用七个黑白色块写入帧号。解码器可以独立判断重复帧、丢帧和顺序错误。
export async function writeNumberedMovie() {
  const fs = service()
  const width = 1280,
    height = 720
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.scale(width / 64, height / 48)
  try {
    const writer = await fs.createVideo('/clip.webm', { width, height, fps: 30 })
    for (let index = 0; index < 90; index++) {
      ctx.fillStyle = 'rgb(' + (index < 30 ? 40 : index < 60 ? 120 : 210) + ',20,30)'
      ctx.fillRect(0, 0, 64, 48)
      ctx.fillStyle = '#00f000'
      ctx.fillRect(0, 0, 16, 16)
      for (let bit = 0; bit < 7; bit++) {
        ctx.fillStyle = index & (1 << bit) ? 'white' : 'black'
        ctx.fillRect(4 + bit * 8, 32, 7, 8)
      }
      await writer.write({
        width,
        height,
        layout: 'rgba8',
        data: ctx.getImageData(0, 0, width, height).data,
      })
    }
    await writer.finish()
    await save()
  } finally {
    await fs.close()
  }
}

// 仅限小型测试样片，独立解码器需要读取落盘后的容器字节。
export async function persistedMovieSample() {
  const entry = resolveLibraryEntry('/clip.webm')
  if (entry.kind !== 'asset') throw Error('Missing WebM sample')
  const { content } = await assetPersistenceService.readContent(entry.asset)
  if (content.kind !== 'binary' || content.value.size !== entry.asset.content.byteLength)
    throw Error('Invalid WebM sample')
  return Array.from(new Uint8Array(await content.value.arrayBuffer()))
}

export async function inspectSamples() {
  const fs = service()
  const a = await fs.readArray('/分析/亮度.npy')
  const images = []
  for (const path of ['/mark.png', '/mark.jpg', '/mark.webp', '/gray.png']) {
    const { data, width, height } = await fs.frame(path)
    images.push({
      path,
      width,
      height,
      marker: data[4 * (64 * 6 + 6) + 1],
      bottom: data[4 * (64 * 42 + 6) + 1],
    })
  }
  const gray = fs.stat('/gray.webm')
  for (const i of [2, 0, 1]) {
    const { layout, data } = await fs.frame('/gray.webm', i, 'gray8')
    if (
      layout !== 'gray8' ||
      data.length !== 65 * 47 ||
      data.some((v, j) => v !== (j + 37 * i) % 256)
    )
      throw Error('Gray8 mismatch at ' + i)
  }
  const videos = []
  for (const item of fs.list('/').filter((i) => i.path.startsWith('/clip.'))) {
    const reds = []
    for (const n of [0, 45, 89]) reds.push((await fs.frame(item.path, n)).data[4 * (64 * 24 + 32)])
    videos.push({ meta: fs.stat(item.path), reds })
  }
  return {
    images,
    gray,
    videos,
    dtype: a.dtype,
    shape: a.shape,
    data: Array.from(a.data),
    text: (await fs.readText('/正文.md')).content,
    json: (await fs.readText('/分析/切点.json')).content,
  }
}
async function failure(fn: () => Promise<unknown>) {
  try {
    await fn()
    return 'unexpected success'
  } catch (e) {
    return (e as { code?: string }).code ?? String(e)
  }
}

export async function transactions() {
  const changes: unknown[] = []
  const fs = service({ onChange: (e) => changes.push(e) })
  const store = useUnifiedStore()
  await fs.mkdir('/a/b', true)
  await store.addTrackWithHistory('audio')
  const tracks = store.tracks.length
  const path = '/a/b/é.md'
  const created = await fs.write('/a/b/ e\u0301.md ', 'old')
  const entry = resolveLibraryEntry(path)
  if (entry.kind !== 'asset') throw Error('text missing')
  const intermediate = await store.saveTextContent(entry.asset.id, 'intermediate', {
    expectedRevision: created.revision,
  })
  const overwrite = await fs.write('/A/B/É.md', 'override')
  const stale = await store.saveTextContent(entry.asset.id, 'stale', {
    expectedRevision: created.revision,
  })
  const same = await fs.write(path, 'override')
  await store.undo()
  const undone = tracks - store.tracks.length
  await Promise.all(['1', '2'].map((text) => fs.edit(path, [{ op: 'append', text }])))
  await store.redo()
  const text = (await fs.readText(path)).content
  const history = {
    undone,
    redone: store.tracks.length === tracks,
    text,
    intermediate: intermediate.success,
    stale: !stale.success && stale.code,
    same: !same.changed && same.revision === overwrite.revision,
    count: changes.length,
  }
  await fs.rename(path, '/new.md')
  await fs.write('/other.txt', 'file')
  await fs.write('/a/other.txt', 'duplicate')
  const conflict = await failure(() => fs.move(['/new.md', '/other.txt'], '/a'))
  if (fs.stat('/new.md').kind !== 'file') throw Error('partial move')
  await fs.remove('/a/other.txt', { confirm: true })
  await fs.move(['/new.md', '/other.txt'], '/a')
  await store.undo()
  await fs.remove('/new.md')
  const before = fs.stat('/new.md')
  await fs.remove('/new.md', { confirm: true })
  const recreated = await fs.write('/new.md', 'new')
  const effect = await fs.createEffect('/fx')
  const dir = resolveLibraryEntry(effect.path)
  if (dir.kind !== 'directory') throw Error('missing effect')
  await customEffectPackageRepository.readPackage(dir.directory.id)
  const nested = await failure(() => fs.createEffect('/fx/inner'))
  const script = await failure(() => fs.script('/fx/main.js'))
  await save()
  return { history, conflict, before: before.path, recreated: recreated.action, nested, script }
}
export async function invalidFiles() {
  const fs = service()
  await fs.write('/ok.txt', 'saved')
  const asset = resolveLibraryEntry('/ok.txt')
  if (asset.kind !== 'asset') throw Error('text missing')
  const projectId = useUnifiedStore().projectId
  const folder = fileSystemService.paths.getAssetsDirPath(projectId)
  const body = JSON.parse(await fileSystemService.readFile(folder + '/' + asset.asset.id + '.meta'))
  const write = (name: string, value: string) =>
    fileSystemService.writeFile(folder + '/' + name, value)
  await write('orphan.txt', 'untracked')
  await write('broken.meta', '{')
  await write('missing.meta', JSON.stringify({ ...body, id: 'missing', name: 'missing.txt' }))
  await write(
    'unknown.meta',
    JSON.stringify({ ...body, id: 'unknown', name: 'unknown.txt', format: 'text.unknown' }),
  )
  await write('unknown.txt', 'preserve')
  await save()
}
export async function restored() {
  const fs = service()
  const projectId = useUnifiedStore().projectId
  await fs.write('/ok.txt', 'updated')
  return {
    text: (await fs.readText('/ok.txt')).content,
    statuses: fs.list().map((i) => i.status),
    orphan: await fileSystemService.readFile(
      fileSystemService.paths.getAssetsDirPath(projectId) + '/orphan.txt',
    ),
  }
}

export async function authorization() {
  const store = useUnifiedStore()
  const fs = service()
  const restricted = service({
    allow: (op, path) => op !== 'execute' && !path.includes('hidden'),
    document: async (p) => (p === '/__internal__/readme' ? 'sample' : null),
  })
  await fs.write('/visible.js', 'line1\nline2\n')
  await fs.write('/hidden.txt', 'line2')
  await fs.writeArray('/a.npy', { dtype: 'uint8', shape: [1], data: new Uint8Array([11]) })
  const snapshot = await fs.script('/visible.js')
  const page = await restricted.readText('/visible.js', { offset: 2, limit: 1 })
  const hits = await restricted.search('line2')
  const denied = await failure(() => restricted.script('/visible.js'))
  const protectedPath = await failure(() => restricted.write('/ __INTERNAL__ /readme.txt', 'x'))
  const doc = await restricted.readText('/__internal__/readme')
  const names = restricted
    .list()
    .map((e) => e.path)
    .sort()
  await fs.write('/visible.js', 'different')
  const file = new File(['\ufeffa\r\nb\n'], 'source.md')
  await assetPersistenceService.importFile({ file, targetDirectoryId: store.currentDir!.id })
  const original = (await fs.readText('/source.md')).content
  const bytes = await fs.write('/full.txt', 'é'.repeat(512 * 1024))
  const over = await failure(() => fs.write('/full.txt', 'é'.repeat(512 * 1024) + 'z'))
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>'
  await fs.write('/source.svg', svg)
  await assetPersistenceService.importFile({
    file: new File([svg], 'image.svg', { type: 'image/svg+xml' }),
    targetDirectoryId: store.currentDir!.id,
    familyHint: 'media',
  })
  const blocked = await failure(() => fs.write('/image.svg', 'bad'))
  const canvas = new OffscreenCanvas(16, 16)
  canvas.getContext('2d')!.fillRect(0, 0, 16, 16)
  const blob = await canvas.convertToBlob({ type: 'image/png' })
  const attach = service({
    original: async (id) =>
      id === 'original' ? new File([blob], 'attached.png', { type: 'image/png' }) : null,
  })
  await attach.importAttachment('original', '/')
  const copy = await attach.importAttachment('original', '/')
  const preview = await failure(() => attach.importAttachment('preview', '/'))
  const other = await failure(() => attach.importAttachment('other-session', '/'))
  return {
    original,
    over,
    bytes: bytes.byteLength,
    names,
    hits,
    page: page.content,
    same: page.revision === snapshot.revision,
    script: snapshot.content,
    denied,
    protectedPath,
    doc: doc.content,
    blocked,
    copy: copy.path,
    preview,
    other,
  }
}

export async function writeFailures() {
  const fs = service()
  const cfg = { width: 64, height: 48, fps: 30 as const }
  const extension = await failure(() => fs.createVideo('/clip.mp4', cfg))
  const gray = { ...cfg, pixelFormat: 'gray8' } as const
  const badChannel = await fs.createVideo('/channel.webm', gray)
  const channel = await failure(() => badChannel.write(picture(0)))
  const badLength = await fs.createVideo('/length.webm', gray)
  const length = await failure(() =>
    badLength.write({ ...picture(0), layout: 'gray8', data: new Uint8Array(64 * 48 - 1) }),
  )
  const empty = await fs.createVideo('/empty.webm', cfg)
  const emptyError = await failure(() => empty.finish())
  const writer = await fs.createVideo('/bad.webm', cfg)
  const mismatch = await failure(() => writer.write({ ...picture(20), width: 16 }))
  await writer.abort()
  await writer.abort()
  const again = await failure(() => writer.write(picture(1)))
  const cancellation = new AbortController()
  const interrupted = service({ signal: cancellation.signal })
  const cancelled = await interrupted.createVideo('/cancel.webm', cfg)
  await cancelled.write(picture(10))
  cancellation.abort()
  await cancelled.abort()
  const video = await fs.createVideo('/same.webm', cfg)
  await video.write(picture(90))
  await fs.mkdir('/same.webm')
  const conflict = await failure(() => video.finish())
  const first = fs.writeImage('/same.png', picture(70))
  const second = fs.writeImage('/same.png', picture(120))
  const imageRace = await Promise.allSettled([first, second])
  const memory = await failure(() =>
    service({ memory: () => 1 }).writeImage('/large.png', picture(40)),
  )
  const storage = await failure(() =>
    service({ storage: () => 1 }).writeArray('/large.npy', {
      dtype: 'float64',
      data: new Float64Array(1),
      shape: [1],
    }),
  )
  let allowed = true
  const changed = service({ allow: () => allowed })
  const pending = changed.writeImage('/expired.png', picture(20))
  allowed = false
  const expired = await failure(() => pending)
  const pendingVideo = await fs.createVideo('/pending.webm', cfg)
  await pendingVideo.write(picture(128))
  await fs.close()
  const staging = await fileSystemService.listDirectory('.lightcut-staging')
  const remaining = service()
    .list()
    .map((i) => i.path)
    .sort()
  return {
    extension,
    channel,
    length,
    emptyError,
    mismatch,
    again,
    conflict,
    memory,
    storage,
    expired,
    race: imageRace.map((r) => (r.status === 'rejected' ? r.reason.code : 'ok')).sort(),
    staging: staging.length,
    remaining,
  }
}

export async function clipAndFileHistory() {
  const { useTimelineItemOperations } = await import('@/core/composables/useTimelineItemOperations')
  const fs = service()
  const store = useUnifiedStore()
  await fs.writeImage('/poster.png', picture(160))
  const asset = resolveLibraryEntry('/poster.png')
  if (asset.kind !== 'asset') throw Error('Missing image')
  const video = store.tracks.find((t) => t.type === 'video')!
  await useTimelineItemOperations().createTimelineItemFromMediaItem(asset.asset.id, 0, video.id)
  const clip = store.timelineItems[0]!
  await store.ensureTimelineItemResolved(clip.id)
  await store.splitTimelineItemAtTimeWithHistory(clip.id, [45])
  const afterSplit = store.timelineItems.length
  await fs.write('/keep.txt', 'one')
  await fs.write('/keep.txt', 'two')
  await fs.edit('/keep.txt', [{ op: 'append', text: 'three' }])
  await store.undo()
  const afterUndo = store.timelineItems.length
  const text = await fs.readText('/keep.txt')
  await fs.write('/keep.txt', 'four')
  await store.redo()
  return {
    afterSplit,
    afterUndo,
    afterRedo: store.timelineItems.length,
    text: text.content,
    latest: (await fs.readText('/keep.txt')).content,
  }
}

export async function storageErrors() {
  const store = useUnifiedStore()
  const fs = service()
  const path = fileSystemService.paths.getAssetsDirPath(store.projectId)
  await fileSystemService.createDirectory(path)
  const before = await fileSystemService.listDirectory(path)
  const write = fileSystemService.writeFile
  fileSystemService.writeFile = async function (...args) {
    await write.apply(this, args)
    if (args[0].endsWith('.meta')) throw new Error('simulated failure after meta write')
  }
  let error
  try {
    error = await failure(() => fs.write('/lost.md', 'not published'))
  } finally {
    fileSystemService.writeFile = write
  }
  const after = await fileSystemService.listDirectory(path)
  let quota
  try {
    fileSystemService.writeFile = async () => {
      throw new DOMException('Device full', 'QuotaExceededError')
    }
    quota = await failure(() => fs.write('/full.txt', 'quota'))
  } finally {
    fileSystemService.writeFile = write
  }
  const budget = await failure(() => service({ storage: () => 1 }).write('/over.txt', 'text'))
  const denyObject = service({ allow: (_op, _path, _format, input) => input !== 'json' })
  const denied = await failure(() => denyObject.write('/input.json', { test: true }))
  await denyObject.write('/input.json', '{}')
  await fs.write('/ok.txt', 'retained')
  const controller = new AbortController()
  const session = service({ signal: controller.signal })
  const pending = session.writeImage('/cancel.png', picture(45))
  controller.abort()
  const cancellation = await failure(() => pending)
  const expired = service()
  await assetPersistenceService.initialize('another-project')
  const switched = await failure(() => expired.write('/ok.txt', 'wrong project'))
  return {
    error,
    quota,
    budget,
    denied,
    orphan: after.length - before.length,
    cancellation,
    switched,
  }
}

export async function createPreviewText() {
  await service().write('/draft.txt', 'one')
}
export async function savedText() {
  return (await service().readText('/draft.txt')).content
}

const svgPath = '/logo.svg'
const svgSource = (color: string, width = 32) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="16">\n<rect width="100%" height="100%" fill="${color}"/>\n</svg>`

export async function createManagedSvg() {
  await service().write(svgPath, svgSource('red'))
}

async function scriptResults(script: string, options: Record<string, string> = {}) {
  const { run } = await import('./ptcHarness')
  const result = await run({ script, options })
  if (result.failure) throw new Error(JSON.stringify(result.failure))
  return result.shown.map((item) => {
    if (item.type !== 'text') throw new Error('Expected printed output')
    return JSON.parse(item.text)
  })
}
export async function editDraft() {
  const store = useUnifiedStore()
  const before = store.getHistorySummary()
  const results = await scriptResults(`
   const p='/draft.txt'
   outputText(fs.writeText(p,'tool'))
   outputText(fs.writeText(p,fs.readText(p).content+'\\nnew'))
   outputText(fs.writeText(p,'tool\\nnew'))
 `)
  if (before.totalCommands !== store.getHistorySummary().totalCommands)
    throw Error('Text changed project history')
  return results
}

export async function editSvg() {
  const { useTimelineItemOperations } = await import('@/core/composables/useTimelineItemOperations')
  const store = useUnifiedStore()
  const fs = service()
  const path = svgPath
  const entry = resolveLibraryEntry(path)
  if (entry.kind !== 'asset') throw Error('Missing image')
  const asset = entry.asset
  const video = store.tracks.find((t) => t.type === 'video')!
  await useTimelineItemOperations().createTimelineItemFromMediaItem(asset.id, 0, video.id)
  const clip = store.timelineItems[0]!
  await store.ensureTimelineItemResolved(clip.id)
  const timeRange = JSON.stringify(clip.timeRange)
  const [before, edited, found] = await scriptResults(
    `
    const before = fs.readText(options.path)
    outputText(before)
    outputText(fs.write(options.path, before.content.replace('red', 'blue')))
    outputText(fs.grep('blue'))
  `,
    { path },
  )
  const blue = (await fs.frame(path)).data[2]
  const content = svgSource('lime', 64)
  const [updated, created] = await scriptResults(
    `
    outputText(fs.write(options.path,options.content))
    outputText(fs.write('/new.svg',options.content))
  `,
    { path, content },
  )
  const noChange = await fs.write(path, content)
  const snapshot = await fs.readText(path)
  const clipFrame = clip.runtime.clipRuntime?.peekVisualFrame(0)?.imageBitmap
  const canvas = new OffscreenCanvas(1, 1)
  const ctx = canvas.getContext('2d')!
  if (!clipFrame) throw Error('Missing clip frame')
  ctx.drawImage(clipFrame, 0, 0)
  const denied = service({ allow: (_op, _path, format) => format !== 'media.svg' })
  const result = {
    id: asset.id,
    before,
    edited,
    found: found.matches,
    blue,
    updated,
    created,
    noChange: !noChange.changed && noChange.revision === updated.revision,
    content: snapshot.content === content && snapshot.revision === updated.revision,
    hits: (await fs.search('lime')).length,
    denied: await failure(() => denied.write(path, content)),
    deniedRead: await failure(() => denied.readText(path)),
    deniedSearch: (await denied.search('lime')).length,
    sameClip: clip.mediaItemId === asset.id && timeRange === JSON.stringify(clip.timeRange),
    clipGreen: ctx.getImageData(0, 0, 1, 1).data[1],
    clipWidth: clipFrame.width,
  }
  await save()
  return result
}

export async function inspectSvg() {
  const fs = service()
  const entry = resolveLibraryEntry(svgPath)
  if (entry.kind !== 'asset') throw Error('Missing image')
  const pixels = await fs.frame(svgPath)
  return {
    id: entry.asset.id,
    stat: fs.stat(svgPath),
    source: (await fs.readText(svgPath)).content,
    color: [...pixels.data.slice(0, 4)],
    storage: entry.asset.content.storageKind,
  }
}

export async function svgFailures() {
  const fs = service()
  await fs.write(svgPath, svgSource('red'))
  const before = await inspectSvg()
  const rejected = await failure(() =>
    fs.edit(svgPath, [{ op: 'delete', startLine: 3, endLine: 3 }]),
  )
  const invalid = await failure(() => fs.write('/broken.svg', '<svg>'))
  const limited = service({ memory: () => 1024 })
  const budget = await failure(() => limited.write('/huge.svg', svgSource('lime', 4000)))
  const write = fileSystemService.writeFile
  let rollback
  try {
    fileSystemService.writeFile = async function (...args) {
      await write.apply(this, args)
      if (args[0].endsWith('.meta')) {
        fileSystemService.writeFile = write
        throw new Error('simulated failure after SVG meta write')
      }
    }
    rollback = await failure(() => fs.write(svgPath, svgSource('lime', 64)))
  } finally {
    fileSystemService.writeFile = write
  }
  const after = await inspectSvg()
  await save()
  return {
    before,
    after,
    rejected,
    invalid,
    budget,
    rollback,
    files: fs.list().map((item) => item.path),
  }
}

export async function editLinkedSvg() {
  const fs = service()
  const before = await fs.readText(svgPath)
  const same = await fs.write(svgPath, before.content)
  const after = await fs.write(svgPath, svgSource('lime', 64))
  await save()
  return { same: same.changed, changed: after.changed, image: await inspectSvg() }
}

export async function packageSvg() {
  const fs = service()
  const effect = await fs.createEffect('/badge')
  const dir = resolveLibraryEntry(effect.path)
  if (dir.kind !== 'directory') throw Error('Missing effect')
  const source =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="red"/></svg>'
  const path = effect.path + '/icon.svg'
  await fs.write(path, source)
  const configPath = effect.path + '/config.json'
  const config = JSON.parse((await fs.readText(configPath)).content)
  config.files.push('icon.svg')
  await fs.write(configPath, config)
  await fs.write(path, source.replace('red', 'blue'))
  const result = await customEffectPackageRepository.readPackage(dir.directory.id)
  const image = result.files['icon.svg']
  if (!(image instanceof Uint8Array)) throw Error('Expected SVG image bytes')
  return {
    matched: new TextDecoder().decode(image) === source.replace('red', 'blue'),
    blue: (await fs.frame(path)).data[2],
  }
}

export async function cancelLibraryQueue() {
  const { withProjectLibraryLock } = await import('@/core/directory/libraryLock')
  const store = useUnifiedStore()
  const scope = store.captureLibraryContext()
  const fs = service()
  await fs.writeArray('/a.npy', { dtype: 'uint8', shape: [1], data: new Uint8Array([7]) })
  await fs.write('/keep.txt', 'old')
  const history = store.getHistorySummary().commands.length
  const outcomes = []
  for (const action of ['rename', 'delete', 'overwrite']) {
    const entered = Promise.withResolvers<void>(),
      gate = Promise.withResolvers<void>()
    const holder = withProjectLibraryLock(scope, () => {
      entered.resolve()
      return gate.promise
    })
    await entered.promise
    const controller = new AbortController()
    const pending = service({ signal: controller.signal })
    try {
      const operation =
        action === 'rename'
          ? pending.rename('/a.npy', '/b.npy')
          : action === 'delete'
            ? pending.remove('/a.npy', { confirm: true })
            : pending.write('/keep.txt', 'new')
      controller.abort()
      const cancelled = await operation.then(
        () => false,
        (e) => e === controller.signal.reason,
      )
      let called = false
      const next = withProjectLibraryLock(scope, async () => {
        called = true
      })
      await Promise.resolve()
      outcomes.push([cancelled, called])
      gate.resolve()
      await next
      if (!called) throw Error('next operation lost')
    } finally {
      gate.resolve()
      await holder
      await pending.close()
    }
  }
  await save()
  return { outcomes, historyDelta: store.getHistorySummary().commands.length - history }
}

export async function inspectLibraryQueue() {
  const fs = service()
  return {
    number: (await fs.readArray('/a.npy')).data[0],
    body: (await fs.readText('/keep.txt')).content,
    paths: fs
      .list()
      .map((x) => x.path)
      .sort(),
  }
}

export async function cancelLibraryGroups() {
  const fs = service()
  await fs.mkdir('/folder')
  await fs.write('/folder/one.txt', 'one')
  await fs.write('/folder/two.txt', 'two')
  const first = new AbortController()
  const remove = assetPersistenceService.deleteAssetFiles
  let removed = 0
  try {
    assetPersistenceService.deleteAssetFiles = async function (...args) {
      const result = await remove.apply(this, args)
      if (result.success) {
        removed++
        first.abort()
      }
      return result
    }
    await service({ signal: first.signal })
      .remove('/folder', { confirm: true, recursive: true })
      .catch((error) => {
        if (error !== first.signal.reason) throw error
      })
  } finally {
    assetPersistenceService.deleteAssetFiles = remove
  }
  const second = new AbortController()
  const create = assetPersistenceService.createTextAsset
  let created = 0
  try {
    assetPersistenceService.createTextAsset = async function (request) {
      const asset = await create.call(this, request)
      created++
      second.abort()
      return asset
    }
    await service({ signal: second.signal })
      .createEffect('/incomplete')
      .catch((error) => {
        if (error !== second.signal.reason) throw error
      })
  } finally {
    assetPersistenceService.createTextAsset = create
  }
  const incomplete = fs.list().some((x) => x.path === '/incomplete')
  // 另一个调用在失败清理开始前已移除旧目录，并用同一路径创建了自己的文件。
  const replaced = new AbortController()
  try {
    assetPersistenceService.createTextAsset = async function (request) {
      const old = await create.call(this, request)
      assetPersistenceService.createTextAsset = create
      replaced.abort()
      await fs.remove('/replacement', { confirm: true, recursive: true })
      await fs.mkdir('/replacement')
      await fs.write('/replacement/other.txt', 'unrelated')
      return old
    }
    await service({ signal: replaced.signal })
      .createEffect('/replacement')
      .catch((error) => {
        if (error !== replaced.signal.reason) throw error
      })
  } finally {
    assetPersistenceService.createTextAsset = create
  }
  await save()
  return { removed, created, incomplete }
}
export async function inspectLibraryGroups() {
  const fs = service()
  const remaining = fs.list('/folder')
  return {
    count: remaining.length,
    remaining: (await fs.readText(remaining[0]!.path)).content,
    other: (await fs.readText('/replacement/other.txt')).content,
  }
}

export async function cancelEncoding(
  phase: 'start' | 'add' | 'finalize' | 'verify' | 'publishing' | 'registered',
) {
  const { Output, VideoSampleSource, Input } = await import('mediabunny')
  const controller = new AbortController()
  const fs = service({ signal: controller.signal })
  const entered = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<never>()
  const pause = () => {
    entered.resolve()
    return gate.promise
  }
  const start = Output.prototype.start,
    add = VideoSampleSource.prototype.add,
    finalize = Output.prototype.finalize
  const track = Input.prototype.getPrimaryVideoTrack
  const register = assetPersistenceService.importFile
  const releasePublisher = Promise.withResolvers<void>()
  const path = '/' + phase + '.webm'
  try {
    if (phase === 'start') Output.prototype.start = pause
    if (phase === 'add') VideoSampleSource.prototype.add = pause
    if (phase === 'finalize') Output.prototype.finalize = pause
    if (phase === 'verify') Input.prototype.getPrimaryVideoTrack = pause
    if (phase === 'publishing')
      assetPersistenceService.importFile = async function (request) {
        entered.resolve()
        await releasePublisher.promise
        return register.call(this, request)
      }
    if (phase === 'registered')
      assetPersistenceService.importFile = async function (request) {
        const result = await register.call(this, request)
        entered.resolve()
        return result
      }
    const invoke = async () => {
      const writer = await fs.createVideo(path, { width: 64, height: 48, fps: 30 })
      await writer.write(picture(65))
      await writer.finish()
    }
    const task = invoke()
    await Promise.race([
      entered.promise,
      task.then(() => {
        throw Error('missed cancellation point')
      }),
    ])
    controller.abort()
    releasePublisher.resolve()
    await task.then(
      () => {
        throw Error('expected cancellation')
      },
      (error) => {
        if (error !== controller.signal.reason && error?.code !== 'cancelled') throw error
      },
    )
    await fs.close()
  } finally {
    Output.prototype.start = start
    VideoSampleSource.prototype.add = add
    Output.prototype.finalize = finalize
    Input.prototype.getPrimaryVideoTrack = track
    assetPersistenceService.importFile = register
    releasePublisher.resolve()
    if (phase !== 'registered' && phase !== 'publishing') gate.reject(Error('late encoder failure'))
    await fs.close()
  }
  const check = service()
  const next = await check.createVideo('/next.webm', { width: 64, height: 48, fps: 30 })
  await next.abort()
  const found = check.list().some((item) => item.path === path)
  if (found) {
    const entry = resolveLibraryEntry(path)
    if (entry.kind === 'asset') await useUnifiedStore().waitForMediaItemReady(entry.asset.id)
    await save()
  }
  return { found, staging: (await fileSystemService.listDirectory('.lightcut-staging')).length }
}
export async function readRegisteredVideo() {
  const result = await service().frame('/registered.webm', 0)
  return [result.width, result.height]
}
