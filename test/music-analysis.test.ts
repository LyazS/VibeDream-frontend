import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioSample } from 'mediabunny'
import {
  alignedSamples,
  readMono,
  StreamingLinearResampler,
} from '@/core/agent/ptc/ai/audioSamples'
import { StreamingLogMel } from '@/core/agent/ptc/ai/beatthis/audioPreprocess'
import { decodeStereo } from '@/core/agent/ptc/ai/music-analysis/audio'
import {
  BeatAudioGaps,
  mapMarksToSource,
  postprocessBeatFrames,
} from '@/core/agent/ptc/ai/beatthis/postprocess'
import { analyzeLogits } from '@/core/agent/ptc/ai/music-analysis/postprocess'
import { analyzeMusicStructure } from '@/core/agent/ptc/ai/music-analysis/music-analysis'
import { detectBeatThis } from '@/core/agent/ptc/ai/beatthis/client'
import { validateRequest } from '@/core/agent/ptc/sdk/validation'
import { analysisMethods } from '@/core/agent/ptc/modules/routes'
import { getPtcProgress } from '@/core/agent/ptc/runtime/progress'
import { ExecutionResources } from '@/core/agent/ptc/runtime/resources'
import type { CallContext } from '@/core/agent/ptc/runtime/execution'
import { PtcError } from '@/core/agent/ptc/shared/protocol'

const { audioFile, worker } = vi.hoisted(() => ({ audioFile: vi.fn(), worker: vi.fn() }))
vi.mock('@/core/asset/files', () => ({ assetFiles: { audioFile } }))
vi.mock('@/core/agent/ptc/modules/access', () => ({ fileContext: () => ({}) }))
vi.mock('@/core/agent/ptc/ai/beatthis/beatThis.worker.ts?worker', () => ({ default: worker }))
vi.mock('@/core/agent/ptc/ai/music-analysis/musicAnalysis.worker.ts?worker', () => ({
  default: worker,
}))

const file = new File(['pcm'], 'music.wav', { type: 'audio/wav' })
const path = '/music.wav'
const analysis = {
  input: { durationSeconds: 120, sampleRate: 44100 },
  bpm: null,
  meter: 4,
  beats: [],
  downbeats: [],
  beatPositions: [],
  segments: [{ start: 0, end: 120, label: 'verse' }],
  editingAnchors: [],
}
type Method = 'ai.detectBeats' | 'ai.analyzeMusic'

