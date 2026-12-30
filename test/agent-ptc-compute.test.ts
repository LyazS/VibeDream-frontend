import { sdkHelp } from '@/core/agent/ptc/sdk/help'
import { capabilities } from './fixtures/ptc'
import { createRequire } from 'node:module'
import { it, expect, vi } from 'vitest'
import { createVm } from '@/core/agent/ptc/worker/vm'
import { executionSummary } from '@/core/agent/ptc/shared/summary'
import type { Shown } from '@/core/agent/ptc/shared/sdk.generated'
import type { Request } from '@/core/agent/ptc/shared/protocol'
import { computeMethods, localForms } from '@/core/agent/ptc/shared/computeManifest'

// 避免 Vitest 将 OpenCV 的自解析 thenable 当成 Promise 展开。
vi.mock('@techstark/opencv-js', () => ({
  default: createRequire(import.meta.url)('@techstark/opencv-js'),
}))
function texture() {
  const w = 192
  let n = 17
  const source = Uint8Array.from({ length: w * w }, () => {
    n = (Math.imul(1664525, n) + 1013904223) >>> 0
    return n >>> 24
  })
  const frame = (offset: number) => ({
    width: w,
    height: w,
    layout: 'gray8' as const,
    data: source.map((_, i) => source[i + offset] ?? 0),
  })
  return [frame(0), frame(3 * w + 4)]
}
async function harness() {
  const frames = texture()
  const shown: Shown[] = []
  const requests: Request[] = []
  let serial = 0
  const vm = await createVm(
    async (req) => {
      requests.push(req)
      return req.name === 'media.readVisual'
        ? { value: null, pixels: frames[req.args[0] === '/a' ? 0 : 1] }
        : { value: null }
    },
    (items) => shown.push(...items),
  )
  const run = (source: string) =>
    vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source,
      options: {},
      filename: '@raw',
      deadline: Date.now() + 20000,
    })
  return { shown, requests, vm, run }
}
it('runs real OpenCV and array views across calls, sends only requested outputs and releases shared buffers', async () => {
  const { vm, shown, requests, run } = await harness()
  try {
    expect(
      await run(`
 state.a=media.readVisual('/a')
 state.line=np.slice(np.asarray(state.a), "0", ":")
 state.gray=cv.Canny(state.a, 50, 150)
 outputText(state.line)
 `),
    ).toEqual({ closed: false })
    expect(shown[0]).toMatchObject({ value: { shape: [192], size: 192, dtype: 'uint8' } })
    expect(vm.usage().mediaBytes).toBeGreaterThanOrEqual(192 ** 2 * 2)
    expect(
      await run(`
 outputImage("原图",state.a)
 outputImage("边缘",state.gray)
 cv.release(state.a)
 fs.write('/array.npy',state.line)
 outputText(np.size(state.line))
 np.release(state.line)
 delete state.gray
 `),
    ).toEqual({ closed: false })
    expect(requests[1]).toMatchObject({ name: 'outputImage', args: ['原图', null] })
    expect(requests[2]?.args).toEqual(['边缘', null])
    expect(requests[1]?.pixels).toHaveLength(1)
    expect(requests[2]?.pixels).toHaveLength(1)
    expect(requests[3]?.array?.data).toHaveLength(192)
    expect(await run('outputImage("已释放",state.a)')).toMatchObject({
      failure: { code: 'invalid_handle' },
    })
    expect(vm.usage().mediaBytes).toBe(0)
    expect(await run('np.ones([100000,100000])')).toMatchObject({
      failure: { code: 'memory_exceeded' },
    })
    expect(await run('cv.clone({width:1,height:1})')).toMatchObject({
      failure: { code: 'invalid_handle' },
    })
  } finally {
    vm.dispose()
  }
}, 30000)
it('recovers a known translation from template, optical flow and ORB matches', async () => {
  const { vm, run, shown } = await harness()
  try {
    expect(
      await run(`
 const a=media.readVisual('/a'), b=media.readVisual('/b')
 outputText(cv.matchTemplate(b,cv.crop(a,55,55,30,30)))
 outputText(cv.calcOpticalFlowPyrLK(a,b,[{x:95,y:95}]))
 const dense=cv.calcOpticalFlowFarneback(a,b)
 outputText(np.tolist(np.slice(dense,"95","95",":")))
 outputText(cv.matchFeatures(a,b,3))
 `),
    ).toEqual({ closed: false })
    expect(shown).toMatchObject([
      { value: { x: 51, y: 52 } },
      { value: [{ found: true, dx: expect.closeTo(-4, 0), dy: expect.closeTo(-3, 0) }] },
      { value: [expect.closeTo(-4, 0), expect.closeTo(-3, 0)] },
      { value: { matches: expect.arrayContaining([expect.objectContaining({ dx: -4, dy: -3 })]) } },
    ])
  } finally {
    vm.dispose()
  }
}, 30000)
it('performs array arithmetic, linear algebra and seeded sampling and validates arguments', async () => {
  const { vm, shown, run } = await harness()
  try {
    expect(
      await run(`
 const a=np.array([[1,2],[3,4]],"float32")
 outputText(np.mean(a),np.tolist(np.sum(a,0)),np.tolist(np.multiply(a,2)))
 outputText(np.linalg.det(a),np.tolist(np.linalg.inv(a)))
 np.random.seed(12); const b=np.random.random([5]); np.random.seed(12)
 outputText(np.sum(np.abs(np.subtract(b,np.random.random([5])))))
 `),
    ).toEqual({ closed: false })
    expect(shown).toMatchObject(
      [
        2.5,
        [4, 6],
        [
          [2, 4],
          [6, 8],
        ],
        expect.closeTo(-2),
        [
          [expect.closeTo(-2), expect.closeTo(1)],
          [expect.closeTo(1.5), expect.closeTo(-0.5)],
        ],
        0,
      ].map((value) => ({ value })),
    )
    for (const s of [
      'np.array([[0],[1,2]])',
      'np.tolist(np.ones(10000))',
      'np.array([1],"float16")',
      'np.zeros([1,-1])',
      'np.random.choice(1,2,false)',
    ]) {
      expect((await run(s)).failure, s).toBeDefined()
    }
  } finally {
    vm.dispose()
  }
}, 30000)

