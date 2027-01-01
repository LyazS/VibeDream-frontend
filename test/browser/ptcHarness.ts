import { AgentSessionStore } from '@/core/agent/runtime/AgentSessionStore'
import { processAgentImage } from '@/core/agent/services/agentImageService'
import { AgentMessageRole, MessagePartType } from '@/core/agent/types'
import { createPtcEntry } from '@/core/agent/ptc/entry'
import type { RunJsArgs, RunOutput } from '@/core/agent/ptc/shared/sdk.generated'
import { useUnifiedStore } from '@/core/unifiedStore'
import { resolveLibraryEntry } from '@/core/asset/files/libraryFileView'
import { assetFiles, type FileOperationContext } from '@/core/asset/files'
import { useTimelineItemOperations } from '@/core/composables/useTimelineItemOperations'
import { createToolImageStaging } from '@/core/agent/runtime/ToolImageStaging'
export { TimelineWebGLRenderer } from '@/core/webgl2/renderer/TimelineWebGLRenderer'
export { createProject, projectReady, importVideo } from './opfsHarness'

const denied = new Set<string>()
const allow = (name: string) => !denied.has(name)
const entry = createPtcEntry(allow)
export function revoke(name: string) {
  denied.add(name)
}
export function end() {
  denied.clear()
}

let staged: { width: number; height: number; description: string }[] = []
export function previews() {
  return staged
}
export function run(args: Omit<RunJsArgs, 'description'>, signal?: AbortSignal) {
  return runInSession(entry, 'session', args, signal)
}

async function runInSession(
  target: typeof entry,
  sessionId: string,
  args: Omit<RunJsArgs, 'description'>,
  signal?: AbortSignal,
) {
  const id = crypto.randomUUID()
  const projectId = useUnifiedStore().projectId!
  const context = {
    toolCallId: id,
    projectId,
    userId: 'tester',
    modelCallId: id,
    sessionId,
    signal: new AbortController().signal,
    isCurrent: () => projectId === useUnifiedStore().projectId,
  }
  const staging = createToolImageStaging(context)
  try {
    const result = await target.execute(
      { id, name: 'run_js', args: { description: '测试', ...args } },
      {
        ...context,
        signal: signal ?? context.signal,
        stageImage(input) {
          signal?.throwIfAborted()
          return staging.stageImage(input)
        },
      },
    )
    staged = staging
      .take(result)
      .map(({ width, height, description }) => ({ width, height, description }))
    return JSON.parse(result.output) as RunOutput
  } finally {
    staging.dispose()
  }
}

export async function switchSessions() {
  const first = await runInSession(entry, 'A', {
    script: `
    const track=timeline.tracks()[0]
    const values=np.ones([2],"uint8")
    const add=(n)=>np.tolist(values).map(x=>x+n)
    Object.prototype.leaked=42
    fs.write('/reuse.js','outputText(typeof add, [1,1].map(x=>x+options.n), timeline.updateTrack(timeline.tracks()[0],{name:"resumed"}).name)')
    `,
  })
  const inspect = {
    script: 'outputText(typeof values,typeof track,typeof add,typeof ({}).leaked,typeof state)',
  }
  const other = await runInSession(entry, 'B', inspect)
  const resumed = await runInSession(entry, 'A', {
    script: '/reuse.js',
    mode: 'file',
    options: { n: 3 },
  })
  const fresh = await runInSession(createPtcEntry(allow), 'A', inspect)
  return { first, other, resumed, fresh }
}

