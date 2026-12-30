import { AgentSessionStore } from '@/core/agent/runtime/AgentSessionStore'
import { processAgentImage } from '@/core/agent/services/agentImageService'
import { AgentMessageRole, MessagePartType } from '@/core/agent/types'
import { createPtcEntry } from '@/core/agent/ptc/entry'
import type { RunJsArgs, RunOutput } from '@/core/agent/ptc/sdk.generated'
import { useUnifiedStore } from '@/core/unifiedStore'
import { resolveLibraryEntry } from '@/core/asset/files/libraryFileView'
import { createAssetFileService } from '@/core/asset/files'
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
export async function run(args: Omit<RunJsArgs, 'description'>) {
  const id = crypto.randomUUID()
  const projectId = useUnifiedStore().projectId!
  const context = {
    toolCallId: id,
    projectId,
    userId: 'tester',
    modelCallId: id,
    sessionId: 'session',
    signal: new AbortController().signal,
    isCurrent: () => projectId === useUnifiedStore().projectId,
  }
  const staging = createToolImageStaging(context)
  try {
    const result = await entry.execute(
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

export async function prepareClip(originalSpeed = false) {
  const store = useUnifiedStore()
  const fs = createAssetFileService({
    ...store.captureLibraryContext(),
    allow: () => true,
    memory: () => 128 * 1024 ** 2,
    storage: () => 512 * 1024 ** 2,
  })
  const writer = await fs.createVideo('/cuts.webm', { width: 96, height: 64, fps: 30 })
  for (let n = 0; n < 90; n++) {
    const data = new Uint8Array(96 * 64 * 4)
    // 选用纯色，避免 VP9 量化后轻微的颜色变化在镜头内部产生额外色相峰值。
    const color = n < 30 ? [255, 0, 0, 255] : n < 60 ? [0, 255, 0, 255] : [0, 0, 255, 255]
    for (let i = 0; i < data.length; i += 4) data.set(color, i)
    await writer.write({ data, width: 96, height: 64, layout: 'rgba8' })
  }
  await writer.finish()
  await fs.close()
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
  const fs = createAssetFileService({
    ...store.captureLibraryContext(),
    allow: () => true,
    memory: () => 128 * 1024 ** 2,
    storage: () => 512 * 1024 ** 2,
  })
  try {
    const read = async (at: number) => {
      const { data, width, height } = await fs.frame('/green-tone.webm', at)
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
  } finally {
    await fs.close()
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

export async function interruptWriter(reason: 'cancelled' | 'worker_lost' | 'timeout') {
  const Native = window.Worker
  let simulateLoss: (() => void) | undefined
  window.Worker = class extends Native {
    constructor(url: string | URL, opts?: WorkerOptions) {
      super(url, opts)
      if (String(url).includes('/ptc/worker'))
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
    let done = false
    void result.finally(() => {
      done = true
    })
    while (!done && !store.getAllAssets().some((a) => a.name === reason + '.json'))
      await new Promise((resolve) => setTimeout(resolve, 10))
    if (reason === 'cancelled') entry.stop()
    else if (reason === 'worker_lost') simulateLoss?.()
    return await result
  } finally {
    window.Worker = Native
  }
}

export async function stagingFiles() {
  const { fileSystemService } = await import('@/core/managers/filesystem/fileSystemService')
  return fileSystemService.listDirectory('.lightcut-staging')
}
