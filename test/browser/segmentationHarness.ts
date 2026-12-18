import { Input, WEBM, BlobSource, EncodedPacketSink } from 'mediabunny'
import { FileSystemService } from '@/core/filesystem/core/FileSystemService'
import { OPFSAdapter } from '@/core/filesystem/adapters/OPFSAdapter'
import { FileSystemAccessAdapter } from '@/core/filesystem/adapters/FileSystemAccessAdapter'
import {
  openSubjectMask,
  writeSubjectMask,
  mergeMaskDraft,
  publishMask,
} from '@/core/segmentation/storage'
import { readMaskPlane } from '@/core/segmentation/frames'
import { hashBlob } from '@/core/utils/hashBlob'
import { checkMaskWebM } from '@/core/segmentation/codec'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

async function reject(run: () => Promise<unknown>) {
  try {
    await run()
  } catch {
    return
  }
  throw new Error('Expected rejection')
}

export async function exercise(
  mode: 'opfs' | 'directory',
  width: number,
  height: number,
  count: number,
) {
  // 在隔离的浏览器上下文里将真实目录句柄传给本地目录适配器，无需操作系统弹窗。
  const fs = new FileSystemService(
    mode === 'opfs'
      ? new OPFSAdapter({ workspaceId: 'mask-tests' })
      : Object.assign(new FileSystemAccessAdapter(), {
          workspaceKey: 'test',
          workspaceHandle: await navigator.storage.getDirectory(),
        }),
  )
  const projectId = 'p'
  const context = { projectId, workspaceKey: fs.workspaceKey, assertActive() {} }
  await fs.createDirectory('projects/p')
  const pixels = (i: number) => {
    const data = new Uint8Array(width * height)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) data[y * width + x] = (x + 3 * y + 17 * i) & 255
    return data
  }
  function check(alpha: Uint8Array | undefined, index: number) {
    const expected = pixels(index)
    if (alpha?.length !== expected.length || expected.some((v, i) => v !== alpha[i]))
      throw Error('wrong pixels ' + index)
  }
  function* frames() {
    for (let i = 0; i < count; i++) yield pixels(i)
  }
  const draft = {
    id: 'a',
    name: 'A',
    type: 'portrait' as const,
    startFrame: 0,
    endFrame: count,
    width,
    height,
    frames: frames(),
  }
  const start = performance.now()
  const steps: string[] = []
  const record = await writeSubjectMask(context, 'media', draft, undefined, fs, ({ stage }) => {
    if (steps.at(-1) !== stage) steps.push(stage)
  })
  if (steps.join() !== 'encode,finalize,check,publish')
    throw Error('unexpected save steps ' + steps)
  const saved = performance.now()
  const path = fs.paths.getSubjectMaskPath(projectId, 'media', record.dataHash)
  const blob = await fs.readFileAsBlob(path)
  if (count === 61) {
    const input = new Input({ source: new BlobSource(blob), formats: [WEBM] })
    try {
      const track = await input.getPrimaryVideoTrack()
      const keys = []
      for await (const packet of new EncodedPacketSink(track!).packets(undefined, undefined, {
        metadataOnly: true,
      })) {
        if (packet.type === 'key') keys.push(Math.round(packet.timestamp * 30))
      }
      if (keys.join(',') !== '0,15,30,45,60') throw Error('unexpected keyframes: ' + keys)
      const wrongRange = new VideoFrame(new Uint8Array(24), {
        format: 'I420',
        timestamp: 0,
        codedWidth: 4,
        codedHeight: 4,
        colorSpace: { matrix: 'bt709', primaries: 'bt709', transfer: 'bt709', fullRange: true },
      })
      try {
        await reject(() => readMaskPlane(wrongRange))
      } finally {
        wrongRange.close()
      }
    } finally {
      input.dispose()
    }
  }
  const reader = await openSubjectMask(context, 'media', record, undefined, fs)
  const { runtime } = reader
  const seekMs: number[] = []
  const order =
    count > 61
      ? [0, 2, 300, 29, count - 1, 717, 15, 614, 47, 900, 182, 907, 1481, 333, 101]
      : count >= 61
        ? [0, 2, 1, 15, 14, 60, 30, 45, 45, 16, 31, 29, 3, 59, count - 1]
        : [0]
  try {
    await runtime.prepare()
    for (const i of order) {
      const before = performance.now()
      const frame = await runtime.waitVisualFrame(i)
      seekMs.push(performance.now() - before)
      check(frame?.maskPlane?.alpha, i)
      let preview = runtime.peekVisualFrame(i)
      while (preview?.frameNumber !== i) {
        if (performance.now() - before > 3000) throw Error('preview timeout ' + i)
        await new Promise((resolve) => setTimeout(resolve, 5))
        preview = runtime.peekVisualFrame(i)
      }
      check(preview.maskPlane?.alpha, i)
    }
    let n = 0
    for await (const frame of runtime.iterateVisualFrames(order)) {
      check((await readMaskPlane(frame.videoFrame!)).alpha, order[n++]!)
    }
    if (n !== order.length) throw Error('short iteration')
    if (count === 61) {
      const patch = mergeMaskDraft(record, reader, {
        ...draft,
        startFrame: 14,
        endFrame: 16,
        frames: [new Uint8Array(width * height), new Uint8Array(width * height).fill(255)],
      })
      const changed = await writeSubjectMask(context, 'media', patch, undefined, fs)
      const updated = await openSubjectMask(context, 'media', changed, undefined, fs)
      try {
        for (let i = 0; i < count; i++) {
          const alpha = (await updated.runtime.waitVisualFrame(i))!.maskPlane!.alpha
          if (i === 14 || i === 15) {
            if (!alpha.every((v) => v === (i === 14 ? 0 : 255))) throw Error('wrong replacement')
          } else check(alpha, i)
        }
      } finally {
        await updated.dispose()
      }
    }
  } finally {
    await reader.dispose()
  }
  const dimensions = { width, height, count }
  // 冷启动编码器自测已完成。保存前检查只应读取第一帧的像素，与片长无关。
  const copyTo = VideoFrame.prototype.copyTo
  let reads = 0
  VideoFrame.prototype.copyTo = function (...args) {
    reads++
    return copyTo.apply(this, args)
  }
  const beforeCheck = performance.now()
  try {
    await checkMaskWebM(blob, dimensions)
  } finally {
    VideoFrame.prototype.copyTo = copyTo
  }
  const checkMs = performance.now() - beforeCheck
  if (reads !== 1) throw Error('unexpected pixel reads during file check: ' + reads)
  if (count <= 61) {
    if ((await hashBlob(blob)) !== record.dataHash) throw Error('wrong file hash')
    steps.length = 0
    const hash = await publishMask(
      context,
      'media',
      blob,
      dimensions,
      undefined,
      ({ stage }) => steps.push(stage),
      fs,
    )
    if (hash !== record.dataHash || steps.join() !== 'check,publish')
      throw Error('unexpected direct save')
    await reject(() => checkMaskWebM(blob.slice(0, Math.floor(blob.size / 2)), dimensions))
    for (const mismatch of [
      { width: width + 1 },
      { height: height + 1 },
      { count: count - 1 },
      { count: count + 1 },
    ]) {
      await reject(() =>
        publishMask(
          context,
          'media',
          blob,
          { ...dimensions, ...mismatch },
          undefined,
          undefined,
          fs,
        ),
      )
    }
    await reject(() => checkMaskWebM(blob, dimensions, AbortSignal.abort()))
    await reject(() => writeSubjectMask(context, 'media', { ...draft, frames: [] }, undefined, fs))
    const controller = new AbortController()
    function* interrupted() {
      yield pixels(0)
      controller.abort()
      yield pixels(1)
    }
    await reject(() =>
      writeSubjectMask(
        context,
        'media',
        { ...draft, frames: interrupted() },
        controller.signal,
        fs,
      ),
    )
    await checkMaskWebM(await fs.readFileAsBlob(path), dimensions)
    await fs.writeFile(path, blob.slice(0, 32), context)
    await reject(() => openSubjectMask(context, 'media', record, undefined, fs))
    if (
      (await fs.listDirectory(fs.paths.getSegmentationDirPath(projectId))).some((f) =>
        f.name.endsWith('.tmp'),
      )
    )
      throw Error('draft leaked')
  }
  return {
    mode,
    width,
    height,
    count,
    bytes: blob.size,
    saveMs: saved - start,
    checkMs,
    seekMs,
    userAgent: navigator.userAgent,
  }
}