export async function prepareClip(originalSpeed = false) {
  const store = useUnifiedStore()
  const fs: FileOperationContext = {
    store,
    workspace: store.captureLibraryContext(),
    allow: () => true,
    memory: () => 128 * 1024 ** 2,
    storage: () => 512 * 1024 ** 2,
  }
  const writer = await assetFiles.createVideo(fs, '/cuts.webm', { width: 96, height: 64, fps: 30 })
  try {
    for (let n = 0; n < 90; n++) {
      const data = new Uint8Array(96 * 64 * 4)
      // 选用纯色，避免 VP9 量化后轻微的颜色变化在镜头内部产生额外色相峰值。
      const color = n < 30 ? [255, 0, 0, 255] : n < 60 ? [0, 255, 0, 255] : [0, 0, 255, 255]
      for (let i = 0; i < data.length; i += 4) data.set(color, i)
      await writer.write({ data, width: 96, height: 64, layout: 'rgba8' })
    }
    await writer.finish()
  } finally {
    await writer.abort()
  }
  const file = resolveLibraryEntry('/cuts.webm')
  if (file.kind !== 'asset') throw Error('missing movie')
  const track = store.tracks.find((t) => t.type === 'video')!
  const start = originalSpeed ? 15 : 100
  await useTimelineItemOperations().createTimelineItemFromMediaItem(file.asset.id, start, track.id)
  const clip = store.timelineItems[0]!
  await store.ensureTimelineItemResolved(clip.id)
  if (originalSpeed) return clip.id
  store.setTimelineItemTimeRangeForCmd(clip.id, {
    timelineStartTime: 100,
    timelineEndTime: 244,
    clipStartTime: 9,
    clipEndTime: 81,
  })
  return clip.id
}

export async function writerFrames(path: string) {
  const file = resolveLibraryEntry(path)
  if (file.kind !== 'asset') throw Error('missing video')
  const store = useUnifiedStore()
  await store.ensureMediaReady(file.asset.id)
  const asset = store.getMediaItem(file.asset.id)!
  const media = asset.runtime.bunny!.bunnyMedia!
  if (!media.isWriterVideo) throw Error('missing LightCut writer marker')
  const { compareSourceFrames, compareSceneFrames } = await import('./trackingHarness')
  const samples = await compareSourceFrames(asset, 0)
  if (path === '/cuts.webm') {
    await compareSceneFrames(media, 0, 90, 90)
    await compareSceneFrames(media, 9, 81, 144)
    await compareSceneFrames(media, 9, 81, 36)
  }
  return { gray: media.gray8, frames: samples.length }
}

export async function history() {
  const store = useUnifiedStore()
  const spans = () => store.timelineItems.map((c) => c.timeRange)
  const after = spans()
  await store.undo()
  const undo = spans()
  await store.redo()
  return { after, undo, redo: spans() }
}
export async function cancel() {
  const controller = new AbortController()
  const Native = window.Worker
  let immediate = false
  let terminated = 0
  window.Worker = class extends Native {
    constructor(url: string | URL, opts?: WorkerOptions) {
      super(url, opts)
      if (!String(url).includes('/ptc/worker/worker')) return
      this.addEventListener('message', ({ data }) => {
        if (data.type === 'text') {
          controller.abort()
          immediate = terminated === 1
        }
      })
      this.terminate = () => {
        terminated++
        super.terminate()
      }
    }
  }
  try {
    const result = await run(
      {
        script: 'fs.write("/keep.txt","kept");const old=true;outputText("loop");while(true){}',
      },
      controller.signal,
    )
    return { result, terminated, immediate }
  } finally {
    window.Worker = Native
  }
}

/** 在真实读取结束后扣住回复，等下一次调用读同一文件时再放行。 */
export async function interruptRead(reason: 'cancelled' | 'timeout') {
  const controller = new AbortController()
  const store = useUnifiedStore()
  const read = store.ensureTextContent
  const Native = window.Worker
  const gate = Promise.withResolvers<void>()
  let first = true,
    terminated = 0,
    workers = 0
  window.Worker = class extends Native {
    constructor(url: string | URL, opts?: WorkerOptions) {
      super(url, opts)
      if (!String(url).includes('/ptc/worker/worker')) return
      workers++
      this.terminate = () => {
        terminated++
        super.terminate()
      }
    }
  }
  try {
    const seed = await run({
      script: `
      fs.write("/read.txt","fresh")
    `,
    })
    if (seed.failure) throw Error(seed.failure.message)
    store.ensureTextContent = async (id, signal) => {
      if (!first) {
        gate.resolve()
        return read(id, signal)
      }
      first = false
      const value = await read(id, signal)
      if (reason === 'cancelled') controller.abort()
      await gate.promise
      return value
    }
    const result = await run(
      {
        timeoutMs: reason === 'timeout' ? 500 : 5000,
        script: `
      let n=4
      outputText("before")
      try { const report=fs.readText("/read.txt").content }
      catch(e) { n=8;fs.write("/bad.txt","bad") }
      finally { n=9;outputText("late");fs.write("/bad.txt","late") }
    `,
      },
      controller.signal,
    )
    const resumed = await run({
      script: `
      outputText(typeof state,fs.readText("/read.txt").content,
        fs.glob("**/bad.txt").entries.length)
    `,
    })
    return { result, resumed, workers, terminated }
  } finally {
    gate.resolve()
    store.ensureTextContent = read
    window.Worker = Native
  }
}

