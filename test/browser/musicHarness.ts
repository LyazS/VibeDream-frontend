// 生成确定性的单声道 PCM 测试信号。每 500 ms 一个衰减脉冲，首拍振幅加倍。
export function pulseFile(duration: number) {
  const rate = 44100
  const length = Math.round(rate * duration)
  const bytes = new ArrayBuffer(44 + length * 2)
  const view = new DataView(bytes)
  const text = (offset: number, value: string) =>
    new Uint8Array(bytes, offset, value.length).set(new TextEncoder().encode(value))
  text(0, 'RIFF')
  view.setUint32(4, bytes.byteLength - 8, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, 2 * rate, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, length * 2, true)
  const samples = new Int16Array(bytes, 44)
  for (let i = 0; i < length; i += rate / 2) {
    const peak = i % (rate * 2) === 0 ? 30000 : 15000
    for (let n = 0; n < rate / 10; n++) {
      samples[i + n] = peak * Math.exp(-n / 600) * Math.sin((2 * Math.PI * n * 880) / rate)
    }
  }
  return new File([bytes], 'pulses.wav', { type: 'audio/wav' })
}

export async function analyzeIndependently() {
  const { detectBeatThis } = await import('@/core/agent/ptc/ai/beatthis/client')
  const { analyzeMusicStructure } = await import(
    '@/core/agent/ptc/ai/music-analysis/music-analysis'
  )
  const duration = 76 + 529 / 44100
  const file = pulseFile(duration)
  const stages = new Set<string>()
  const progress: string[] = []
  const start = performance.now()
  const beats = await detectBeatThis({ start: 45, stop: 450 }, file)
  const middle = performance.now()
  const result = await analyzeMusicStructure(file, duration, {
    onProgress: (event) => {
      stages.add(event.stage)
      progress.push(event.stage + '/' + Math.round(event.progress * 100))
    },
  })
  return {
    beats,
    result,
    stages: [...stages],
    progress,
    elapsed: { beats: middle - start, music: performance.now() - middle },
  }
}

export async function analyzeProject() {
  const { useUnifiedStore } = await import('@/core/unifiedStore')
  const { createMediaFileImportService } = await import(
    '@/core/media-import/MediaFileImportService'
  )
  const { useTimelineItemOperations } = await import('@/core/composables/useTimelineItemOperations')
  const { run, importVideo } = await import('./ptcHarness')
  const store = useUnifiedStore()
  const audio = await createMediaFileImportService(store).importFile(pulseFile(76), undefined, {
    waitUntilReady: true,
  })
  await importVideo('red.webm')
  await importVideo('green-tone.webm')
  const track = store.tracks.find((t) => t.type === 'audio')!
  await useTimelineItemOperations().createTimelineItemFromMediaItem(audio.id, 100, track.id)
  const clip = store.timelineItems[0]!
  await store.ensureTimelineItemResolved(clip.id)
  store.setTimelineItemTimeRangeForCmd(clip.id, {
    timelineStartTime: 100,
    timelineEndTime: 220,
    clipStartTime: 600,
    clipEndTime: 840,
  })
  const snapshot = () =>
    JSON.stringify({
      project: store.projectId,
      assets: store.getAllAssets().map((asset) => ({
        id: asset.id,
        name: asset.name,
        metadata: 'metadata' in asset ? asset.metadata : undefined,
      })),
      clips: store.timelineItems.map(({ id, timeRange, markers }) => ({ id, timeRange, markers })),
      history: store.getHistorySummary(),
    })
  const before = snapshot()
  const silent = await run({ script: 'ai.detectBeats("/red.webm")' })
  const short = await run({ script: 'ai.analyzeMusic("/green-tone.webm")' })
  const video = await run({
    script: 'const r=ai.detectBeats("/green-tone.webm"); outputText(r.timeBase,r.start,r.stop)',
  })
  const abort = new AbortController()
  const NativeWorker = window.Worker
  let stopped = 0
  const stopAtDecode = class extends NativeWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options)
      if (!String(url).includes('musicAnalysis.worker')) return
      this.addEventListener('message', (event) => {
        if (event.data?.event?.stage === 'decoding-audio') abort.abort()
      })
      this.terminate = () => {
        stopped++
        super.terminate()
      }
    }
  }
  window.Worker = stopAtDecode
  let cancelled
  try {
    cancelled = await run(
      { script: 'ai.analyzeMusic("/pulses.wav"); outputText("late")' },
      abort.signal,
    )
  } finally {
    window.Worker = NativeWorker
  }
  const beats = await run({
    script: 'outputText(ai.detectBeats("/pulses.wav",{start:45,stop:450}))',
  })
  return { before, after: snapshot(), silent, short, video, stopped, cancelled, beats }
}
