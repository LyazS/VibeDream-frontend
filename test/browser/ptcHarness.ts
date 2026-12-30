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
export { createProject, projectReady, importVideo } from './opfsHarness'

const denied = new Set<string>()
const allow = (name: string) => !denied.has(name)
let entry = createPtcEntry(allow)
export function revoke(name: string) {
  denied.add(name)
}
export function end() {
  entry.dispose()
  denied.clear()
  entry = createPtcEntry(allow)
}

let staged: { width: number; height: number; description: string }[] = []
export function previews() {
  return staged
}
export function run(args: Omit<RunJsArgs, 'description'>) {
  return runInSession(entry, 'session', args)
}

async function runInSession(
  target: typeof entry,
  sessionId: string,
  args: Omit<RunJsArgs, 'description'>,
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
      { ...context, stageImage: staging.stageImage },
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
  const a = createPtcEntry(allow)
  const b = createPtcEntry(allow)
  const reloaded = createPtcEntry(allow)
  try {
    const first = await runInSession(a, 'A', {
      script: `
    state.track=timeline.tracks()[0]
    state.values=np.ones([2],"uint8")
    state.add=(n)=>np.tolist(state.values).map(x=>x+n)
    const local=42
    fs.write('/reuse.js','outputText(typeof local, state.add(options.n), timeline.updateTrack(state.track,{name:"resumed"}).name)')
   `,
    })
    const inspect = {
      script: 'outputText(typeof state.values, typeof state.track, typeof state.add)',
    }
    const other = await runInSession(b, 'B', inspect)
    const resumed = await runInSession(a, 'A', {
      script: '/reuse.js',
      mode: 'file',
      options: { n: 3 },
    })
    a.dispose()
    const fresh = await runInSession(reloaded, 'A', inspect)
    return { first, other, resumed, fresh }
  } finally {
    a.dispose()
    b.dispose()
    reloaded.dispose()
  }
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
  const result = run({ script: 'fs.write("/keep.txt","kept");while(true){}' })
  const store = useUnifiedStore()
  while (!store.getAllAssets().some((a) => a.name === 'keep.txt'))
    await new Promise((resolve) => setTimeout(resolve, 10))
  entry.stop()
  return result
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
  const { TimelineItemFactory } = await import('@/core/timelineitem/runtime/factory')
  const store = useUnifiedStore()
  const build = TimelineItemFactory.buildForDag
  let prepared = false
  TimelineItemFactory.buildForDag = async (options) => {
    const result = await build(options)
    if (!prepared) {
      prepared = true
      if (reason === 'cancelled') entry.stop()
      else if (reason === 'unavailable') revoke('clip.split')
      else moveClip()
    }
    return result
  }
  try {
    const result = await run({
      options: { reason },
      script:
        'fs.write("/before.json",options);clip.split(clip.get(timeline.clips()[0].id),{timeBase:"source",frames:[30]})',
    })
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

export async function interruptWriter(reason: 'cancelled' | 'worker_lost' | 'timeout' | 'dispose') {
  const { watch } = await import('vue')
  const Native = window.Worker
  let simulateLoss: (() => void) | undefined
  window.Worker = class extends Native {
    constructor(url: string | URL, opts?: WorkerOptions) {
      super(url, opts)
      if (String(url).includes('/ptc/worker/worker'))
        simulateLoss = () => this.dispatchEvent(new ErrorEvent('error'))
    }
  }
  try {
    const result = run({
      options: { reason },
      script: `
    const w=fs.createVideo("/pending.webm",{width:96,height:64,fps:30})
    const frame=cv.asMat(np.ones([64,96,4],"uint8"))
    w.write(frame);outputImage("首帧",frame)
    fs.write("/"+options.reason+".json",options);while(true){}
   `,
      timeoutMs: reason === 'timeout' ? 4000 : 20000,
    })
    const store = useUnifiedStore()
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
      if (reason === 'cancelled') entry.stop()
      else if (reason === 'worker_lost') simulateLoss?.()
      else if (reason === 'dispose') entry.dispose()
    } finally {
      stopWatching()
    }
    return await result
  } finally {
    window.Worker = Native
  }
}

export async function stagingFiles() {
  const { fileSystemService } = await import('@/core/managers/filesystem/fileSystemService')
  return fileSystemService.listDirectory('.lightcut-staging')
}

export async function cancelProjectSave(phase: 'queued' | 'saved' | 'failed' | 'edited') {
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
        entry.stop()
        return writing
      }
      if (phase === 'edited') store.projectName = 'user edit'
      entry.stop()
      throw Error('injected config failure')
    }
    const result = await run({
      script: 'project.update(project.get(),{name:"change",description:"script"})',
    })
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
    () => entry.stop(),
    { flush: 'sync', once: true },
  )
  try {
    const script =
      operation === 'split'
        ? split
        : operation === 'track'
          ? 'timeline.removeTrack(timeline.tracks({trackIds:[options.trackId]})[0])'
          : 'clip.remove(timeline.clips())'
    const result = await run({ script, options: { trackId } })
    const after = snapshot(),
      delta = store.getHistorySummary().commands.length - count
    await store.undo()
    const undo = snapshot()
    await store.redo()
    return { id, code: result.failure?.code, before, after, delta, undo, redo: snapshot() }
  } finally {
    stop()
    end()
  }
}

/** 等真实模型报告已就绪再停止，第二次调用必须由新 Worker 完成推理。 */
export async function interruptSceneDetection() {
  const id = await prepareClip(true)
  const Native = window.Worker
  let loads = 0,
    completed = 0,
    terminated = 0
  window.Worker = class extends Native {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options)
      if (!String(url).includes('transnetv2.worker')) return
      this.addEventListener('message', ({ data }) => {
        if (data.type === 'progress' && data.event.stage === 'model-ready' && ++loads === 1)
          entry.stop()
        if (data.type === 'done') completed++
      })
      this.terminate = () => {
        terminated++
        super.terminate()
      }
    }
  }
  try {
    const detect = () =>
      run({ script: 'outputText(ai.detectScenes(clip.get(options.id)))', options: { id } })
    const first = await detect()
    const afterStop = { code: first.failure?.code, completed, terminated }
    end()
    const second = await detect()
    return { afterStop, completed, terminated, loads, retried: !second.failure }
  } finally {
    window.Worker = Native
    end()
  }
}