export function moveClip() {
  const store = useUnifiedStore()
  store.setTimelineItemTimeRangeForCmd(store.timelineItems[0]!.id, {
    timelineStartTime: 101,
    timelineEndTime: 245,
  })
}

// 在命令异步重建片段期间中断，确认首次提交前会再检查运行归属及快照。
export async function interruptSplit(reason: 'cancelled' | 'clip_changed' | 'unavailable') {
  const controller = new AbortController()
  const { TimelineItemFactory } = await import('@/core/timelineitem/runtime/factory')
  const store = useUnifiedStore()
  const build = TimelineItemFactory.buildForDag
  let prepared = false
  TimelineItemFactory.buildForDag = async (options) => {
    const result = await build(options)
    if (!prepared) {
      prepared = true
      if (reason === 'cancelled') {
        controller.abort()
        if (!options.signal?.aborted) throw Error('missing fragment signal')
      } else if (reason === 'unavailable') revoke('clip.split')
      else moveClip()
    }
    return result
  }
  try {
    const result = await run(
      {
        options: { reason },
        script:
          'fs.write("/before.json",options);clip.split(clip.get(timeline.clips()[0].id),{timeBase:"source",frames:[30]})',
      },
      controller.signal,
    )
    return { prepared, result, ids: store.timelineItems.map((item) => item.id) }
  } finally {
    TimelineItemFactory.buildForDag = build
    end()
  }
}

export async function referenceBrightness() {
  const store = useUnifiedStore()
  const fs: FileOperationContext = {
    store,
    workspace: store.captureLibraryContext(),
    allow: () => true,
    memory: () => 128 * 1024 ** 2,
    storage: () => 512 * 1024 ** 2,
  }
  const read = async (at: number) => {
    const { data, width, height } = await assetFiles.frame(fs, '/green-tone.webm', at)
    const pixels = Array.from({ length: width * height }, (_, i) =>
      Math.round(data[i * 4]! * 0.299 + data[i * 4 + 1]! * 0.587 + data[i * 4 + 2]! * 0.114),
    )
    const mean = pixels.reduce((s, x) => s + x, 0) / pixels.length
    const std = Math.sqrt(pixels.reduce((s, x) => s + (x - mean) ** 2, 0) / pixels.length)
    return { pixels, mean, std }
  }
  const a = await read(15),
    b = await read(45)
  return {
    meanA: a.mean,
    meanB: b.mean,
    stdA: a.std,
    stdB: b.std,
    mad: a.pixels.reduce((sum, x, i) => sum + Math.abs(x - b.pixels[i]!), 0) / a.pixels.length,
  }
}

export async function seedImages() {
  const s = new AgentSessionStore()
  const owner = { userId: 'tester', projectId: useUnifiedStore().projectId! }
  const canvas = new OffscreenCanvas(2400, 48)
  canvas.getContext('2d')!.fillRect(0, 0, 2400, 48)
  const file = new File([await canvas.convertToBlob({ type: 'image/png' })], 'source.png', {
    type: 'image/png',
  })
  const ids: string[] = []
  for (const id of ['session', 'other']) {
    const image = await processAgentImage(file, undefined, { ...owner, id: crypto.randomUUID() })
    const now = new Date().toISOString()
    await s.append({
      session: { ...owner, id, createdAt: now, updatedAt: now },
      parentId: null,
      images: [image],
      message: {
        id: crypto.randomUUID(),
        role: AgentMessageRole.USER,
        created_at: now,
        parts: [{ type: MessagePartType.IMAGE, attachmentId: image.id }],
      },
    })
    ids.push(image.id)
  }
  return ids
}