it('counts views once and never sends the shared numerical Wasm heap across the bridge', async () => {
  const { vm, run, requests } = await harness()
  try {
    expect(
      await run(`
 state.arr=np.ones([64,96,4],"uint8")
 state.view=np.slice(state.arr,"1",":",":")
 fs.write('/out.npy',state.view)
 outputImage("数组",cv.asMat(state.arr))
 `),
    ).toEqual({ closed: false })
    expect(vm.usage().mediaBytes).toBe(64 * 96 * 4)
    expect(requests[0]?.array?.data.buffer.byteLength).toBe(96 * 4)
    expect(requests[1]?.pixels?.[0]?.data.buffer.byteLength).toBe(64 * 96 * 4)
    await run('np.release(state.arr)')
    expect(vm.usage().mediaBytes).toBe(64 * 96 * 4)
    await run('np.release(state.view)')
    expect(vm.usage().mediaBytes).toBe(0)
  } finally {
    vm.dispose()
  }
})
it('detects geometry, corners and components, transforms coordinates, draws text and concatenates immutable results', async () => {
  const { vm, run, shown } = await harness()
  try {
    expect(
      await run(`
 const gray=cv.asMat(np.zeros([128,128],"uint8"))
 const box=cv.rectangle(gray,{x:15,y:15},{x:85,y:85},255,-1)
 const binary=cv.threshold(box,128)
 const contours=cv.findContours(binary)
 outputText(contours.contours[0].box)
 const [labels,stats]=cv.connectedComponents(binary)
 outputText(stats.components[0].area)
 const edges=cv.Canny(box,40,120)
 outputText(cv.HoughLinesP(edges,25,25,3).total>0)
 const label=cv.putText(gray,'P',{x:10,y:40},1,255)
 outputText(np.sum(np.asarray(label))>0,np.sum(np.asarray(gray)))
 outputText(np.max(cv.cornerHarris(box))>0)
 const shifted=cv.warpAffine(binary,[[1,0,4],[0,1,2]])
 outputText(cv.findContours(shifted).contours[0].box)
 const all=cv.hconcat([cv.blur(gray,3),cv.GaussianBlur(box,3),cv.drawContours(gray,contours.contours)])
 outputText(all.width)
 const tex=media.readVisual('/a')
 outputText(cv.FAST(tex).total>0,cv.BRISK(tex).total>0,cv.AKAZE(tex).total>0)
 `),
    ).toEqual({ closed: false })
    expect(shown).toMatchObject(
      [
        { x: 15, y: 15, width: 71, height: 71 },
        5041,
        true,
        true,
        0,
        true,
        { x: 19, y: 17 },
        384,
        true,
        true,
        true,
      ].map((value) => ({ value })),
    )
  } finally {
    vm.dispose()
  }
}, 30000)
it('covers transforms, sorting, broadcasting and solution tuples', async () => {
  const { vm, run, shown } = await harness()
  try {
    expect(
      await run(`
 const a=np.arange(4)
 outputText(np.tolist(np.where(np.greater(a,1),a,0)),np.tolist(np.where(np.less(a,2))[0]))
 const mat=np.stack([np.ones([4]),a],1)
 const [x,res,rank,s]=np.linalg.lstsq(mat,np.add(np.multiply(a,5),20))
 outputText(np.tolist(x),rank,np.percentile(a,50))
 outputText(np.tolist(np.real(np.ifft(np.fft(a)))))
 outputText(np.tolist(np.linalg.svd(np.eye(2))[1]))
 outputText(np.tolist(np.histogram(a,2)[0]),np.tolist(np.argsort(np.flip(a))))
 `),
    ).toEqual({ closed: false })
    expect(shown).toMatchObject(
      [
        [0, 0, 2, 3],
        [0, 1],
        [expect.closeTo(20), expect.closeTo(5)],
        2,
        1.5,
        [0, 1, 2, 3].map((n) => expect.closeTo(n)),
        [1, 1],
        [2, 2],
        [3, 2, 1, 0],
      ].map((value) => ({ value })),
    )
  } finally {
    vm.dispose()
  }
})