export async function exerciseProject(mediaId?: string) {
  const { importVideo } = await import('./opfsHarness')
  const { assetPersistenceService } = await import('@/core/asset/persistence')
  const { useUnifiedStore } = await import('@/core/unifiedStore')
  const { saveMaskRange } = await import('@/core/segmentation/save')
  const id = mediaId ?? (await importVideo()).mediaId
  const store = useUnifiedStore()
  await store.ensureMediaReady(id)
  const asset = store.getMediaItem(id)!
  const context = assetPersistenceService.captureContext()
  if (!mediaId) {
    const patch = {
      id: 'mask',
      type: 'object' as const,
      name: 'subject',
      width: 64,
      height: 48,
      startFrame: 3,
      endFrame: 6,
      prompts: [
        { kind: 'keep' as const, frame: 3, x: 0.5, y: 0.5 },
        { kind: 'exclude' as const, frame: 5, x: 0.75, y: 0.75 },
      ],
      frames: [0, 127, 255].map((x) => new Uint8Array(64 * 48).fill(x)),
    }
    const initial = await saveMaskRange(asset, context, undefined, patch)
    const updated = await saveMaskRange(asset, context, initial, {
      ...patch,
      startFrame: 4,
      endFrame: 5,
      prompts: [],
      frames: [new Uint8Array(64 * 48).fill(89)],
    })
    await assetPersistenceService.commitSubjectMask(asset, context, updated, {
      ...updated,
      name: 'renamed',
    })
    await reject(() =>
      assetPersistenceService.commitSubjectMask(asset, context, initial, undefined),
    )
    if (!(await assetPersistenceService.saveMeta(asset, context)))
      throw Error('metadata save failed')
  }
  const record = asset.metadata?.subjectMasks?.[0]
  if (!record) throw Error('missing asset mask')
  const reader = await openSubjectMask(context, id, record)
  try {
    const values = []
    for (let i = 0; i < 3; i++)
      values.push((await reader.runtime.waitVisualFrame(i))?.maskPlane?.alpha[0])
    return {
      id,
      name: record.name,
      hash: record.dataHash,
      values,
      prompts: record.prompts?.map((p) => p.frame),
    }
  } finally {
    await reader.dispose()
  }
}