export async function interruptWriter(
  reason: 'cancelled' | 'worker_lost' | 'timeout' | 'page_exit',
) {
  const controller = new AbortController()
  const { watch } = await import('vue')
  const Native = window.Worker
  const store = useUnifiedStore()
  const read = store.ensureTextContent
  let simulateLoss: (() => void) | undefined
  window.Worker = class extends Native {
    constructor(url: string | URL, opts?: WorkerOptions) {
      super(url, opts)
      if (String(url).includes('/ptc/worker/worker'))
        simulateLoss = () => this.dispatchEvent(new ErrorEvent('error'))
    }
  }
  try {
    if (reason === 'cancelled')
      store.ensureTextContent = async (...args) => {
        controller.abort()
        return read(...args)
      }
    const result = run(
      {
        options: { reason },
        script: `
    const w=fs.createVideo("/pending.webm",{width:96,height:64,fps:30})
    const frame=cv.asMat(np.ones([64,96,4],"uint8"))
    w.write(frame);outputImage("首帧",frame)
    fs.write("/"+options.reason+".json",options)
    if(options.reason==="cancelled")fs.readText("/cancelled.json")
    while(true){}
   `,
        timeoutMs: reason === 'timeout' ? 4000 : 20000,
      },
      controller.signal,
    )
    const registered = Promise.withResolvers<void>()
    const stopWatching = watch(
      () => store.getAllAssets().some((a) => a.name === reason + '.json'),
      (present) => {
        if (present) registered.resolve()
      },
      { immediate: true },
    )
    try {
      await Promise.race([registered.promise, result])
      if (reason === 'worker_lost') simulateLoss?.()
      else if (reason === 'page_exit') controller.abort()
    } finally {
      stopWatching()
    }
    return await result
  } finally {
    store.ensureTextContent = read
    window.Worker = Native
  }
}

/** 在真正的首帧编码器能力查询与配置之间停止，单独记录底层资源的生命周期。 */
export async function watchEncoderCleanup(
  phase: 'probe' | 'gray-probe' | 'abort' | 'return' | 'stop' | 'flush',
) {
  const { VideoSampleSource, Output } = await import('mediabunny')
  const controller = new AbortController()
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<void>()
  const stopped = Promise.withResolvers<void>()
  const probing = phase === 'probe' || phase === 'gray-probe'
  const add = VideoSampleSource.prototype.add
  const probe = VideoEncoder.isConfigSupported
  const configure = VideoEncoder.prototype.configure
  const encode = VideoEncoder.prototype.encode
  const flush = VideoEncoder.prototype.flush
  const finalize = Output.prototype.finalize
  const finalized = Promise.withResolvers<void>()
  const cancel = Output.prototype.cancel
  const live: VideoEncoder[] = []
  let writing = false,
    encoded = 0,
    cancellations = 0
  try {
    VideoSampleSource.prototype.add = function (...args) {
      writing = true
      return add.apply(this, args).finally(() => settled.resolve())
    }
    VideoEncoder.isConfigSupported = async function (config) {
      const support = await probe.call(VideoEncoder, config)
      if (writing && probing) {
        entered.resolve()
        await gate.promise
      }
      return support
    }
    VideoEncoder.prototype.configure = function (config) {
      if (writing) live.push(this)
      configure.call(this, config)
    }
    VideoEncoder.prototype.encode = function (...args) {
      if (live.includes(this)) {
        encoded++
        if (phase === 'stop') entered.resolve()
      }
      encode.apply(this, args)
    }
    Output.prototype.cancel = function () {
      cancellations++
      return cancel.call(this).finally(() => stopped.resolve())
    }
    if (phase === 'flush') {
      VideoEncoder.prototype.flush = async function () {
        if (live.includes(this)) {
          entered.resolve()
          await gate.promise
        }
        return flush.call(this)
      }
      Output.prototype.finalize = function () {
        return finalize.call(this).finally(() => finalized.resolve())
      }
    }
    const script =
      phase === 'gray-probe'
        ? 'fs.createVideo("/gray.webm",{width:64,height:64,fps:30,pixelFormat:"gray8"}).abort()'
        : `
      const w=fs.createVideo("/discard.webm",{width:96,height:64,fps:30})
      w.write(cv.asMat(np.ones([64,96,4],"uint8")))
      ${phase === 'abort' ? 'w.abort()' : phase === 'flush' ? 'w.close()' : phase === 'return' ? '' : 'while(true){}'}
    `
    const task = run({ script, timeoutMs: 10000 }, controller.signal)
    if (probing || phase === 'stop' || phase === 'flush') {
      await Promise.race([
        entered.promise,
        task.then(() => {
          throw Error('missed encoder phase')
        }),
      ])
      controller.abort()
    }
    const result = await task
    const onReturn = live.map((encoder) => encoder.state)
    const staging = (await stagingFiles()).length
    gate.resolve()
    await Promise.all([settled.promise, stopped.promise])
    if (phase === 'flush') await finalized.promise
    return {
      result,
      staging,
      onReturn,
      late: live.map((encoder) => encoder.state),
      encoded,
      cancellations,
    }
  } finally {
    gate.resolve()
    controller.abort()
    VideoSampleSource.prototype.add = add
    VideoEncoder.isConfigSupported = probe
    VideoEncoder.prototype.configure = configure
    VideoEncoder.prototype.encode = encode
    VideoEncoder.prototype.flush = flush
    Output.prototype.finalize = finalize
    Output.prototype.cancel = cancel
    for (const encoder of live) if (encoder.state !== 'closed') encoder.close()
  }
}