it('executes every published cv and np example in QuickJS against the real compute modules', async () => {
  const { vm, run } = await harness()
  try {
    expect(
      await run(`
      state.gray=media.readVisual('/a')
      state.next=media.readVisual('/b')
      state.rgba=cv.cvtColor(state.gray,cv.COLOR_GRAY2RGBA)
      state.binary=cv.threshold(state.gray,128)
    `),
    ).toEqual({ closed: false })
    const { pages } = sdkHelp(capabilities())
    for (const [name, method] of Object.entries(computeMethods)) {
      const page = pages[name]!
      for (const form of localForms(name)) expect(page, name).toContain(name + form)
      expect(page, name).toContain('示例 ' + method.example)
      expect(method.example, name).toContain(name + '(')
      const result = await run('const {gray,next,rgba,binary}=state; ' + method.example)
      expect(result, name + ' ' + method.example).toEqual({ closed: false })
    }
  } finally {
    vm.dispose()
  }
}, 30000)

it('names bad parameters and dimensions and keeps array views and image metadata local', async () => {
  const { vm, run, shown, requests } = await harness()
  try {
    await run(`
    state.f=media.readVisual('/a')
    state.rgba=cv.cvtColor(state.f,cv.COLOR_GRAY2RGBA)
    state.small=cv.crop(state.f,0,0,20,30)
    state.a=np.transpose(np.array([[1,2],[3,4]]))
    const info=debug.inspect(state.a)
    info.shape[0]=99
    outputText(debug.inspect(state.f),debug.inspect(state.rgba),debug.inspect(state.a),debug.memory())
    outputText(debug.inspect(np.log(np.array([1,-1]))))
    outputText(debug.inspect(np.arange(101)))
  `)
    expect(shown).toMatchObject([
      { value: { type: 'Mat', width: 192, height: 192, layout: 'gray8' } },
      { value: { type: 'Mat', width: 192, height: 192, layout: 'rgba8' } },
      { value: { type: 'NDArray', shape: [2, 2], size: 4, sample: [1, 3, 2, 4] } },
      { value: { images: 3, arrays: 1 } },
      { value: { type: 'NDArray', sample: [0, 'NaN'] } },
      { value: { type: 'NDArray', size: 101, sample: [0, 25, 50, 75, 100] } },
    ])
    for (const [source, issue] of [
      [
        'cv.connectedComponents(state.f,8,300)',
        { parameter: 'limit', received: 300, expected: 'integer 1..128', code: 'invalid_range' },
      ],
      [
        'cv.hconcat(state.f,state.f)',
        { parameter: 'arguments.length', received: 2, expected: expect.stringContaining('数组') },
      ],
      [
        'cv.vconcat([state.f,state.f,state.small])',
        { parameter: 'images[2].width', received: 20, expected: '192' },
      ],
      [
        'cv.hconcat([state.f,state.small])',
        { parameter: 'images[1].height', received: 30, expected: '192' },
      ],
      [
        'cv.threshold(state.rgba,32)',
        { expected: 'Gray8', received: 'rgba8', message: expect.stringContaining('cv.cvtColor') },
      ],
      [
        'cv.crop(state.f,182,0,20,30)',
        { parameter: 'crop', expected: expect.stringContaining('192×192') },
      ],
      ['np.zeros([2,-1])', { parameter: 'shape[1]', received: -1 }],
      ['np.mean(state.a,2)', { parameter: 'axis', received: 2 }],
      ['np.slice(state.a,":","::0")', { parameter: 'slices[1]' }],
      ['outputText({frame:state.f})', { parameter: 'arguments[0].frame', received: 'Mat' }],
      ['outputText([state.a])', { parameter: 'arguments[0][0]', received: 'NDArray' }],
      [
        'cv.release(state.small);cv.clone(state.small)',
        { code: 'invalid_handle', received: 'released' },
      ],
    ] as const) {
      const result = await run(source)
      expect(result.failure, source).toMatchObject({ ...issue, line: 1 })
    }
    await run(
      'outputText(debug.memory(),debug.inspect(state.small));cv.release(state.f);cv.release(state.rgba);np.release(state.a);outputText(debug.inspect(state.a),debug.memory())',
    )
    expect(shown.slice(-4)).toMatchObject([
      { value: { images: 2, arrays: 1 } },
      { value: { type: 'Released Mat' } },
      { value: { type: 'Released NDArray', shape: [2, 2] } },
      { value: { mediaBytes: 0, arrays: 0, images: 0 } },
    ])
    expect(requests).toHaveLength(1)
  } finally {
    vm.dispose()
  }
}, 30000)