export async function checkPixels() {
  const { assetPersistenceService } = await import('@/core/asset/persistence')
  const { saveMaskRange } = await import('@/core/segmentation/save')
  const { useUnifiedStore } = await import('@/core/unifiedStore')
  const store = useUnifiedStore()
  const item = store.getTimelineItem('tracking')!
  const asset = store.getMediaItem(item.mediaItemId)!
  const context = assetPersistenceService.captureContext()
  const mask = await saveMaskRange(asset, context, undefined, {
    id: 'first',
    type: 'portrait',
    name: 'First',
    startFrame: 4,
    endFrame: 7,
    width: 64,
    height: 48,
    frames: [0, 255, 0].map((x) => new Uint8Array(64 * 48).fill(x)),
  })
  const bind = { maskId: mask.id, enabled: true }
  await store.setSubjectMaskWithHistory(item.id, bind)
  const runtime = item.runtime.clipRuntime!
  await runtime.prepare()
  for (const i of [0, 1, 3, 2, 0]) {
    let frame = runtime.peekVisualFrame(i)
    for (let n = 0; n < 100 && frame?.frameNumber !== i; n++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      frame = runtime.peekVisualFrame(i)
    }
    if (
      !frame ||
      frame.frameNumber !== i ||
      frame.maskPlane?.alpha[0] !== [0, 255, 0, undefined][i]
    )
      throw Error(
        'Wrong preview ' +
          i +
          ' ' +
          frame?.frameNumber +
          ' ' +
          frame?.maskPlane?.alpha[0] +
          ' ' +
          item.runtime.maskError,
      )
  }
  async function red(blob: Blob) {
    const bitmap = await createImageBitmap(blob)
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
    ctx.drawImage(bitmap, 0, 0)
    bitmap.close()
    return ctx.getImageData(ctx.canvas.width / 2, ctx.canvas.height / 2, 1, 1).data[0]
  }
  const pixels = await Promise.all((await store.captureTimelineFrames([0, 1, 3])).map(red))
  await store.setSubjectMaskWithHistory(item.id, {
    ...bind,
    invert: true,
    featherPx: 3,
    expandPx: -2,
  })
  pixels.push(await red((await store.captureTimelineFrames([1]))[0]))
  await store.splitTimelineItemAtTimeWithHistory(item.id, [2])
  if (store.timelineItems.length !== 2 || store.timelineItems.some((c) => !c.subjectMask?.invert))
    throw Error('split failed')
  await store.setSubjectMaskWithHistory(store.timelineItems[0].id, bind)
  if (!store.timelineItems[1].subjectMask?.invert) throw Error('split settings shared')
  await store.undo()
  await store.undo()
  await store.duplicateTimelineItemWithHistory(item.id)
  const copy = store.timelineItems.find((c) => c.id !== item.id)!
  if (!copy.subjectMask?.invert) throw Error('copy lost binding')
  await store.setSubjectMaskWithHistory(copy.id, bind)
  if (!store.getTimelineItem(item.id)?.subjectMask?.invert) throw Error('copy shares settings')
  const next = await saveMaskRange(asset, context, mask, {
    ...mask,
    width: 64,
    height: 48,
    frames: [255, 0, 255].map((x) => new Uint8Array(64 * 48).fill(x)),
  })
  const changed = await Promise.all((await store.captureTimelineFrames([0, 4])).map(red))
  if (changed[0] > 15 || changed[1] < 180)
    throw Error('shared mask did not update independently ' + changed)
  // 同一个文件被第二条轨道以不同的时间偏移读取，两条解码游标须保持独立。
  const existing = new Set(store.tracks.map((t) => t.id))
  await store.addTrackWithHistory('video')
  const secondTrack = store.tracks.find((t) => !existing.has(t.id))!
  await store.duplicateTimelineItemWithHistory(copy.id, 1, secondTrack.id)
  const overlapping = await Promise.all((await store.captureTimelineFrames([1, 2, 1])).map(red))
  if (overlapping[0] < 180 || overlapping[1] > 15 || overlapping[2] < 180)
    throw Error('concurrent read mismatch ' + overlapping)
  await assetPersistenceService.commitSubjectMask(asset, context, next, undefined)
  await reject(() => store.captureTimelineFrames([1]))
  return pixels
}

