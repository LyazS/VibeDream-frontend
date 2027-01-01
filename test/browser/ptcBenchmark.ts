import { createPtcEntry } from '@/core/agent/ptc/entry'
import { WorkerBridge } from '@/core/agent/ptc/runtime/workerBridge'
import { ExecutionResources } from '@/core/agent/ptc/runtime/resources'
import { ResultCollector } from '@/core/agent/ptc/runtime/result'
import type { RunOutput } from '@/core/agent/ptc/shared/sdk.generated'
import type { ToWorker } from '@/core/agent/ptc/shared/protocol'
import { useUnifiedStore } from '@/core/unifiedStore'

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length / 2
  return {
    median: (sorted[middle - 1]! + sorted[middle]!) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1]!,
  }
}
function trend(values: number[]) {
  return [values[0], values.at(-1), Math.min(...values), Math.max(...values)]
}
type Row = {
  first: number
  execution: number
  cleanup: number
  ms: number
  runBytes: number
  totalBytes: number
  heap: number
  media: number
}
function summarize(rows: Row[]) {
  return {
    first: stats(rows.map((r) => r.first)),
    execution: stats(rows.map((r) => r.execution)),
    cleanup: stats(rows.map((r) => r.cleanup)),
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
  let first = 0,
    started = 0,
    ended = 0
  let run: ToWorker | undefined
  const counts = {
    worker: 0,
    terminated: 0,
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
      if (!String(url).includes('/ptc/worker/worker')) return
      counts.worker++
      this.terminate = () => {
        counts.terminated++
        super.terminate()
      }
      this.addEventListener('message', (e) => {
        first ||= performance.now()
        if (e.data.type === 'done') ended = performance.now()
        messages.push(e.data)
      })
    }
    postMessage(data: ToWorker) {
      messages.push(data)
      if (data.type === 'run') {
        run = data
        started = performance.now()
      }
      super.postMessage(data)
    }
  }
  WorkerBridge.prototype.run = function (...args) {
    const [execution] = args
    if (distinct(execution)) counts.contexts++
    if (distinct(execution.snapshots)) counts.snapshots++
    return bridge.apply(this, args)
  }
  ExecutionResources.prototype.dispose = async function () {
    if (distinct(this)) counts.resources++
    await dispose.call(this)
    counts.residual += this.size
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
  const entry = createPtcEntry(allow)
  const signal = new AbortController().signal
  let index = 0
  async function sample(script: string) {
    first = started = ended = 0
    messages = []
    run = undefined
    const id = String(++index)
    const tool = {
      id,
      name: 'run_js',
      args: {
        description: '回归测试',
        ...(script === '/bench.js'
          ? { mode: 'file', script }
          : { script: script + ';outputText(debug.memory())' }),
      },
    }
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
    const end = performance.now(),
      ms = end - start
    const output = JSON.parse(result.output) as RunOutput
    if (!result.success || 'runtime' in output) throw Error(result.output)
    if (!run || JSON.stringify(run).includes('"pages"')) throw Error('invalid run payload')
    const last = output.shown.at(-1)
    if (last?.type !== 'text' || !ended || !first || !started) throw Error('missing sample')
    const memory = JSON.parse(last.text)
    counts.subcalls += output.subcalls.succeeded + output.subcalls.failed
    return {
      ms,
      first: first - start,
      execution: ended - started,
      cleanup: end - ended,
      runBytes: size(run),
      totalBytes: messages.reduce<number>((sum, m) => sum + size(m), 0),
      heap: memory.jsBytes,
      media: memory.mediaBytes,
    }
  }
  const js = 'void 0'
  async function series(script: string, change = false) {
    const rows = []
    for (let i = 0; i < 2; i++) await sample(script)
    const before = structuredClone(counts)
    for (let i = 0; i < 20; i++) {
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
    const help = await series('help("timeline.tracks");help("timeline.tracks")')
    await sample('fs.write("/bench.js","outputText(debug.memory())")')
    const fileMode = await series('/bench.js')
    const tracks = await series('timeline.tracks()')
    const files = await series('fs.write("/bench.json",{n:1});fs.readText("/bench.json")')
    const image = await series(
      'const a=np.ones([64,96],"uint8"),b=cv.asMat(a),c=cv.Canny(b,20,50);cv.release(c);cv.release(b);np.release(a)',
    )
    const permissions = await series(
      'let visible=true;try{help("timeline.tracks")}catch(e){visible=false}let called=true;try{timeline.tracks()}catch(e){called=false}if(visible!==called)throw Error("stale")',
      true,
    )
    const rebuilt = await sample(
      'if(typeof state!=="undefined")throw Error("leaked state");help("timeline.tracks")',
    )
    return {
      cold,
      pure,
      initialized,
      help,
      fileMode,
      tracks,
      files,
      image,
      permissions,
      rebuilt,
      counts,
    }
  } finally {
    window.Worker = Native
    WorkerBridge.prototype.run = bridge
    ExecutionResources.prototype.dispose = dispose
    ResultCollector.prototype.seal = seal
    store.captureLibraryContext = capture
    OffscreenCanvas.prototype.convertToBlob = convert
    VideoEncoder.isConfigSupported = supported
  }
}