it('summarizes VM errors once and keeps missing constraints and cross-run frames', async () => {
  const { vm, run } = await harness()
  let executionCount = 0
  async function summarize(source: string) {
    const { failure } = await run(source)
    return executionSummary({
      failure,
      runtime: { state: 'ready', executionCount: ++executionCount },
      shown: [],
      subcalls: { succeeded: 0, failed: 0 },
    })
  }
  try {
    expect(await summarize('outputImage("画面")')).toBe(
      [
        '## 执行总结',
        '',
        '### 执行失败',
        '- 错误码：invalid_arguments',
        '- 错误信息：outputImage 需要 2 个参数，收到 1 个',
        '- 位置：@raw:1:12',
        '- 源码：outputImage("画面")',
      ].join('\n'),
    )
    const range = await summarize('np.zeros([2,-1])')
    expect(range).toContain('shape[1] 收到 -1，需要 ')
    expect(range).not.toMatch(/- (参数|实际值|期望)：/)
    expect(await summarize('state.read=()=>media.readVisual("/a",undefined)')).toBe('')
    const trace = await summarize('state.read()')
    expect(trace).toContain('arguments[1] 无法序列化，收到 undefined')
    expect(trace).toContain('- 期望：可无损序列化的 JSON 值')
    expect(trace).not.toMatch(/- (位置|参数|实际值)：/)
    expect(trace).toContain('第 3 次执行，state.read，@raw:1:')
    expect(trace).toContain('第 4 次执行，<script>，@raw:1:')
    expect(trace.match(/@raw:/g)).toHaveLength(2)
  } finally {
    vm.dispose()
  }
})

it('requires a nonblank caption and exactly one image before dispatching outputImage', async () => {
  const { vm, run, requests } = await harness()
  try {
    await run('state.f=media.readVisual("/a")')
    for (const source of [
      'outputImage(state.f)',
      'outputImage(state.f,state.f)',
      'outputImage(" ",state.f)',
      'outputImage("",state.f)',
      'outputImage(1,state.f)',
      'outputImage("a",state.f,state.f)',
    ]) {
      expect(await run(source), source).toMatchObject({ failure: { code: 'invalid_arguments' } })
    }
    expect(await run('outputImage("a",{})')).toMatchObject({
      failure: { code: 'invalid_content_type' },
    })
    expect(requests.map((r) => r.name)).toEqual(['media.readVisual'])
  } finally {
    vm.dispose()
  }
})