export async function exportMasks() {
  const { assetPersistenceService } = await import('@/core/asset/persistence')
  const { saveMaskRange } = await import('@/core/segmentation/save')
  const { useUnifiedStore } = await import('@/core/unifiedStore')
  const { ExportManager } = await import('@/core/utils/projectExporter')
  const { MP4, VideoSampleSink, QUALITY_MEDIUM } = await import('mediabunny')
  const store = useUnifiedStore()
  const clip = store.getTimelineItem('tracking')!
  const asset = store.getMediaItem(clip.mediaItemId)!
  const context = assetPersistenceService.captureContext()
  const patch = {
    id: 'export',
    type: 'portrait' as const,
    name: 'Export',
    width: 64,
    height: 48,
    startFrame: 4,
    endFrame: 8,
  }
  let mask = await saveMaskRange(asset, context, undefined, {
    ...patch,
    frames: [0, 255, 0, 255].map((x) => new Uint8Array(64 * 48).fill(x)),
  })
  await store.setSubjectMaskWithHistory(clip.id, { maskId: mask.id, enabled: true })
  const result = []
  for (const fps of [30, 60]) {
    const manager = new ExportManager({
      exportType: 'video',
      frameRate: fps,
      videoWidth: 320,
      videoHeight: 180,
      projectName: 'mask',
      timelineItems: store.timelineItems,
      tracks: store.tracks,
      getMediaItem: store.getMediaItem,
      videoQuality: QUALITY_MEDIUM,
      audioQuality: QUALITY_MEDIUM,
    })
    if (fps === 30)
      mask = await saveMaskRange(asset, context, mask, {
        ...patch,
        frames: [255, 0, 255, 0].map((x) => new Uint8Array(64 * 48).fill(x)),
      })
    const bytes = await manager.export()
    const input = new Input({
      source: new BlobSource(new Blob([new Uint8Array(bytes)])),
      formats: [MP4],
    })
    try {
      const sink = new VideoSampleSink((await input.getPrimaryVideoTrack())!)
      const ctx = new OffscreenCanvas(320, 180).getContext('2d')!
      for (const frame of [0, 1, 2, 3]) {
        const sample = await sink.getSample(frame / 30 + 0.5 / fps)
        if (!sample) throw Error('missing export sample')
        sample.draw(ctx, 0, 0)
        sample.close()
        result.push(ctx.getImageData(160, 90, 1, 1).data[0] > 120)
      }
    } finally {
      input.dispose()
    }
  }
  return result
}