export async function failStagingCleanup(failures: number) {
  const { fileSystemService } = await import('@/core/managers/filesystem/fileSystemService')
  const remove = fileSystemService.deleteFile
  const attempts: string[] = []
  try {
    fileSystemService.deleteFile = async function (path, options) {
      if (path.startsWith('.lightcut-staging/')) {
        attempts.push(path)
        if (attempts.length <= failures) throw Error('injected staging cleanup failure')
      }
      return remove.call(this, path, options)
    }
    const result = await run({
      script: `
        const w=fs.createVideo("/published.webm",{width:96,height:64,fps:30})
        w.write(cv.asMat(np.ones([64,96,4],"uint8")))
        outputText(w.close().path)
      `,
    })
    return { result, attempts, files: (await stagingFiles()).length }
  } finally {
    fileSystemService.deleteFile = remove
    for (const path of new Set(attempts))
      if (await fileSystemService.fileExists(path)) await fileSystemService.deleteFile(path)
  }
}

export async function stagingFiles() {
  const { fileSystemService } = await import('@/core/managers/filesystem/fileSystemService')
  return fileSystemService.listDirectory('.lightcut-staging')
}

export async function cancelProjectSave(phase: 'queued' | 'saved' | 'failed' | 'edited') {
  const controller = new AbortController()
  const { fileSystemService } = await import('@/core/managers/filesystem/fileSystemService')
  const store = useUnifiedStore()
  const projectId = store.projectId
  const before = { name: store.projectName, description: store.projectDescription }
  const path = fileSystemService.paths.getProjectConfigPath(projectId)
  const original = fileSystemService.writeFile
  const entered = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<void>()
  const holder =
    phase === 'queued'
      ? fileSystemService.writeStream(
          fileSystemService.paths.getProjectPath(projectId) + '/holder',
          () => {
            entered.resolve()
            return gate.promise
          },
          store.captureLibraryContext(),
        )
      : undefined
  if (holder) await entered.promise
  let hit = false
  try {
    fileSystemService.writeFile = async function (...args) {
      if (args[0] !== path || !args[2]?.signal) return original.apply(this, args)
      hit = true
      if (phase === 'queued' || phase === 'saved') {
        const writing = original.apply(this, args)
        if (phase === 'saved') await writing
        controller.abort()
        return writing
      }
      if (phase === 'edited') store.projectName = 'user edit'
      controller.abort()
      throw Error('injected config failure')
    }
    const result = await run(
      {
        script: 'project.update(project.get(),{name:"change",description:"script"})',
      },
      controller.signal,
    )
    gate.resolve()
    await holder
    const disk = JSON.parse(await fileSystemService.readFile(path))
    return {
      hit,
      code: result.failure?.code,
      before,
      memory: { name: store.projectName, description: store.projectDescription },
      disk: { name: disk.name, description: disk.description },
    }
  } finally {
    fileSystemService.writeFile = original
    gate.resolve()
    await holder
    end()
  }
}

