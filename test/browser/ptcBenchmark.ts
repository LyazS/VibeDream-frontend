import { createPtcEntry } from '@/core/agent/ptc/entry'
import { WorkerBridge } from '@/core/agent/ptc/runtime/workerBridge'
import { ExecutionResources } from '@/core/agent/ptc/runtime/resources'
import { ResultCollector } from '@/core/agent/ptc/runtime/result'
import type { RunOutput } from '@/core/agent/ptc/shared/sdk.generated'
import type { ToWorker } from '@/core/agent/ptc/shared/protocol'
import { useUnifiedStore } from '@/core/unifiedStore'

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  return { median: (sorted[49]! + sorted[50]!) / 2, p95: sorted[94]! }
}
function trend(values: number[]) {
  return [values[0], values.at(-1), Math.min(...values), Math.max(...values)]
}
type Row = { ms: number; runBytes: number; totalBytes: number; heap: number; media: number }
function summarize(rows: Row[]) {
  return {
    ms: stats(rows.map((r) => r.ms)),
    run: stats(rows.map((r) => r.runBytes)),
    total: stats(rows.map((r) => r.totalBytes)),
    heap: trend(rows.map((r) => r.heap)),
    media: trend(rows.map((r) => r.media)),
  }
}

/** 只在浏览器测试中计数。消息大小为 UTF-8 JSON 等价字节数，不计结构化克隆内部开销。 */
export async function measure() {
  const store = useUnifiedStore()
  const Native = window.Worker
  const bridge = WorkerBridge.prototype.run
  const dispose = ExecutionResources.prototype.dispose
  const seal = ResultCollector.prototype.seal
  const capture = store.captureLibraryContext
  const convert = OffscreenCanvas.prototype.convertToBlob
  const supported = VideoEncoder.isConfigSupported
  const encoder = new TextEncoder()
  const seen = new WeakSet<object>()
  let messages: unknown[] = []
  let run: ToWorker | undefined
  const counts = {
    worker: 0,
    snapshots: 0,
    contexts: 0,
    results: 0,
    workspaces: 0,
    resources: 0,
    residual: 0,
    subcalls: 0,
    vp9: 0,
    images: {} as Record<string, number>,
  }
  function distinct(o: object) {
    if (seen.has(o)) return false
    seen.add(o)
    return true
  }
  const size = (message: unknown) => encoder.encode(JSON.stringify(message)).length
  window.Worker = class extends Native {
    constructor(url: string | URL, opts?: WorkerOptions) {
      super(url, opts)
      counts.worker++
      this.addEventListener('message', (e) => messages.push(e.data))
    }
    postMessage(data: ToWorker) {
      messages.push(data)
      if (data.type === 'run') run = data
      super.postMessage(data)
    }
  }
  WorkerBridge.prototype.run = function (...args) {
    const [execution] = args
    if (distinct(execution)) counts.contexts++
    if (distinct(execution.session.snapshots)) counts.snapshots++
    return bridge.apply(this, args)
  }
  ExecutionResources.prototype.dispose = async function () {
    if (distinct(this)) counts.resources++
    const clean = await dispose.call(this)
    counts.residual += this.size
    return clean
  }
  ResultCollector.prototype.seal = function (...args) {
    if (distinct(this)) counts.results++
    return seal.apply(this, args)
  }
  store.captureLibraryContext = () => {
    const context = capture()
    if (distinct(context)) counts.workspaces++
    return context
  }
  OffscreenCanvas.prototype.convertToBlob = function (options) {
    if (this.width === 1 && this.height === 1) {
      const type = options?.type ?? 'unknown'
      counts.images[type] = (counts.images[type] ?? 0) + 1
    }
    return convert.call(this, options)
  }
  VideoEncoder.isConfigSupported = function (config) {
    if (config.codec.startsWith('vp')) counts.vp9++
    return supported.call(VideoEncoder, config)
  }
  let denied = false
  const allow = (name: string) => !(denied && name === 'timeline.tracks')
  let entry = createPtcEntry(allow)
  const signal = new AbortController().signal
  let index = 0
  async function sample(script: string) {
    messages = []
    run = undefined
    const id = String(++index)
    const tool = { id, name: 'run_js', args: { description: '回归测试', script } }
    const context = {
      userId: 'tester',
      sessionId: 's',
      projectId: store.projectId!,
      toolCallId: id,
      modelCallId: id,
      isCurrent: () => true,
      signal,
      stageImage: () => {
        throw Error('unexpected image')
      },
    }
    const start = performance.now()
    const result = await entry.execute(tool, context)
    const ms = performance.now() - start
    const output = JSON.parse(result.output) as RunOutput
    if (!result.success || output.runtime.state !== 'ready') throw Error(result.output)
    if (!run || JSON.stringify(run).includes('"pages"')) throw Error('invalid run payload')
    if (script === js && output.runtime.modules?.length) throw Error('unexpected compute module')
    counts.subcalls += output.subcalls.succeeded + output.subcalls.failed
    return {
      ms,
      runBytes: size(run),
      totalBytes: messages.reduce<number>((sum, m) => sum + size(m), 0),
      heap: output.runtime.jsBytes!,
      media: output.runtime.mediaBytes!,
    }
  }
  const js = 'state.n = (state.n ?? 0) + 1'
  async function series(script: string, change = false) {
    const rows = []
    for (let i = 0; i < 5; i++) await sample(script)
    const before = structuredClone(counts)
    for (let i = 0; i < 100; i++) {
      if (change) denied = i % 2 === 0
      rows.push(await sample(script))
    }
    const delta = Object.fromEntries(
      (['contexts', 'results', 'workspaces', 'resources', 'subcalls'] as const).map((key) => [
        key,
        counts[key] - before[key],
      ]),
    )
    return { ...summarize(rows), delta }
  }
  try {
    const cold = await sample(js)
    const pure = await series(js)
    const initialized = structuredClone(counts)
    await sample('if(state.n!==106)throw Error("state");state.tracks=timeline.tracks')
    const tracks = await series('timeline.tracks()')
    const files = await series('fs.write("/bench.json",{n:++state.n});fs.readText("/bench.json")')
    const image = await series(
      'const a=np.ones([64,96],"uint8"),b=cv.asMat(a),c=cv.Canny(b,20,50);cv.release(c);cv.release(b);np.release(a)',
    )
    const permissions = await series(
      'let visible=true;try{help("timeline.tracks")}catch(e){visible=false}let called=true;try{state.tracks()}catch(e){called=false}if(visible!==called)throw Error("stale")',
      true,
    )
    entry.dispose()
    entry = createPtcEntry(allow)
    const rebuilt = await sample(
      'if(state.n!==undefined)throw Error("leaked state");help("timeline.tracks")',
    )
    return { cold, pure, initialized, tracks, files, image, permissions, rebuilt, counts }
  } finally {
    entry.dispose()
    window.Worker = Native
    WorkerBridge.prototype.run = bridge
    ExecutionResources.prototype.dispose = dispose
    ResultCollector.prototype.seal = seal
    store.captureLibraryContext = capture
    OffscreenCanvas.prototype.convertToBlob = convert
    VideoEncoder.isConfigSupported = supported
  }
}