export async function attachImage(jpeg?: string) {
  const { useUnifiedStore } = await import('@/core/unifiedStore')
  const { createMediaFileImportService } = await import(
    '@/core/media-import/MediaFileImportService'
  )
  const { setupTimelineItemBunny } = await import('@/core/bunnyUtils/timelineItemSetup')
  const store = useUnifiedStore()
  const canvas = new OffscreenCanvas(151, 93)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#c5462d'
  ctx.fillRect(30, 12, 80, 60)
  const asset = await createMediaFileImportService(store).importFile(
    jpeg
      ? new File([Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0))], 'dog.jpg', {
          type: 'image/jpeg',
        })
      : new File([await canvas.convertToBlob()], 'still.png', { type: 'image/png' }),
    undefined,
    { waitUntilReady: true },
  )
  const original = store.getTimelineItem('tracking')!
  const clip = {
    ...original,
    id: 'still',
    mediaType: 'image' as const,
    mediaItemId: asset.id,
    runtime: { isInitialized: true },
    timeRange: { timelineStartTime: 4, timelineEndTime: 124, clipStartTime: 0, clipEndTime: 120 },
  }
  await setupTimelineItemBunny(clip, asset)
  await store.addTimelineItem(clip)
  await store.ensureTimelineItemReady(clip.id)
  store.selectTimelineSelection('clip:still')
}

export async function checkImage() {
  const { useUnifiedStore } = await import('@/core/unifiedStore')
  const store = useUnifiedStore()
  await store.ensureTimelineItemReady('still')
  const item = store.getTimelineItem('still')!
  const asset = store.getMediaItem(item.mediaItemId)!
  const mask = asset.metadata!.subjectMasks![0]
  const runtime = item.runtime.clipRuntime!
  const first = await runtime.waitVisualFrame(4)
  const last = await runtime.waitVisualFrame(123)
  return {
    start: mask.startFrame,
    end: mask.endFrame,
    enabled: item.subjectMask?.enabled,
    first: first?.maskPlane?.alpha.length,
    last: last?.maskPlane?.alpha.length,
  }
}