export async function stopTimelineEdit(operation: 'split' | 'track' | 'remove') {
  const controller = new AbortController()
  const { watch } = await import('vue')
  const id = await prepareClip(true)
  const store = useUnifiedStore()
  const trackId = store.timelineItems[0]!.trackId
  const split = 'clip.split(clip.get(timeline.clips()[0].id),{timeBase:"source",frames:[30]})'
  if (operation !== 'split') {
    const prepared = await run({ script: split })
    if (prepared.failure) throw Error(prepared.failure.message)
  }
  const snapshot = () => ({
    ids: store.timelineItems.map((item) => item.id).sort(),
    track: !!store.getTrack(trackId),
  })
  const before = snapshot(),
    count = store.getHistorySummary().commands.length
  const stop = watch(
    () => store.timelineItems.length,
    () => controller.abort(),
    { flush: 'sync', once: true },
  )
  try {
    const script =
      operation === 'split'
        ? split
        : operation === 'track'
          ? 'timeline.removeTrack(timeline.tracks({trackIds:[options.trackId]})[0])'
          : 'clip.remove(timeline.clips())'
    const result = await run({ script, options: { trackId } }, controller.signal)
    const after = snapshot(),
      delta = store.getHistorySummary().commands.length - count
    await store.undo()
    const undo = snapshot()
    await store.redo()
    return {
      id,
      code: result.failure?.code,
      before,
      after,
      delta,
      undo,
      redo: snapshot(),
    }
  } finally {
    stop()
    end()
  }
}

/** 等真实模型结束加载、开始分析画面再停止，第二次调用必须由新 Worker 完成推理。 */
export async function interruptSceneDetection() {
  const controller = new AbortController()
  const id = await prepareClip(true)
  const Native = window.Worker
  let extraProgressFields = 0,
    loads = 0,
    completed = 0,
    terminated = 0
  window.Worker = class extends Native {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options)
      if (!String(url).includes('transnetv2.worker')) return
      let analyzing = false
      this.addEventListener('message', ({ data }) => {
        if (data.type === 'progress') {
          if (Object.keys(data.event).sort().join() !== 'current,total') extraProgressFields++
          if (!analyzing && data.event.current > 20) {
            analyzing = true
            if (++loads === 1) controller.abort()
          }
        }
        if (data.type === 'done') completed++
      })
      this.terminate = () => {
        terminated++
        super.terminate()
      }
    }
  }
  try {
    const detect = (signal?: AbortSignal) =>
      run({ script: 'outputText(ai.detectScenes(clip.get(options.id)))', options: { id } }, signal)
    const first = await detect(controller.signal)
    const afterStop = {
      code: first.failure?.code,
      completed,
      terminated,
    }
    const second = await detect()
    return {
      afterStop,
      completed,
      terminated,
      loads,
      extraProgressFields,
      retried: !second.failure,
    }
  } finally {
    window.Worker = Native
    end()
  }
}

/** 只阻塞第一次灰度自检。第二个脚本必须能在旧调用返回前完成独立的自检。 */
export async function interruptGrayProbe() {
  const script =
    'fs.createVideo("/probe.webm",{width:64,height:64,fps:30,pixelFormat:"gray8"}).abort()'
  const entered = Promise.withResolvers<VideoFrame>()
  const gate = Promise.withResolvers<void>()
  const controller = new AbortController()
  const original = VideoFrame.prototype.copyTo
  let copies = 0
  try {
    VideoFrame.prototype.copyTo = async function (...args) {
      if (++copies === 1) {
        entered.resolve(this)
        await gate.promise
      }
      return original.apply(this, args)
    }
    const pending = run({ script }, controller.signal)
    const frame = await Promise.race([
      entered.promise,
      pending.then((result) => {
        throw Error('未进入自检 ' + JSON.stringify(result.failure))
      }),
    ])
    controller.abort()
    const first = await pending
    const released = frame.displayWidth === 0
    const retry = await run({ script, timeoutMs: 5000 })
    gate.resolve()
    const cached = await run({ script })
    return { first, released, retry, cached, copies, staging: (await stagingFiles()).length }
  } finally {
    controller.abort()
    gate.resolve()
    VideoFrame.prototype.copyTo = original
  }
}
