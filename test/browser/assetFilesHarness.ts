import { assetFiles, type FileOperationContext } from '@/core/asset/files'
import { useUnifiedStore } from '@/core/unifiedStore'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { assetPersistenceService } from '@/core/asset/persistence'
import { customEffectPackageRepository } from '@/core/custom-effects/packageRepository'
import { resolveLibraryEntry } from '@/core/asset/files/libraryFileView'
export { createProject, projectReady } from './opfsHarness'

function fileContext(extra: Partial<FileOperationContext> = {}): FileOperationContext {
  return {
    store: useUnifiedStore(),
    workspace: useUnifiedStore().captureLibraryContext(),
    allow: () => true,
    memory: () => 128 * 1024 ** 2,
    storage: () => 512 * 1024 ** 2,
    ...extra,
  }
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
  const fs = fileContext()
  await assetFiles.mkdir(fs, '/分析')
  await assetFiles.write(fs, '/正文.md', '\ufeff标题\r\n正文\r\n')
  await assetFiles.write(fs, '/分析/切点.json', { cuts: [1, 45, 89] })
  await assetFiles.writeArray(fs, '/分析/亮度.npy', {
    dtype: 'int32',
    shape: [2, 2],
    data: new Int32Array([1, 2, 3, 4]),
    strides: [1, 2],
  })
  for (const ext of ['png', 'jpg', 'webp'])
    await assetFiles.writeImage(fs, '/mark.' + ext, picture(180))
  await assetFiles.writeImage(fs, '/gray.png', {
    width: 64,
    height: 48,
    layout: 'gray8',
    data: new Uint8Array(64 * 48).fill(88),
  })
  const capabilities = await assetFiles.available(fs, '/', 64, 48)
  const writer = await assetFiles.createVideo(fs, '/clip.webm', {
    width: 64,
    height: 48,
    fps: 30,
    pixelFormat: 'rgba',
  })
  for (let i = 0; i < 90; i++) await writer.write(picture(i < 30 ? 40 : i < 60 ? 120 : 210))
  await writer.finish()
  await writer.abort()
  if ((await failure(() => writer.finish())) !== 'writer_closed') throw Error('double finish')
  const gray = await assetFiles.createVideo(fs, '/gray.webm', {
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
  return capabilities.video
}
// 用七个黑白色块写入帧号。解码器可以独立判断重复帧、丢帧和顺序错误。
export async function writeNumberedMovie() {
  const fs = fileContext()
  const width = 1280,
    height = 720
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.scale(width / 64, height / 48)
  const writer = await assetFiles.createVideo(fs, '/clip.webm', { width, height, fps: 30 })
  try {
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
    await writer.abort()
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
  const fs = fileContext()
  const a = await assetFiles.readArray(fs, '/分析/亮度.npy')
  const images = []
  for (const path of ['/mark.png', '/mark.jpg', '/mark.webp', '/gray.png']) {
    const { data, width, height } = await assetFiles.frame(fs, path)
    images.push({
      path,
      width,
      height,
      marker: data[4 * (64 * 6 + 6) + 1],
      bottom: data[4 * (64 * 42 + 6) + 1],
    })
  }
  const gray = assetFiles.stat(fs, '/gray.webm')
  for (const i of [2, 0, 1]) {
    const { layout, data } = await assetFiles.frame(fs, '/gray.webm', i, 'gray8')
    if (
      layout !== 'gray8' ||
      data.length !== 65 * 47 ||
      data.some((v, j) => v !== (j + 37 * i) % 256)
    )
      throw Error('Gray8 mismatch at ' + i)
  }
  const videos = []
  for (const item of assetFiles.list(fs, '/').filter((i) => i.path.startsWith('/clip.'))) {
    const reds = []
    for (const n of [0, 45, 89])
      reds.push((await assetFiles.frame(fs, item.path, n)).data[4 * (64 * 24 + 32)])
    videos.push({ meta: assetFiles.stat(fs, item.path), reds })
  }
  return {
    images,
    gray,
    videos,
    dtype: a.dtype,
    shape: a.shape,
    data: Array.from(a.data),
    text: (await assetFiles.readText(fs, '/正文.md')).content,
    json: (await assetFiles.readText(fs, '/分析/切点.json')).content,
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
  const fs = fileContext()
  const store = useUnifiedStore()
  await assetFiles.mkdir(fs, '/a/b', true)
  await store.addTrackWithHistory('audio')
  const tracks = store.tracks.length
  const path = '/a/b/é.md'
  const created = await assetFiles.write(fs, '/a/b/ e\u0301.md ', 'old')
  const entry = resolveLibraryEntry(path)
  if (entry.kind !== 'asset') throw Error('text missing')
  const intermediate = await store.saveTextContent(entry.asset.id, 'intermediate', {
    expectedRevision: created.revision,
  })
  const overwrite = await assetFiles.write(fs, '/A/B/É.md', 'override')
  const stale = await store.saveTextContent(entry.asset.id, 'stale', {
    expectedRevision: created.revision,
  })
  const same = await assetFiles.write(fs, path, 'override')
  await store.undo()
  const undone = tracks - store.tracks.length
  const appended = await Promise.all(
    ['1', '2'].map((text) => assetFiles.edit(fs, path, [{ op: 'append', text }])),
  )
  await store.redo()
  const text = (await assetFiles.readText(fs, path)).content
  const history = {
    undone,
    redone: store.tracks.length === tracks,
    text,
    intermediate: intermediate.success,
    stale: !stale.success && stale.code,
    same: !same.changed && same.revision === overwrite.revision,
    writes: [created, overwrite, same, ...appended].map((result) => result.changed),
  }
  await assetFiles.rename(fs, path, '/new.md')
  await assetFiles.write(fs, '/other.txt', 'file')
  await assetFiles.write(fs, '/a/other.txt', 'duplicate')
  const conflict = await failure(() => assetFiles.move(fs, ['/new.md', '/other.txt'], '/a'))
  if (assetFiles.stat(fs, '/new.md').kind !== 'file') throw Error('partial move')
  await assetFiles.remove(fs, '/a/other.txt', { confirm: true })
  await assetFiles.move(fs, ['/new.md', '/other.txt'], '/a')
  await store.undo()
  await assetFiles.remove(fs, '/new.md')
  const before = assetFiles.stat(fs, '/new.md')
  await assetFiles.remove(fs, '/new.md', { confirm: true })
  const recreated = await assetFiles.write(fs, '/new.md', 'new')
  const effect = await assetFiles.createEffect(fs, '/fx')
  const dir = resolveLibraryEntry(effect.path)
  if (dir.kind !== 'directory') throw Error('missing effect')
  await customEffectPackageRepository.readPackage(dir.directory.id)
  const nested = await failure(() => assetFiles.createEffect(fs, '/fx/inner'))
  const script = await failure(() => assetFiles.script(fs, '/fx/main.js'))
  await save()
  return { history, conflict, before: before.path, recreated: recreated.action, nested, script }
}
export async function invalidFiles() {
  const fs = fileContext()
  await assetFiles.write(fs, '/ok.txt', 'saved')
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
  const fs = fileContext()
  const projectId = useUnifiedStore().projectId
  await assetFiles.write(fs, '/ok.txt', 'updated')
  return {
    text: (await assetFiles.readText(fs, '/ok.txt')).content,
    statuses: assetFiles.list(fs).map((i) => i.status),
    orphan: await fileSystemService.readFile(
      fileSystemService.paths.getAssetsDirPath(projectId) + '/orphan.txt',
    ),
  }
}

export async function authorization() {
  const store = useUnifiedStore()
  const fs = fileContext()
  const restricted = fileContext({
    allow: (op, path) => op !== 'execute' && !path.includes('hidden'),
    document: async (p) => (p === '/__internal__/readme' ? 'sample' : null),
  })
  await assetFiles.write(fs, '/visible.js', 'line1\nline2\n')
  await assetFiles.write(fs, '/hidden.txt', 'line2')
  await assetFiles.writeArray(fs, '/a.npy', {
    dtype: 'uint8',
    shape: [1],
    data: new Uint8Array([11]),
  })
  const snapshot = await assetFiles.script(fs, '/visible.js')
  const page = await assetFiles.readText(restricted, '/visible.js', { offset: 2, limit: 1 })
  const hits = await assetFiles.search(restricted, 'line2')
  const denied = await failure(() => assetFiles.script(restricted, '/visible.js'))
  const protectedPath = await failure(() =>
    assetFiles.write(restricted, '/ __INTERNAL__ /readme.txt', 'x'),
  )
  const doc = await assetFiles.readText(restricted, '/__internal__/readme')
  const names = assetFiles
    .list(restricted)
    .map((e) => e.path)
    .sort()
  await assetFiles.write(fs, '/visible.js', 'different')
  const file = new File(['\ufeffa\r\nb\n'], 'source.md')
  await assetPersistenceService.importFile({ file, targetDirectoryId: store.currentDir!.id })
  const original = (await assetFiles.readText(fs, '/source.md')).content
  const mixed = await assetFiles.readText(fs, '/source.md', { offset: 2 })
  const bytes = await assetFiles.write(fs, '/full.txt', 'é'.repeat(512 * 1024))
  const over = await failure(() => assetFiles.write(fs, '/full.txt', 'é'.repeat(512 * 1024) + 'z'))
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>'
  await assetFiles.write(fs, '/source.svg', svg)
  await assetPersistenceService.importFile({
    file: new File([svg], 'image.svg', { type: 'image/svg+xml' }),
    targetDirectoryId: store.currentDir!.id,
    familyHint: 'media',
  })
  const blocked = await failure(() => assetFiles.write(fs, '/image.svg', 'bad'))
  const canvas = new OffscreenCanvas(16, 16)
  canvas.getContext('2d')!.fillRect(0, 0, 16, 16)
  const blob = await canvas.convertToBlob({ type: 'image/png' })
  const attach = fileContext({
    original: async (id) =>
      id === 'original' ? new File([blob], 'attached.png', { type: 'image/png' }) : null,
  })
  await assetFiles.importAttachment(attach, 'original', '/')
  const copy = await assetFiles.importAttachment(attach, 'original', '/')
  const preview = await failure(() => assetFiles.importAttachment(attach, 'preview', '/'))
  const other = await failure(() => assetFiles.importAttachment(attach, 'other-session', '/'))
  return {
    original,
    over,
    bytes: bytes.byteLength,
    names,
    hits,
    page: page.content,
    mixed,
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
  const fs = fileContext()
  const cfg = { width: 64, height: 48, fps: 30 as const }
  const extension = await failure(() => assetFiles.createVideo(fs, '/clip.mp4', cfg))
  const gray = { ...cfg, pixelFormat: 'gray8' } as const
  const badChannel = await assetFiles.createVideo(fs, '/channel.webm', gray)
  const channel = await failure(() => badChannel.write(picture(0)))
  const badLength = await assetFiles.createVideo(fs, '/length.webm', gray)
  const length = await failure(() =>
    badLength.write({ ...picture(0), layout: 'gray8', data: new Uint8Array(64 * 48 - 1) }),
  )
  const empty = await assetFiles.createVideo(fs, '/empty.webm', cfg)
  const emptyError = await failure(() => empty.finish())
  const writer = await assetFiles.createVideo(fs, '/bad.webm', cfg)
  const mismatch = await failure(() => writer.write({ ...picture(20), width: 16 }))
  await writer.abort()
  await writer.abort()
  const again = await failure(() => writer.write(picture(1)))
  const cancellation = new AbortController()
  const interrupted = fileContext({ signal: cancellation.signal })
  const cancelled = await assetFiles.createVideo(interrupted, '/cancel.webm', cfg)
  await cancelled.write(picture(10))
  cancellation.abort()
  await cancelled.abort()
  const video = await assetFiles.createVideo(fs, '/same.webm', cfg)
  await video.write(picture(90))
  await assetFiles.mkdir(fs, '/same.webm')
  const conflict = await failure(() => video.finish())
  const first = assetFiles.writeImage(fs, '/same.png', picture(70))
  const second = assetFiles.writeImage(fs, '/same.png', picture(120))
  const imageRace = await Promise.allSettled([first, second])
  const memory = await failure(() =>
    assetFiles.writeImage(fileContext({ memory: () => 1 }), '/large.png', picture(40)),
  )
  const storage = await failure(() =>
    assetFiles.writeArray(fileContext({ storage: () => 1 }), '/large.npy', {
      dtype: 'float64',
      data: new Float64Array(1),
      shape: [1],
    }),
  )
  let allowed = true
  const changed = fileContext({ allow: () => allowed })
  const pending = assetFiles.writeImage(changed, '/expired.png', picture(20))
  allowed = false
  const expired = await failure(() => pending)
  const pendingVideo = await assetFiles.createVideo(fs, '/pending.webm', cfg)
  await pendingVideo.write(picture(128))
  await pendingVideo.abort()
  const staging = await fileSystemService.listDirectory('.lightcut-staging')
  const remaining = assetFiles
    .list(fileContext())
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
  const fs = fileContext()
  const store = useUnifiedStore()
  await assetFiles.writeImage(fs, '/poster.png', picture(160))
  const asset = resolveLibraryEntry('/poster.png')
  if (asset.kind !== 'asset') throw Error('Missing image')
  const video = store.tracks.find((t) => t.type === 'video')!
  await useTimelineItemOperations().createTimelineItemFromMediaItem(asset.asset.id, 0, video.id)
  const clip = store.timelineItems[0]!
  await store.ensureTimelineItemResolved(clip.id)
  await store.splitTimelineItemAtTimeWithHistory(clip.id, [45])
  const afterSplit = store.timelineItems.length
  await assetFiles.write(fs, '/keep.txt', 'one')
  await assetFiles.write(fs, '/keep.txt', 'two')
  await assetFiles.edit(fs, '/keep.txt', [{ op: 'append', text: 'three' }])
  await store.undo()
  const afterUndo = store.timelineItems.length
  const text = await assetFiles.readText(fs, '/keep.txt')
  await assetFiles.write(fs, '/keep.txt', 'four')
  await store.redo()
  return {
    afterSplit,
    afterUndo,
    afterRedo: store.timelineItems.length,
    text: text.content,
    latest: (await assetFiles.readText(fs, '/keep.txt')).content,
  }
}

export async function storageErrors() {
  const store = useUnifiedStore()
  const fs = fileContext()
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
    error = await failure(() => assetFiles.write(fs, '/lost.md', 'not published'))
  } finally {
    fileSystemService.writeFile = write
  }
  const after = await fileSystemService.listDirectory(path)
  let quota
  try {
    fileSystemService.writeFile = async () => {
      throw new DOMException('Device full', 'QuotaExceededError')
    }
    quota = await failure(() => assetFiles.write(fs, '/full.txt', 'quota'))
  } finally {
    fileSystemService.writeFile = write
  }
  const budget = await failure(() =>
    assetFiles.write(fileContext({ storage: () => 1 }), '/over.txt', 'text'),
  )
  const denyObject = fileContext({ allow: (_op, _path, _format, input) => input !== 'json' })
  const denied = await failure(() => assetFiles.write(denyObject, '/input.json', { test: true }))
  await assetFiles.write(denyObject, '/input.json', '{}')
  await assetFiles.write(fs, '/ok.txt', 'retained')
  const controller = new AbortController()
  const session = fileContext({ signal: controller.signal })
  const pending = assetFiles.writeImage(session, '/cancel.png', picture(45))
  controller.abort()
  const cancellation = await failure(() => pending)
  const expired = fileContext()
  await assetPersistenceService.initialize('another-project')
  const switched = await failure(() => assetFiles.write(expired, '/ok.txt', 'wrong project'))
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
  await assetFiles.write(fileContext(), '/draft.txt', 'one')
}
export async function savedText() {
  return (await assetFiles.readText(fileContext(), '/draft.txt')).content
}

const svgPath = '/logo.svg'
const svgSource = (color: string, width = 32) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="16">\n<rect width="100%" height="100%" fill="${color}"/>\n</svg>`

export async function createManagedSvg() {
  await assetFiles.write(fileContext(), svgPath, svgSource('red'))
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
  const fs = fileContext()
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
  const blue = (await assetFiles.frame(fs, path)).data[2]
  const content = svgSource('lime', 64)
  const [updated, created] = await scriptResults(
    `
    outputText(fs.write(options.path,options.content))
    outputText(fs.write('/new.svg',options.content))
  `,
    { path, content },
  )
  const noChange = await assetFiles.write(fs, path, content)
  const snapshot = await assetFiles.readText(fs, path)
  const clipFrame = clip.runtime.clipRuntime?.peekVisualFrame(0)?.imageBitmap
  const canvas = new OffscreenCanvas(1, 1)
  const ctx = canvas.getContext('2d')!
  if (!clipFrame) throw Error('Missing clip frame')
  ctx.drawImage(clipFrame, 0, 0)
  const denied = fileContext({ allow: (_op, _path, format) => format !== 'media.svg' })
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
    hits: (await assetFiles.search(fs, 'lime')).length,
    denied: await failure(() => assetFiles.write(denied, path, content)),
    deniedRead: await failure(() => assetFiles.readText(denied, path)),
    deniedSearch: (await assetFiles.search(denied, 'lime')).length,
    sameClip: clip.mediaItemId === asset.id && timeRange === JSON.stringify(clip.timeRange),
    clipGreen: ctx.getImageData(0, 0, 1, 1).data[1],
    clipWidth: clipFrame.width,
  }
  await save()
  return result
}

export async function inspectSvg() {
  const fs = fileContext()
  const entry = resolveLibraryEntry(svgPath)
  if (entry.kind !== 'asset') throw Error('Missing image')
  const pixels = await assetFiles.frame(fs, svgPath)
  return {
    id: entry.asset.id,
    stat: assetFiles.stat(fs, svgPath),
    source: (await assetFiles.readText(fs, svgPath)).content,
    color: [...pixels.data.slice(0, 4)],
    storage: entry.asset.content.storageKind,
  }
}

export async function svgFailures() {
  const fs = fileContext()
  await assetFiles.write(fs, svgPath, svgSource('red'))
  const before = await inspectSvg()
  const rejected = await failure(() =>
    assetFiles.edit(fs, svgPath, [{ op: 'delete', startLine: 3, endLine: 3 }]),
  )
  const invalid = await failure(() => assetFiles.write(fs, '/broken.svg', '<svg>'))
  const limited = fileContext({ memory: () => 1024 })
  const budget = await failure(() =>
    assetFiles.write(limited, '/huge.svg', svgSource('lime', 4000)),
  )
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
    rollback = await failure(() => assetFiles.write(fs, svgPath, svgSource('lime', 64)))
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
    files: assetFiles.list(fs).map((item) => item.path),
  }
}

export async function editLinkedSvg() {
  const fs = fileContext()
  const before = await assetFiles.readText(fs, svgPath)
  const same = await assetFiles.write(fs, svgPath, before.content)
  const after = await assetFiles.write(fs, svgPath, svgSource('lime', 64))
  await save()
  return { same: same.changed, changed: after.changed, image: await inspectSvg() }
}

export async function packageSvg() {
  const fs = fileContext()
  const effect = await assetFiles.createEffect(fs, '/badge')
  const dir = resolveLibraryEntry(effect.path)
  if (dir.kind !== 'directory') throw Error('Missing effect')
  const source =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="red"/></svg>'
  const path = effect.path + '/icon.svg'
  await assetFiles.write(fs, path, source)
  const configPath = effect.path + '/config.json'
  const config = JSON.parse((await assetFiles.readText(fs, configPath)).content)
  config.files.push('icon.svg')
  await assetFiles.write(fs, configPath, config)
  await assetFiles.write(fs, path, source.replace('red', 'blue'))
  const result = await customEffectPackageRepository.readPackage(dir.directory.id)
  const image = result.files['icon.svg']
  if (!(image instanceof Uint8Array)) throw Error('Expected SVG image bytes')
  return {
    matched: new TextDecoder().decode(image) === source.replace('red', 'blue'),
    blue: (await assetFiles.frame(fs, path)).data[2],
  }
}

export async function cancelLibraryQueue() {
  const { withProjectLibraryLock } = await import('@/core/directory/libraryLock')
  const store = useUnifiedStore()
  const scope = store.captureLibraryContext()
  const fs = fileContext()
  await assetFiles.writeArray(fs, '/a.npy', {
    dtype: 'uint8',
    shape: [1],
    data: new Uint8Array([7]),
  })
  await assetFiles.write(fs, '/keep.txt', 'old')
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
    const pending = fileContext({ signal: controller.signal })
    try {
      const operation =
        action === 'rename'
          ? assetFiles.rename(pending, '/a.npy', '/b.npy')
          : action === 'delete'
            ? assetFiles.remove(pending, '/a.npy', { confirm: true })
            : assetFiles.write(pending, '/keep.txt', 'new')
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
    }
  }
  await save()
  return { outcomes, historyDelta: store.getHistorySummary().commands.length - history }
}

export async function inspectLibraryQueue() {
  const fs = fileContext()
  return {
    number: (await assetFiles.readArray(fs, '/a.npy')).data[0],
    body: (await assetFiles.readText(fs, '/keep.txt')).content,
    paths: assetFiles
      .list(fs)
      .map((x) => x.path)
      .sort(),
  }
}

export async function cancelLibraryGroups() {
  const fs = fileContext()
  await assetFiles.mkdir(fs, '/folder')
  await assetFiles.write(fs, '/folder/one.txt', 'one')
  await assetFiles.write(fs, '/folder/two.txt', 'two')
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
    await assetFiles
      .remove(fileContext({ signal: first.signal }), '/folder', { confirm: true, recursive: true })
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
    await assetFiles
      .createEffect(fileContext({ signal: second.signal }), '/incomplete')
      .catch((error) => {
        if (error !== second.signal.reason) throw error
      })
  } finally {
    assetPersistenceService.createTextAsset = create
  }
  const incomplete = assetFiles.list(fs).some((x) => x.path === '/incomplete')
  // 另一个调用在失败清理开始前已移除旧目录，并用同一路径创建了自己的文件。
  const replaced = new AbortController()
  try {
    assetPersistenceService.createTextAsset = async function (request) {
      const old = await create.call(this, request)
      assetPersistenceService.createTextAsset = create
      replaced.abort()
      await assetFiles.remove(fs, '/replacement', { confirm: true, recursive: true })
      await assetFiles.mkdir(fs, '/replacement')
      await assetFiles.write(fs, '/replacement/other.txt', 'unrelated')
      return old
    }
    await assetFiles
      .createEffect(fileContext({ signal: replaced.signal }), '/replacement')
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
  const fs = fileContext()
  const remaining = assetFiles.list(fs, '/folder')
  return {
    count: remaining.length,
    remaining: (await assetFiles.readText(fs, remaining[0]!.path)).content,
    other: (await assetFiles.readText(fs, '/replacement/other.txt')).content,
  }
}

export async function cancelEncoding(
  phase: 'start' | 'add' | 'finalize' | 'verify' | 'publishing' | 'registered',
) {
  const { Output, VideoSampleSource, Input } = await import('mediabunny')
  const controller = new AbortController()
  const fs = fileContext({ signal: controller.signal })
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
      const writer = await assetFiles.createVideo(fs, path, { width: 64, height: 48, fps: 30 })
      try {
        await writer.write(picture(65))
        await writer.finish()
      } finally {
        await writer.abort()
      }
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
  } finally {
    Output.prototype.start = start
    VideoSampleSource.prototype.add = add
    Output.prototype.finalize = finalize
    Input.prototype.getPrimaryVideoTrack = track
    assetPersistenceService.importFile = register
    releasePublisher.resolve()
    if (phase !== 'registered' && phase !== 'publishing') gate.reject(Error('late encoder failure'))
  }
  const check = fileContext()
  const next = await assetFiles.createVideo(check, '/next.webm', { width: 64, height: 48, fps: 30 })
  await next.abort()
  const found = assetFiles.list(check).some((item) => item.path === path)
  if (found) {
    const entry = resolveLibraryEntry(path)
    if (entry.kind === 'asset') await useUnifiedStore().waitForMediaItemReady(entry.asset.id)
    await save()
  }
  return { found, staging: (await fileSystemService.listDirectory('.lightcut-staging')).length }
}
export async function readRegisteredVideo() {
  const result = await assetFiles.frame(fileContext(), '/registered.webm', 0)
  return [result.width, result.height]
}