export async function checkSourceTimes() {
  const { BunnyMedia } = await import('@/core/mediabunny/bunny-media')
  const { MediaBunnyTimelineClipRuntime } = await import(
    '@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime'
  )
  for (const name of ['24', '30', '60', 'vfr', 'offset']) {
    const res = await fetch('/test/browser/fixtures/track-' + name + '.mp4')
    const media = new BunnyMedia(new File([await res.blob()], name + '.mp4', { type: 'video/mp4' }))
    await media.ready
    const { start, end } = await media.getVideoDisplayRange()
    if (name === 'offset' && !start) throw Error('expected non-zero first timestamp')
    const from = Math.ceil(start * 30 - 1e-6),
      to = Math.ceil(end * 30 - 1e-6)
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: 0,
      timelineEndTime: to - from,
      clipStartTime: from,
      clipEndTime: to,
    })
    try {
      const indices = [from, from + 1, from + 2, Math.floor((from + to) / 2), to - 1]
      const get = media.videoGetSample()!
      let count = 0
      for await (const { clipFrame, videoFrame } of runtime.iterateVisualFrames(indices)) {
        const sample = await get(clipFrame / 30)
        try {
          if (
            !videoFrame ||
            !sample ||
            Math.abs(videoFrame.timestamp - sample.timestamp * 1e6) > 1 ||
            clipFrame !== indices[count++]
          )
            throw Error(name + ' source time mismatch at ' + clipFrame)
        } finally {
          sample?.close()
        }
      }
      if (count !== indices.length) throw Error(name + ' source frame missing')
    } finally {
      await runtime.dispose()
      await media.dispose()
    }
  }
}

export async function checkSlot() {
  const { SlotTextureBinder } = await import('@/core/webgl2/renderer/SlotTextureBinder')
  const { WebGL2Runtime } = await import('@/core/webgl2/runtime/WebGL2Runtime')
  const runtime = new WebGL2Runtime(document.createElement('canvas'))
  const { gl, textures, targets } = runtime
  const source = new OffscreenCanvas(6, 4)
  const paint = source.getContext('2d')!
  paint.fillStyle = 'red'
  paint.fillRect(0, 0, 6, 2)
  paint.fillStyle = 'lime'
  paint.fillRect(0, 2, 6, 2)
  textures.uploadSource('source', source, 6, 4)
  const alpha = new Uint8Array(24)
  alpha.fill(255, 0, 12)
  textures.uploadMask('mask:v', { width: 4, height: 6, alpha })
  const binder = new SlotTextureBinder({
    runtime,
    getMediaItem: () =>
      ({ runtime: { bunny: { bunnyMedia: { clockwiseRotation: 90 } } } }) as never,
  })
  const output = gl.createFramebuffer()
  try {
    return [
      {},
      { invert: true },
      { expandPx: 1 },
      { expandPx: -1 },
      { featherPx: 1 },
      { expandPx: 1, featherPx: 1 },
    ].map((params) => {
      binder.beginRender()
      const ctx = {
        runtime,
        gl,
        textures,
        targets,
        frame: 1,
        sourceTextureIds: new Map([['v', 'source']]),
        maskBindings: new Map([['v', { maskId: 'm', enabled: true, ...params }]]),
        getTrack: () => undefined,
        getTimelineItem: () => ({
          id: 'v',
          mediaType: 'video',
          timeRange: { timelineStartTime: 0, timelineEndTime: 8 },
        }),
      }
      const bound = binder.bindSlots({
        bindings: [{ paramKey: 'image', sourceItemId: 'v' }],
        ctx: ctx as never,
      })
      const texture = bound.hostTextures.get('image')!
      if (texture.width !== 4 || texture.height !== 6) throw Error('rotation failed')
      gl.bindFramebuffer(gl.FRAMEBUFFER, output)
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        texture.texture,
        0,
      )
      const pixels = new Uint8Array(96)
      gl.readPixels(0, 0, 4, 6, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      if (gl.getError() || pixels[1] !== 255 || pixels[12] !== 255)
        throw Error('rotated colors incorrect ' + pixels.slice(0, 16))
      return Array.from({ length: 6 }, (_, i) => pixels[(5 - i) * 16 + 3])
    })
  } finally {
    gl.deleteFramebuffer(output)
    binder.dispose()
    runtime.dispose()
  }
}