function setup(method: Method = 'ai.detectBeats') {
  const abort = new AbortController()
  const resources = new ExecutionResources()
  const ensureMediaReady = vi.fn(async () => {})
  const media = {
    getOriFile: vi.fn(() => file),
    getAudioTrackInfo: vi.fn<() => object | null>(() => ({})),
    duration: 120,
  }
  const asset = {
    id: 'media-original',
    mediaStatus: 'ready',
    duration: 3600,
    metadata: Object.freeze({ info: { seconds: 120 } }),
    runtime: { bunny: { bunnyMedia: media } },
  }
  audioFile.mockReturnValue({ asset })
  const context = {
    method,
    assertActive: () => abort.signal.throwIfAborted(),
    execution: {
      resources,
      signal: abort.signal,
      store: { ensureMediaReady },
      toolCallId: 'test',
    },
  } as unknown as CallContext
  const instance = {
    postMessage: vi.fn(),
    terminate: vi.fn(),
    onmessage: null as null | ((event: { data: unknown }) => void),
    onmessageerror: null as null | (() => void),
    onerror: null as null | ((event: { message: string }) => void),
  }
  worker.mockImplementation(function () {
    return instance
  })
  const invoke = (...args: unknown[]) =>
    analysisMethods[method].handler(
      context,
      validateRequest({ name: method, args, refs: [null, null] }),
    )
  function expectClean() {
    expect(resources.size).toBe(0)
    expect(instance.onmessage).toBeNull()
    expect(instance.onmessageerror).toBeNull()
    expect(instance.onerror).toBeNull()
    expect(getPtcProgress('test')).toBeUndefined()
    expect(instance.terminate).toHaveBeenCalledTimes(1)
  }
  return { invoke, abort, asset, media, resources, instance, ensureMediaReady, expectClean }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('AudioData', class {})
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw Error('Unexpected upload')
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('source timing of decoded audio', () => {
  const rate = 44100
  function packet(at: number, left: number[], right?: number[]) {
    return new AudioSample({
      format: 'f32-planar',
      sampleRate: rate,
      timestamp: at / rate,
      numberOfChannels: right ? 2 : 1,
      data: Float32Array.from(right ? left.concat(right) : left),
    })
  }

  async function* packets(...items: AudioSample[]) {
    yield* items
  }

  it('pads delayed audio, gaps and the tail, keeping the first packet across overlaps', async () => {
    const input = [
      packet(102.4, [0.25, 0.5], [0.75, 1]),
      packet(103, [-1, -0.5]),
      packet(103, [-1]),
      packet(106.6, [0.25]),
    ]
    const closed = input.map((sample) => vi.spyOn(sample, 'close'))
    const mono: number[] = []
    for await (const block of alignedSamples(packets(...input), rate, 99.8 / rate, 110.2 / rate)) {
      mono.push(...readMono(block))
    }
    expect(mono).toEqual([0, 0, 0.5, 0.75, -0.5, 0, 0, 0.25, 0, 0])
    for (const close of closed) expect(close).toHaveBeenCalledOnce()
  })

  it('clips the same packet at the rounded start and exclusive stop', async () => {
    const input = packets(packet(8, [-1, -1, 0.25, 0.5, 0.75, 1, -1]))
    const mono: number[] = []
    for await (const block of alignedSamples(input, rate, 10.4 / rate, 13.6 / rate)) {
      mono.push(...readMono(block))
    }
    expect(mono).toEqual([0.25, 0.5, 0.75, 1])
  })

  it('keeps the full video duration and source positions in both channels', async () => {
    const length = 76 * rate
    const input = packets(
      packet(2 * rate, [0.25, 0.5], [-0.25, -0.5]),
      packet(2 * rate + 1, [1, 0.75]),
      packet(length - 2, [1, 0.5, -1]),
    )
    const progress = vi.fn()
    const channels = new Float32Array(length * 2)
    await decodeStereo(input, rate, 76, channels, progress)
    expect(channels.length).toBe(length * 2)
    for (const [offset, sign] of [
      [0, 1],
      [length, -1],
    ] as const) {
      const first = offset + 2 * rate
      expect([...channels.subarray(first - 1, first + 4)]).toEqual([
        0,
        0.25 * sign,
        0.5 * sign,
        0.75,
        0,
      ])
      expect([...channels.subarray(offset + length - 3, offset + length)]).toEqual([0, 1, 0.5])
    }
    expect(progress).toHaveBeenLastCalledWith(1)
  })

  it('avoids a single unbounded silence allocation and closes the current sample on return', async () => {
    const delayed = packet(rate * 300, [1])
    const close = vi.spyOn(delayed, 'close')
    const stream = alignedSamples(packets(delayed), rate, 0, 660)
    const first = await stream.next()
    expect(first.value).toMatchObject({ sample: null, frameCount: 16384 })
    await stream.return(undefined)
    expect(close).toHaveBeenCalledOnce()
  })

  it('yields no beat features for an empty range in an existing audio track', async () => {
    const feature = vi.fn()
    const mel = new StreamingLogMel(feature)
    const input = packets(packet(0, [1]), packet(4 * rate, [1]))
    for await (const block of alignedSamples(input, rate, 1, 3)) mel.push(readMono(block))
    mel.finish()
    expect(feature).not.toHaveBeenCalled()
    await expect(
      decodeStereo(packets(), rate, 76, new Float32Array(rate * 76 * 2), vi.fn()),
    ).rejects.toThrow('PCM')
  })

  it('maintains interpolation phase across short blocks at high sample rates', () => {
    const resampler = new StreamingLinearResampler(96000, 24000)
    const output: number[] = []
    const take = (samples: Float32Array) => output.push(...samples)
    for (let i = 0; i < 12; i++) resampler.push(Float32Array.of(i), take)
    resampler.finish(take)
    expect(output).toEqual([0, 4, 8])
  })
})

describe('local beat and music analysis', () => {
  it('removes predicted beats on missing PCM, including multi-block gaps in a trimmed range', () => {
    const gaps = new BeatAudioGaps(44100)
    gaps.append(44100, false)
    gaps.append(52920, false)
    gaps.append(44100, true)
    gaps.append(22050, false)
    gaps.append(44100, true)
    gaps.append(44100, false)
    const marks = [22, 37, 52, 65, 66, 95, 96, 110, 111, 140, 141].map((frame) => ({
      sourceFrame: frame + 45,
      beat: 1 as const,
    }))
    expect(gaps.filter(marks, 45).map((mark) => mark.sourceFrame)).toEqual([111, 140, 156, 185])
  })

  it('maps 50 Hz detections to 30 fps source frames, sorting and keeping downbeats on ties', () => {
    expect(
      mapMarksToSource(
        [
          { frame: 25, beat: 4 },
          { frame: 1, beat: 2 },
          { frame: 2, beat: 1 },
          { frame: 2, beat: 3 },
          { frame: 0, beat: 4 },
          { frame: 50, beat: 1 },
          { frame: -2, beat: 1 },
        ],
        { start: 101, stop: 131 },
      ),
    ).toEqual([
      { sourceFrame: 101, beat: 4 },
      { sourceFrame: 102, beat: 1 },
      { sourceFrame: 116, beat: 4 },
    ])
    expect(postprocessBeatFrames([], [])).toEqual([])
    expect(postprocessBeatFrames([0, 25, 50, 75, 100], [0, 100]).map((item) => item.beat)).toEqual([
      1, 2, 3, 4, 1,
    ])
  })

  it('preserves reference log-Mel bins for an impulse across input block boundaries', () => {
    const frames: Float32Array[] = []
    const mel = new StreamingLogMel((frame) => frames.push(frame))
    const pcm = new Float32Array(1024)
    pcm[0] = 1
    mel.push(pcm.subarray(0, 400))
    mel.push(pcm.subarray(400))
    mel.finish()
    // Reference values from the full 128 × 513 Slaney filter bank.
    const bins = [0, 24, 62, 111, 127]
    expect(frames.map((frame) => bins.map((i) => Number(frame[i]!.toFixed(5))))).toEqual([
      [3.61514, 3.70757, 4.32179, 5.59539, 6.01737],
      [0.98902, 1.04964, 1.49763, 2.60451, 3.00194],
      [0, 0, 0, 0, 0],
    ])
  })

  it('snaps ties to the earlier beat, deduplicates downbeats and numbers the remaining beats', () => {
    const marks = postprocessBeatFrames(
      [80, 60, 20, 0, 40, 100, 120],
      [10, 13, 39, 41, 60, 119, 122],
    )
    expect(marks.map(({ frame, beat }) => [frame, beat])).toEqual([
      [0, 1],
      [20, 1],
      [40, 1],
      [60, 1],
      [80, 2],
      [100, 3],
      [120, 1],
    ])
    expect(postprocessBeatFrames([0, 1, 50, 75, 100], [0, 100])[0]).toEqual({ frame: 0.5, beat: 1 })
  })

  it.each([528, 529])(
    'bounds segments and exit anchors by the exact duration plus %i samples',
    (samples) => {
      const duration = 76 + samples / 44100
      const frames = Math.ceil(duration * 100)
      const logits = new Float32Array(frames).fill(-1000)
      const sections = logits.slice()
      sections[2400] = 8
      const result = analyzeLogits(
        logits,
        logits,
        sections,
        new Float32Array(10 * frames),
        duration,
        () => ({ beats: [], positions: [], meter: 4 }),
      )
      expect(result.input.durationSeconds).toBe(duration)
      expect(result.segments.map((s) => [s.start, s.end])).toEqual([
        [0, 24],
        [24, duration],
      ])
      expect(result.editingAnchors.at(-1)).toMatchObject({
        time: duration,
        eventLabel: 'section_exit',
      })
      expect(result.editingAnchors.every((a) => a.time >= 0 && a.time <= duration)).toBe(true)
    },
  )

  it.each(['segment', 'anchor'])(
    'rejects a Worker %s beyond the reported duration',
    async (kind) => {
      const { invoke, instance, expectClean } = setup('ai.analyzeMusic')
      const result =
        kind === 'segment'
          ? { ...analysis, segments: [{ start: 0, end: 120.01, label: 'outro' }] }
          : {
              ...analysis,
              editingAnchors: [
                { time: 120.01, id: 'a', eventLabel: 'section_exit', strength: 1, roles: [] },
              ],
            }
      instance.postMessage.mockImplementation(() =>
        instance.onmessage!({ data: { id: 1, type: 'done', result } }),
      )
      await expect(invoke(path)).rejects.toMatchObject({ code: 'analysis_failed' })
      expectClean()
    },
  )

  it('uses seconds for timing and ordinals for beat positions', () => {
    const logits = new Float32Array(200).fill(-8)
    const result = analyzeLogits(logits, logits, logits, new Float32Array(2000), 2, () => ({
      beats: [0.25, 0.75, 1.25],
      positions: [1, 2, 3],
      meter: 3,
    }))
    expect(result).toMatchObject({
      input: { durationSeconds: 2, sampleRate: 44100 },
      bpm: 120,
      meter: 3,
      beats: [0.25, 0.75, 1.25],
      downbeats: [0.25],
      beatPositions: [1, 2, 3],
      editingAnchors: expect.any(Array),
    })
  })

  it.each([
    ['ai.analyzeMusic', [path, {}]],
    ['ai.detectBeats', [path, { cache: true }]],
    ['ai.detectBeats', [path, { start: -1 }]],
    ['ai.detectBeats', [path, { stop: 1.5 }]],
    ['ai.detectBeats', [path, { start: 3, stop: 3 }]],
    ['ai.detectBeats', [path, null]],
    ['ai.detectBeats', ['relative.wav']],
    ['ai.analyzeMusic', [{ path }]],
  ] as [Method, unknown[]][])(
    'rejects invalid %s arguments %j before starting work',
    (method, args) => {
      expect(() => setup(method).invoke(...args)).toThrow(PtcError)
      expect(audioFile).not.toHaveBeenCalled()
      expect(worker).not.toHaveBeenCalled()
    },
  )

  it('reads the original file for each invocation and leaves the project unchanged', async () => {
    const { invoke, instance, asset, media, ensureMediaReady, resources } = setup()
    const snapshot = JSON.stringify(asset)
    instance.postMessage.mockImplementation(() => {
      expect(resources.size).toBe(0)
      instance.onmessage!({ data: { id: 1, type: 'progress', event: { current: 42, total: 100 } } })
      expect(getPtcProgress('test')?.percent).toBe(42)
      instance.onmessage!({ data: { id: 1, type: 'done', result: [] } })
    })
    for (const range of [
      { start: 10, stop: 55 },
      { start: 0, stop: 3600 },
    ]) {
      const options = range.start ? [range] : []
      await expect(invoke(path, ...options)).resolves.toEqual({
        value: { timeBase: 'source', ...range, beats: [] },
      })
      expect(instance.postMessage).toHaveBeenLastCalledWith(
        { id: 1, input: { file, sourceRange: range } },
        [],
      )
      expect(resources.size).toBe(0)
      expect(getPtcProgress('test')).toBeUndefined()
    }
    expect(worker).toHaveBeenCalledTimes(2)
    expect(ensureMediaReady).not.toHaveBeenCalled()
    expect(audioFile).toHaveBeenCalledTimes(2)
    expect(media.getOriFile).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(asset)).toBe(snapshot)
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([76, 660])('accepts whole-file analysis at %i seconds', async (seconds) => {
    const { invoke, instance, media, expectClean } = setup('ai.analyzeMusic')
    media.duration = seconds
    const result = {
      ...analysis,
      input: { durationSeconds: seconds, sampleRate: 44100 },
      segments: [{ start: 0, end: seconds, label: 'verse' }],
    }
    instance.postMessage.mockImplementation(() =>
      instance.onmessage!({ data: { id: 1, type: 'done', result } }),
    )
    await expect(invoke(path)).resolves.toEqual({ value: result })
    expect(instance.postMessage).toHaveBeenCalledWith(
      { id: 1, input: { file, expectedDurationSeconds: seconds } },
      [],
    )
    expect(fetch).not.toHaveBeenCalled()
    expectClean()
  })

  it.each([75.99, 660.01])('rejects %f seconds before model initialization', async (seconds) => {
    const { invoke, media } = setup('ai.analyzeMusic')
    media.duration = seconds
    await expect(invoke(path)).rejects.toMatchObject({ code: 'invalid_range' })
    expect(worker).not.toHaveBeenCalled()
  })

  it('rejects out-of-bounds ranges and files without audio', async () => {
    const { invoke, media } = setup()
    await expect(invoke(path, { stop: 3601 })).rejects.toMatchObject({ code: 'invalid_range' })
    media.getAudioTrackInfo.mockReturnValue(null)
    await expect(invoke(path)).rejects.toMatchObject({ code: 'unsupported_asset_type' })
    expect(worker).not.toHaveBeenCalled()
  })

  it('rejects a replacement during readiness before opening either file', async () => {
    const { invoke, media, asset, ensureMediaReady } = setup()
    asset.mediaStatus = 'pending'
    ensureMediaReady.mockImplementationOnce(async () => {
      asset.id = 'relinked'
      asset.mediaStatus = 'ready'
    })
    await expect(invoke(path)).rejects.toMatchObject({ code: 'clip_changed' })
    expect(ensureMediaReady).toHaveBeenCalledOnce()
    expect(audioFile).toHaveBeenCalledTimes(2)
    expect(media.getOriFile).not.toHaveBeenCalled()
    expect(worker).not.toHaveBeenCalled()
  })

  it.each(['ai.detectBeats', 'ai.analyzeMusic'] as const)(
    'keeps the original %s input during progress and completion, then resolves the next call afresh',
    async (method) => {
      const { invoke, media, instance, asset, expectClean } = setup(method)
      const music = method === 'ai.analyzeMusic'
      const event = music ? { progress: 0.75 } : { current: 3, total: 4 }
      instance.postMessage.mockImplementation(({ id, input }) => {
        expect(input.file).toBe(file)
        asset.mediaStatus = 'missing'
        audioFile.mockImplementation(() => {
          throw new PtcError('path_not_found', 'removed')
        })
        instance.onmessage!({ data: { id, type: 'progress', event } })
        expect(getPtcProgress('test')?.percent).toBe(75)
        instance.onmessage!({ data: { id, type: 'done', result: music ? analysis : [] } })
      })
      await expect(invoke(path)).resolves.toMatchObject({
        value: music ? analysis : { beats: [], stop: 3600 },
      })
      expect(audioFile).toHaveBeenCalledOnce()
      expect(media.getOriFile).toHaveBeenCalledOnce()
      expectClean()
      await expect(invoke(path)).rejects.toMatchObject({ code: 'path_not_found' })
      expect(audioFile).toHaveBeenCalledTimes(2)
      expect(media.getOriFile).toHaveBeenCalledOnce()
    },
  )

  it.each(['ai.detectBeats', 'ai.analyzeMusic'] as const)(
    'interrupts active %s without waiting for Worker acknowledgement',
    async (method) => {
      const { invoke, instance, abort, expectClean } = setup(method)
      instance.postMessage.mockImplementation(() => {
        const late = instance.onmessage!
        abort.abort(new PtcError('cancelled', 'stop'))
        late({ data: { id: 1, type: 'done', result: [] } })
      })
      await expect(invoke(path)).rejects.toMatchObject({ code: 'cancelled' })
      expectClean()
    },
  )

  it('checks cancellation before constructing and again before sending', async () => {
    const { abort, instance } = setup()
    const config = { signal: AbortSignal.abort() }
    await expect(analyzeMusicStructure(file, 120, config)).rejects.toMatchObject({
      name: 'AbortError',
    })
    await expect(detectBeatThis({ start: 0, stop: 20 }, file, config)).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(worker).not.toHaveBeenCalled()
    worker.mockImplementation(function () {
      abort.abort()
      return instance
    })
    await expect(analyzeMusicStructure(file, 120, { signal: abort.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(instance.postMessage).not.toHaveBeenCalled()
    expect(instance.terminate).toHaveBeenCalledOnce()
  })

  it('releases progress on construction failure', async () => {
    const { invoke, resources } = setup()
    worker.mockImplementation(() => {
      throw Error('construct')
    })
    await expect(invoke(path)).rejects.toMatchObject({ code: 'analysis_failed' })
    expect(getPtcProgress('test')).toBeUndefined()
    expect(resources.size).toBe(0)
  })

  it.each(['send', 'message', 'error', 'model', 'malformed'])(
    'cleans up a %s failure only once',
    async (failure) => {
      const { invoke, media, instance, expectClean } = setup()
      instance.postMessage.mockImplementation(() => {
        if (failure === 'send') throw Error('send')
        if (failure === 'message') instance.onmessageerror!()
        if (failure === 'error') instance.onerror!({ message: 'error' })
        if (failure === 'model')
          instance.onmessage!({ data: { id: 1, type: 'error', message: 'model failed' } })
        if (failure === 'malformed')
          instance.onmessage!({ data: { id: 1, type: 'done', result: [{ beat: 0 }] } })
      })
      await expect(invoke(path)).rejects.toMatchObject({ code: 'analysis_failed' })
      expect(audioFile).toHaveBeenCalledOnce()
      expect(media.getOriFile).toHaveBeenCalledOnce()
      expectClean()
    },
  )
})

it('resamples directly into the real DSP input and frees it on decode failure, cancellation and completion', async () => {
  const { readFileSync } = await import('node:fs')
  const { WasmDspEngine } = await import('@/core/agent/ptc/ai/music-analysis/dsp')
  const binary = readFileSync('src/core/agent/ptc/ai/music-analysis/dsp-engine.wasm')
  vi.stubGlobal('fetch', async () => new Response(binary))
  const compiled = vi.spyOn(WebAssembly, 'instantiate')
  type Dsp = { memory: WebAssembly.Memory; engine_input_ptr: () => number }
  const length = 76 * 44100
  try {
    const failure = new Error('decoder failed')
    await expect(
      WasmDspEngine.create(length, async () => {
        throw failure
      }),
    ).rejects.toBe(failure)
    const { instance } = await compiled.mock.results[0]!.value
    const wasm = instance.exports as Dsp
    expect(wasm.engine_input_ptr()).toBe(0)
    const rate = 22050
    const packet = () =>
      new AudioSample({
        format: 'f32-planar',
        sampleRate: rate,
        timestamp: 0,
        numberOfChannels: 2,
        data: Float32Array.of(0, 1, 0, 0, -1, 0),
      })
    async function* packets(first: AudioSample) {
      yield first
    }
    const current = packet()
    const close = vi.spyOn(current, 'close')
    const abort = new AbortController()
    await expect(
      WasmDspEngine.create(length, (target) =>
        decodeStereo(packets(current), rate, 76, target, () => {
          abort.abort()
          abort.signal.throwIfAborted()
        }),
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(close).toHaveBeenCalledOnce()
    expect(wasm.engine_input_ptr()).toBe(0)
    const engine = await WasmDspEngine.create(length, async (target) => {
      expect(target.buffer).toBe(wasm.memory.buffer)
      expect(target.byteOffset).toBe(wasm.engine_input_ptr())
      expect(target.length).toBe(2 * length)
      await decodeStereo(packets(packet()), rate, 76, target, () => {})
      expect([...target.subarray(0, 6)]).toEqual([0, 0.5, 1, 0.5, 0, 0])
      expect([...target.subarray(length, length + 6)]).toEqual([0, -0.5, -1, -0.5, 0, 0])
      expect(target[length - 1]).toBe(0)
      expect(target[2 * length - 1]).toBe(0)
    })
    try {
      expect(engine.prepareSegment(0).mix.every(Number.isFinite)).toBe(true)
    } finally {
      engine.dispose()
    }
    expect(wasm.engine_input_ptr()).toBe(0)
  } finally {
    compiled.mockRestore()
  }
})
