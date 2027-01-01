import { sdkHelp } from '@/core/agent/ptc/sdk/help'
import { capabilities } from './fixtures/ptc'
import { createRequire } from 'node:module'
import { it, expect, vi } from 'vitest'
import { createScriptHarness } from './fixtures/scriptHarness'
import { executionSummary } from '@/core/agent/ptc/shared/summary'
import type { Request } from '@/core/agent/ptc/shared/protocol'
import { localMethods, localForms } from '@/core/agent/ptc/shared/computeManifest'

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
  const shown: string[] = []
  const requests: Request[] = []
  const vm = createScriptHarness(
    async (req) => {
      requests.push(req)
      return req.name === 'media.readVisual'
        ? { value: null, pixels: frames[req.args[0] === '/a' ? 0 : 1] }
        : { value: null }
    },
    (text) => shown.push(text),
  )
  const run = (source: string) =>
    vm.run({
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
 const a=media.readVisual('/a')
 const source=np.asarray(a), line=np.slice(source,"0",":")
 np.release(source)
 const gray=cv.Canny(a,50,150)
 outputText(line)
 debug.assert(debug.memory().mediaBytes>=192**2*2)
 outputImage("原图",a)
 outputImage("边缘",gray)
 cv.release(a)
 fs.write('/array.npy',line)
 outputText(np.size(line))
 np.release(line)
 cv.release(gray)
 debug.assert(debug.memory().mediaBytes===0)
 outputImage("已释放",a)
 `),
    ).toMatchObject({ failure: { code: 'invalid_handle' } })
    expect(JSON.parse(shown[0]!)).toMatchObject({ shape: [192], size: 192, dtype: 'uint8' })
    expect(requests[1]).toMatchObject({ name: 'outputImage', args: ['原图', null] })
    expect(requests[2]?.args).toEqual(['边缘', null])
    expect(requests[1]?.pixels).toMatchObject({ width: 192, height: 192, layout: 'gray8' })
    expect(requests[2]?.pixels).toMatchObject({ width: 192, height: 192, layout: 'gray8' })
    expect(requests[3]?.array?.data).toHaveLength(192)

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
    ).toEqual({})
    expect(shown.map((line) => JSON.parse(line))).toMatchObject([
      { x: 51, y: 52 },
      [{ found: true, dx: expect.closeTo(-4, 0), dy: expect.closeTo(-3, 0) }],
      [expect.closeTo(-4, 0), expect.closeTo(-3, 0)],
      { matches: expect.arrayContaining([expect.objectContaining({ dx: -4, dy: -3 })]) },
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
 outputText(np.mean(a));outputText(np.tolist(np.sum(a,0)));outputText(np.tolist(np.multiply(a,2)))
 outputText(np.linalg.det(a));outputText(np.tolist(np.linalg.inv(a)))
 np.random.seed(12); const b=np.random.random([5]); np.random.seed(12)
 outputText(np.sum(np.abs(np.subtract(b,np.random.random([5])))))
 `),
    ).toEqual({})
    expect(shown.map((line) => JSON.parse(line))).toMatchObject([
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
    ])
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
 const arr=np.ones([64,96,4],"uint8"), view=np.slice(arr,"1",":",":")
 fs.write('/out.npy',view)
 const frame=cv.asMat(arr)
 outputImage("数组",frame)
 cv.release(frame)
 debug.assert(debug.memory().mediaBytes===64*96*4)
 np.release(arr)
 debug.assert(debug.memory().mediaBytes===64*96*4)
 np.release(view)
 debug.assert(debug.memory().mediaBytes===0)
 `),
    ).toEqual({})
    expect(requests[0]?.array?.data.buffer.byteLength).toBe(96 * 4)
    expect(requests[1]?.pixels?.data.buffer.byteLength).toBe(64 * 96 * 4)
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
 outputText(np.sum(np.asarray(label))>0);outputText(np.sum(np.asarray(gray)))
 outputText(np.max(cv.cornerHarris(box))>0)
 const shifted=cv.warpAffine(binary,[[1,0,4],[0,1,2]])
 outputText(cv.findContours(shifted).contours[0].box)
 const all=cv.hconcat([cv.blur(gray,3),cv.GaussianBlur(box,3),cv.drawContours(gray,contours.contours)])
 outputText(all.width)
 const tex=media.readVisual('/a')
 outputText(cv.FAST(tex).total>0);outputText(cv.BRISK(tex).total>0);outputText(cv.AKAZE(tex).total>0)
 `),
    ).toEqual({})
    expect(shown.map((line) => JSON.parse(line))).toMatchObject([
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
    ])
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
 outputText(np.tolist(np.where(np.greater(a,1),a,0)));outputText(np.tolist(np.where(np.less(a,2))[0]))
 const mat=np.stack([np.ones([4]),a],1)
 const [x,res,rank,s]=np.linalg.lstsq(mat,np.add(np.multiply(a,5),20))
 outputText(np.tolist(x));outputText(rank);outputText(np.percentile(a,50))
 outputText(np.tolist(np.real(np.ifft(np.fft(a)))))
 outputText(np.tolist(np.linalg.svd(np.eye(2))[1]))
 outputText(np.tolist(np.histogram(a,2)[0]));outputText(np.tolist(np.argsort(np.flip(a))))
 `),
    ).toEqual({})
    expect(shown.map((line) => JSON.parse(line))).toMatchObject([
      [0, 0, 2, 3],
      [0, 1],
      [expect.closeTo(20), expect.closeTo(5)],
      2,
      1.5,
      [0, 1, 2, 3].map((n) => expect.closeTo(n)),
      [1, 1],
      [2, 2],
      [3, 2, 1, 0],
    ])
  } finally {
    vm.dispose()
  }
})

it('executes every published cv and np example in QuickJS against the real compute modules', async () => {
  const { vm, run } = await harness()
  try {
    const setup = `const gray=media.readVisual('/a'),next=media.readVisual('/b'),
      rgba=cv.cvtColor(gray,cv.COLOR_GRAY2RGBA), binary=cv.threshold(gray,128);`
    const help = sdkHelp(capabilities())
    for (const [name, method] of Object.entries(localMethods)) {
      if (name.startsWith('debug.')) continue
      const page = help.page(name)!
      for (const form of localForms(name)) expect(page, name).toContain(name + form)
      expect(page, name).toContain('示例 ' + method.example)
      expect(method.example, name).toContain(name + '(')
      const result = await run(setup + method.example)
      expect(result, name + ' ' + method.example).toEqual({})
    }
  } finally {
    vm.dispose()
  }
}, 30000)

it('names bad parameters and dimensions and keeps array views and image metadata local', async () => {
  const { vm, run, shown, requests } = await harness()
  try {
    const setup = `const f=media.readVisual('/a'),rgba=cv.cvtColor(f,cv.COLOR_GRAY2RGBA),small=cv.crop(f,0,0,20,30),base=np.array([[1,2],[3,4]]),a=np.transpose(base);np.release(base);`
    await run(
      setup +
        `
    const info=debug.inspect(a)
    info.shape[0]=99
    outputText(debug.inspect(f));outputText(debug.inspect(rgba));outputText(debug.inspect(a));outputText(debug.memory())
    outputText(debug.inspect(np.log(np.array([1,-1]))))
    outputText(debug.inspect(np.arange(101)))
  `,
    )
    expect(shown.map((line) => JSON.parse(line))).toMatchObject([
      { type: 'Mat', width: 192, height: 192, layout: 'gray8' },
      { type: 'Mat', width: 192, height: 192, layout: 'rgba8' },
      { type: 'NDArray', shape: [2, 2], size: 4, sample: [1, 3, 2, 4] },
      { images: 3, arrays: 1 },
      { type: 'NDArray', sample: [0, 'NaN'] },
      { type: 'NDArray', size: 101, sample: [0, 25, 50, 75, 100] },
    ])
    for (const [source, issue] of [
      [
        'cv.connectedComponents(f,8,300)',
        { parameter: 'limit', received: 300, expected: 'integer 1..128', code: 'invalid_range' },
      ],
      [
        'cv.hconcat(f,f)',
        { parameter: 'arguments.length', received: 2, expected: expect.stringContaining('数组') },
      ],
      ['cv.vconcat([f,f,small])', { parameter: 'images[2].width', received: 20, expected: '192' }],
      ['cv.hconcat([f,small])', { parameter: 'images[1].height', received: 30, expected: '192' }],
      [
        'cv.threshold(rgba,32)',
        { expected: 'Gray8', received: 'rgba8', message: expect.stringContaining('cv.cvtColor') },
      ],
      [
        'cv.crop(f,182,0,20,30)',
        { parameter: 'crop', expected: expect.stringContaining('192×192') },
      ],
      ['np.zeros([2,-1])', { parameter: 'shape[1]', received: -1 }],
      ['np.mean(a,2)', { parameter: 'axis', received: 2 }],
      ['np.slice(a,":","::0")', { parameter: 'slices[1]' }],
      ['outputText({frame:f})', { parameter: 'arguments[0].frame', received: 'Mat' }],
      ['outputText([a])', { parameter: 'arguments[0][0]', received: 'NDArray' }],
      ['cv.release(small);cv.clone(small)', { code: 'invalid_handle', received: 'released' }],
    ] as const) {
      const result = await run(setup + source)
      expect(result.failure, source).toMatchObject({ ...issue, line: 1 })
    }
    await run(
      setup +
        'cv.release(small);outputText(debug.memory());outputText(debug.inspect(small));cv.release(f);cv.release(rgba);np.release(a);outputText(debug.inspect(a));outputText(debug.memory())',
    )
    expect(shown.slice(-4).map((line) => JSON.parse(line))).toMatchObject([
      { images: 2, arrays: 1 },
      { type: 'Released Mat' },
      { type: 'Released NDArray', shape: [2, 2] },
      { mediaBytes: 0, arrays: 0, images: 0 },
    ])
    expect(requests.every((r) => r.name === 'media.readVisual')).toBe(true)
  } finally {
    vm.dispose()
  }
}, 30000)

it('summarizes VM errors once and keeps missing constraints and nested frames', async () => {
  const { vm, run } = await harness()

  async function summarize(source: string) {
    const { failure } = await run(source)
    return executionSummary({
      failure,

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
    const trace = await summarize('const read=()=>media.readVisual("/a",undefined);read()')
    expect(trace).toContain('arguments[1] 无法序列化，收到 undefined')
    expect(trace).toContain('- 期望：可无损序列化的 JSON 值')
    expect(trace).not.toMatch(/- (位置|参数|实际值)：/)
    expect(trace).toContain('read，@raw:1:')
    expect(trace).toContain('<script>，@raw:1:')
    expect(trace.match(/@raw:/g)).toHaveLength(2)
  } finally {
    vm.dispose()
  }
})

it('requires a nonblank caption and exactly one image before dispatching outputImage', async () => {
  const { vm, run, requests } = await harness()
  try {
    const setup = 'const f=media.readVisual("/a");'
    for (const source of [
      'outputImage(f)',
      'outputImage(f,f)',
      'outputImage(" ",f)',
      'outputImage("",f)',
      'outputImage(1,f)',
      'outputImage("a",f,f)',
    ]) {
      expect(await run(setup + source), source).toMatchObject({
        failure: { code: 'invalid_arguments' },
      })
    }
    expect(await run('outputImage("a",{})')).toMatchObject({
      failure: { code: 'invalid_content_type' },
    })
    expect(requests.map((r) => r.name)).toEqual(Array(6).fill('media.readVisual'))
  } finally {
    vm.dispose()
  }
})