// 按素材帧号逐帧取原图，从同一起点独立初始化两次模型，检查保存文件的每一帧。
export async function verifyMaskDirections(
  anchor: number,
  backend: 'webgpu' | 'wasm',
  model: 'edgetam' | 'sam2.1-bplus' | 'rvm-mobilenetv3' = 'rvm-mobilenetv3',
) {
  const { useUnifiedStore } = await import('@/core/unifiedStore')
  const { assetPersistenceService } = await import('@/core/asset/persistence')
  const { MaskInference } = await import('@/core/segmentation/inference')
  const { drawUpright } = await import('@/core/tracking/reader')
  const store = useUnifiedStore()
  await store.ensureTimelineItemReady('tracking')
  const clip = store.getTimelineItem('tracking')!
  const asset = store.getMediaItem(clip.mediaItemId)!
  const record = asset.metadata!.subjectMasks![0]
  const reader = await openSubjectMask(assetPersistenceService.captureContext(), asset.id, record)
  const { width, height } = reader
  const source = document.createElement('canvas')
  source.width = width
  source.height = height
  const ctx = source.getContext('2d', { willReadFrequently: true })!
  const signal = new AbortController().signal
  const prompts = record.prompts?.filter((p) => p.frame === anchor) ?? []
  if (record.type === 'object' && !prompts.length) throw Error('Missing confirmed prompts')
  const expected = new Map<number, string>()
  let visible = 0
  try {
    for (const step of [1, -1]) {
      const engine = new MaskInference(model, true, () => {})
      engine.backend = backend
      try {
        for (let i = anchor; i >= record.startFrame && i < record.endFrame; i += step) {
          for await (const sample of clip.runtime.clipRuntime!.iterateVisualFrames([i])) {
            drawUpright(
              ctx,
              { width, height, rotation: sample.clockwiseRotation },
              sample.videoFrame!,
            )
            const data = await engine.infer(
              source,
              i === anchor ? prompts : [],
              i === anchor,
              signal,
            )
            const hash = bytesToHex(sha256(data))
            if (expected.has(i) && expected.get(i) !== hash) throw Error('anchor reset failed')
            expected.set(i, hash)
            if (data.some((x) => x > 128)) visible++
          }
        }
      } finally {
        engine.dispose()
      }
    }
    const frames = Array.from({ length: record.endFrame - record.startFrame }, (_, i) => i)
    let matched = 0
    for await (const { clipFrame, videoFrame } of reader.runtime.iterateVisualFrames(frames)) {
      const { alpha } = await readMaskPlane(videoFrame!)
      const index = record.startFrame + clipFrame
      if (bytesToHex(sha256(alpha)) !== expected.get(index))
        throw Error('alpha mismatch at frame ' + index)
      matched++
    }
    return { matched, distinct: new Set(expected.values()).size, visible, width, height }
  } finally {
    await reader.dispose()
  }
}

export async function saveScrubMask() {
  const { assetPersistenceService } = await import('@/core/asset/persistence')
  const { saveMaskRange } = await import('@/core/segmentation/save')
  const { useUnifiedStore } = await import('@/core/unifiedStore')
  const store = useUnifiedStore()
  const asset = store.getMediaItem(store.getTimelineItem('tracking')!.mediaItemId)!
  await saveMaskRange(asset, assetPersistenceService.captureContext(), undefined, {
    id: 'scrub',
    name: 'Scrub',
    type: 'portrait',
    startFrame: 4,
    endFrame: 30,
    width: 64,
    height: 48,
    frames: Array.from({ length: 26 }, (_, i) => new Uint8Array(64 * 48).fill((i + 4) * 8)),
  })
}

// 手动放行前两次解码，独立检查播头位置、实际显示的 Alpha 和迟到的解码结果。
export async function delayScrubReads() {
  const { useUnifiedStore } = await import('@/core/unifiedStore')
  const runtime = useUnifiedStore().getTimelineItem('tracking')!.runtime.clipRuntime!
  const iterate = runtime.iterateVisualFrames.bind(runtime)
  const gate = { reads: [] as number[], resume: () => {}, finished: 0 }
  runtime.iterateVisualFrames = async function* (frames, options) {
    const targets = [...frames]
    gate.reads.push(...targets)
    try {
      if (gate.reads.length <= 2)
        await new Promise<void>((resolve) => {
          gate.resume = resolve
        })
      yield* iterate(targets, options)
    } finally {
      gate.finished++
    }
  }
  return gate
}
