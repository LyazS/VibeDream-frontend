import { existsSync, readFileSync } from 'node:fs'
import { test, expect, type Page } from '@playwright/test'
import type { RunOutput, RunJsArgs } from '@/core/agent/ptc/shared/sdk.generated'

function invoke(page: Page, method: string, args?: unknown) {
  return page.evaluate(
    async ({ method, args }) => {
      const path = '/test/browser/ptcHarness.ts'
      return (await import(/* @vite-ignore */ path))[method](args)
    },
    { method, args },
  )
}
function run(page: Page, script: string, args: Partial<RunJsArgs> = {}): Promise<RunOutput> {
  return invoke(page, 'run', { script, ...args })
}
function printed(output: RunOutput, index = 0) {
  const item = output.shown[index]
  if (item?.type !== 'text') throw Error('expected text output at ' + index)
  expect(item.text.endsWith('\n')).toBe(true)
  return item.text.slice(0, -1)
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.workspace-name')).toHaveText('automation')
  await invoke(page, 'createProject')
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
})

test('real Worker isolates raw and file scripts, keeps writes silent and reopens the report', async ({
  page,
}) => {
  const first = await run(
    page,
    `const state={n:2}; const local=1; fs.write('/script.js','outputText(typeof local,typeof state,options.n); fs.write("/report.json",{n:options.n})')`,
    { options: { n: 7 } },
  )
  expect(first).toMatchObject({
    shown: [],
  })
  expect(first).not.toHaveProperty('changes')
  const file = await run(page, '/script.js', { mode: 'file', options: { n: 9 } })
  expect(file).toMatchObject({
    scriptPath: '/script.js',
    revision: expect.any(String),
    shown: [{ text: 'undefined undefined 9\n' }],
  })
  const third = await run(
    page,
    `fs.write('/report.json',{n:2}); fs.writeText('/script.js','outputText("new")'); throw Error("after")`,
  )
  expect(third).toMatchObject({
    failure: { code: 'js_error', line: 1 },
  })
  const revised = await run(page, '/script.js', { mode: 'file' })
  expect(revised.shown).toEqual([{ type: 'text', text: 'new\n' }])
  expect(revised.revision).not.toEqual(file.revision)
  const blank = await run(page, `outputText(fs.writeText('/script.js','  ').revision)`)
  expect(await run(page, '/script.js', { mode: 'file' })).toMatchObject({
    scriptPath: '/script.js',
    revision: printed(blank),
    failure: { code: 'invalid_arguments' },
  })
  const missing = await run(page, '/missing.js', { mode: 'file' })
  expect(missing.failure).toBeDefined()
  expect(missing).not.toHaveProperty('revision')
  expect(missing).not.toHaveProperty('scriptPath')
  await invoke(page, 'end')
  // 新建工程首次自动保存前也不能丢失根目录的资产归属。
  await page.reload()
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
  const fresh = await run(
    page,
    `outputText(typeof state, JSON.parse(fs.readText('/report.json').content))`,
  )
  expect(fresh).toMatchObject({
    shown: [{ text: 'undefined {"n":2}\n' }],
  })
})

test('isolates functions, arrays, tracks and prototype mutations in both the same and other chats', async ({
  page,
}) => {
  const { first, other, resumed, fresh } = await invoke(page, 'switchSessions')
  for (const output of [first, other, resumed, fresh]) expect(output.failure).toBeUndefined()
  expect(first.shown).toEqual([])
  expect(printed(other)).toBe('undefined undefined undefined undefined undefined')
  expect(printed(resumed)).toBe('undefined [4,4] resumed')
  expect(resumed.scriptPath).toBe('/reuse.js')
  expect(printed(fresh)).toBe('undefined undefined undefined undefined undefined')
  expect(fresh).not.toHaveProperty('runtime')
})

test('raw and file scripts reject shadowing before edits and keep the session usable', async ({
  page,
}) => {
  const source = `let state = 0
    fs.write('/bad.txt', 'should not run')
    outputText('should not run')
    const { clip } = options`
  const setup = await run(page, "fs.write('/check.js',options.source)", {
    options: { source },
  })
  expect(setup.failure).toBeUndefined()
  for (const mode of ['raw', 'file'] as const) {
    const file = mode === 'file' ? '/check.js' : '@raw'
    const result = await run(page, mode === 'file' ? file : source, { mode })
    expect(result).toMatchObject({
      failure: {
        code: 'js_syntax',
        message: expect.stringContaining('clip'),
        frames: [{ file, line: 4, column: 13 }],
      },
      shown: [],
      subcalls: { succeeded: 0, failed: 0 },
    })
  }
  const next = await run(
    page,
    `
    const state = {n:42}, text = state.n, image = fs.glob('bad.txt').entries
    outputText(text, image)
  `,
  )
  expect(printed(next)).toBe('42 []')
})

test('maps source cuts to frames 15, 45 and 75 and finds no cut in the first shot', async ({
  page,
}) => {
  await page.route(/transnetv2\.worker\.ts\?worker_file/i, (route) => route.abort())
  const id = await invoke(page, 'prepareClip', true)
  expect(await invoke(page, 'writerFrames', '/cuts.webm')).toEqual({ gray: false, frames: 90 })
  const result = await run(
    page,
    `const c=clip.get(options.id), cuts=ai.detectScenes(c)
    fs.write('/shots.json',cuts)
    outputText(clip.split(c,cuts).map(piece=>piece.start))`,
    { options: { id } },
  )
  expect(result).toMatchObject({
    shown: [{ text: '[15,45,75]\n' }],
  })
  const shot = await run(page, 'outputText(ai.detectScenes(clip.get(timeline.clips()[0].id)))')
  expect(shot).toMatchObject({
    shown: [{ text: '{"timeBase":"source","frames":[]}\n' }],
  })
  await invoke(page, 'end')
  const { after, undo, redo } = await invoke(page, 'history')
  expect(after).toHaveLength(3)
  expect(undo).toHaveLength(1)
  expect(redo).toEqual(after)
  expect(
    await run(page, `outputText(JSON.parse(fs.readText('/shots.json').content))`),
  ).toMatchObject({
    shown: [{ text: '{"timeBase":"source","frames":[30,60]}\n' }],
  })
})

test('cuts a trimmed retimed local video using scene detection and undoes just the split', async ({
  page,
}) => {
  // 强制走本机快速检测，不下载 TransNet 模型。
  await page.route(/transnetv2\.worker\.ts\?worker_file/i, (route) => route.abort())
  const id = await invoke(page, 'prepareClip')
  const result = await run(
    page,
    `
    const c=clip.get(timeline.clips({mediaType:"video"})[0].id)
    const cuts=ai.detectScenes(c)
    outputText(c.id,c.sourceStart,c.sourceStop,cuts)
    if(cuts.frames.length) {
      const pieces=clip.split(c,cuts)
      fs.write('/cuts.json',{pieces,cuts})
    }`,
  )
  expect(result).toMatchObject({
    subcalls: { succeeded: 5, failed: 0 },
    shown: [{ text: id + ' 9 81 {"timeBase":"source","frames":[30,60]}\n' }],
  })
  await invoke(page, 'end')
  const { after, undo, redo } = await invoke(page, 'history')
  expect(
    after.map((s: Record<string, number>) => [
      s.timelineStartTime,
      s.timelineEndTime,
      s.clipStartTime,
      s.clipEndTime,
    ]),
  ).toEqual([
    [100, 142, 9, 30],
    [142, 202, 30, 60],
    [202, 244, 60, 81],
  ])
  expect(undo).toHaveLength(1)
  expect(redo).toEqual(after)
  expect(
    (await run(page, `outputText(JSON.parse(fs.readText('/cuts.json').content).pieces.length)`))
      .shown,
  ).toEqual([{ type: 'text', text: '3\n' }])
})
for (const reason of ['cancelled', 'timeout']) {
  test(
    'discards the Worker during a suspended read (' + reason + ') and isolates late replies',
    async ({ page }) => {
      const sample = await invoke(page, 'interruptRead', reason)
      expect(sample).toMatchObject({
        workers: 3,
        terminated: 3,
        result: {
          failure: { code: reason },
          shown: [{ text: 'before\n' }],
          subcalls: { succeeded: 0, failed: 1 },
        },
        resumed: {
          shown: [{ text: 'undefined fresh 0\n' }],
        },
      })
      expect(sample.resumed.failure).toBeUndefined()
    },
  )
}

test('forces a synchronous loop to stop and keeps the committed file in the new environment', async ({
  page,
}) => {
  const cancelled = await invoke(page, 'cancel')
  expect(cancelled.terminated).toBe(1)
  expect(cancelled.immediate).toBe(true)
  expect(cancelled.result).toMatchObject({
    failure: { code: 'cancelled' },
  })
  expect(
    await run(page, `outputText(typeof state,fs.readText('/keep.txt').content)`),
  ).toMatchObject({
    shown: [{ text: 'undefined kept\n' }],
  })
})

test('closes the environment on a JS deadline or pending jobs', async ({ page }) => {
  expect((await run(page, 'outputText(state)')).failure?.code).toBe('js_error')
  expect(await run(page, 'while(true){}', { timeoutMs: 500 })).toMatchObject({
    failure: { code: 'timeout' },
  })
  expect(await run(page, 'outputText(typeof state)')).toMatchObject({
    shown: [{ text: 'undefined\n' }],
  })
  expect(await run(page, `Promise.resolve().then(()=>fs.write('/keep.txt','late'))`)).toMatchObject(
    {
      failure: { code: 'js_error' },
    },
  )
  expect(
    await run(page, 'outputText(typeof state, fs.glob("**/keep.txt").entries.length)'),
  ).toMatchObject({ shown: [{ text: 'undefined 0\n' }] })
})

test('loads the packaged Asyncify binary and creates a fresh VM after uncaught OOM', async ({
  page,
}) => {
  const installed = new URL(import.meta.resolve('@jitl/quickjs-wasmfile-release-asyncify/wasm'))
  let matched = false
  // Worker 在 OOM 后立即销毁，事后无法再通过 Playwright 读取它的响应正文。
  await page.context().route(/\/emscripten-module\.wasm(\?|$)/, async (route) => {
    const response = await route.fetch()
    if (response.headers()['content-type']?.includes('application/wasm'))
      matched = (await response.body()).equals(readFileSync(installed))
    await route.fulfill({ response })
  })
  for (const source of [
    'throw Error("out of memory")',
    'throw Object.create(null)',
    'try { new ArrayBuffer(80*1024**2) } catch { throw Error("out of memory") }',
  ]) {
    expect(await run(page, source)).toMatchObject({ failure: { code: 'js_error' } })
  }
  expect(
    await run(page, 'try { new ArrayBuffer(80*1024**2) } catch {} outputText("ok")'),
  ).toMatchObject({
    shown: [{ text: 'ok\n' }],
  })
  const stack = await run(page, 'function recurse(){recurse()} recurse()')
  expect(['js_error', 'worker_lost']).toContain(stack.failure?.code)
  const result = await run(page, 'const huge=new ArrayBuffer(70 * 1024 ** 2)')
  expect(matched).toBe(true)
  expect(result).toMatchObject({
    failure: { code: 'memory_exceeded' },
  })
  expect(await run(page, 'outputText(typeof state)')).toMatchObject({
    shown: [{ text: 'undefined\n' }],
  })
})

test('filters SDK help, preserves original line endings and refuses unauthorized arguments', async ({
  page,
}) => {
  const result = await run(
    page,
    `
    fs.writeText('/lines.txt',options.text)
    outputText(fs.readText('/lines.txt',{offset:2,limit:1})); outputText(fs.readText('/lines.txt',{offset:9}))
    outputText(fs.readText('/__internal__/README.md').revision, help('fs'))
    for(const call of [
      ()=>fs.write('/__internal__/README.md','X'),
      ()=>fs.write('/data.txt',{}),
      ()=>fs.write('/x.xyz','x'),
      ()=>fs.writeText('/lines.txt','x',{}),
      ()=>fs.readText('/lines.txt',{offset:0}),
      ()=>help('media.readAudio'),
    ]) try {call()} catch(e) {outputText(e.code)}
    outputText(fs.readText('/lines.txt').content)
  `,
    { options: { text: 'one\r\ntwo\nthree\r\n' } },
  )
  expect(JSON.parse(printed(result))).toMatchObject({
    content: 'two\n',
    totalLines: 3,
    truncated: true,
  })
  expect(JSON.parse(printed(result, 1))).toMatchObject({ content: '', truncated: true })
  expect(printed(result, 2)).toMatch(/^null .*fs.writeText/s)
  expect(result.shown.slice(3)).toEqual(
    [
      'read_only',
      'invalid_content_type',
      'unsupported_extension',
      'invalid_arguments',
      'invalid_arguments',
      'unavailable',
      'one\r\ntwo\nthree\r\n',
    ].map((text) => ({ type: 'text', text: text + '\n' })),
  )
  expect(result).not.toHaveProperty('changes')
  expect(result.subcalls).toEqual({ succeeded: 5, failed: 4 })
})

test('discovers bundled skills only under the read-only internal tree', async ({ page }) => {
  const result = await run(
    page,
    `
    const path = '/__internal__/skills'
    const dir = path + '/segmentation'
    const skill = dir + '/SKILL.md'
    const doc = fs.readText(skill)
    const first = fs.readText(skill.toUpperCase(), { limit: 1 })
    outputText(doc.revision, first.truncated, first.content === doc.content.split('\\n')[0]+'\\n')
    outputText(['ai.selectSubject', 'ai.segmentSubject', 'ai.segmentPortrait', 'mask: seed', 'multi-subject.md', 'troubleshooting.md'].every(k=>doc.content.includes(k)))
    outputText(fs.glob('**/SKILL.md', { path }).entries.map(e=>e.path).sort())
    outputText(fs.glob('**/*.md', {path:'/__internal__'}).entries.map(e=>e.path).sort())
    outputText(fs.grep('交集像素数', {path:dir, outputMode:'files_with_matches'}).matches)
    outputText(fs.glob('**/SKILL.md').entries.length,fs.grep('交集像素数').matchCount)
    for (const attempt of [
      () => fs.writeText(skill, 'overwrite'), () => fs.delete(dir, {recursive:true}),
      () => fs.move(skill, '/copy.md'), () => fs.readText(dir + '/unknown.md'),
      () => fs.glob('**', { path: dir + '/missing' })
    ]) try { attempt() } catch (e) { outputText(e.code) }
    outputText(fs.readText(skill).content===doc.content)
  `,
  )
  expect(result.failure).toBeUndefined()
  expect(result).not.toHaveProperty('changes')
  expect(printed(result)).toBe('null true true')
  expect(printed(result, 1)).toBe('true')
  const skills = ['clip-properties', 'custom-effect-js', 'segmentation'].map(
    (name) => '/__internal__/skills/' + name + '/SKILL.md',
  )
  expect(JSON.parse(printed(result, 2))).toEqual(skills)
  const multi = '/__internal__/skills/segmentation/multi-subject.md'
  expect(JSON.parse(printed(result, 3))).toEqual([
    '/__internal__/README.md',
    ...skills,
    multi,
    '/__internal__/skills/segmentation/troubleshooting.md',
  ])
  expect(JSON.parse(printed(result, 4))).toEqual([multi])
  expect(result.shown.slice(5)).toEqual(
    ['0 0', 'read_only', 'read_only', 'read_only', 'path_not_found', 'path_not_found', 'true'].map(
      (text) => ({ type: 'text', text: text + '\n' }),
    ),
  )
})

test('navigates help one level at a time without a virtual SDK directory', async ({ page }) => {
  const output = await run(
    page,
    `
    outputText(help().includes('cv ·'), help().includes('cv.Canny'))
    outputText(help('cv').includes('cv.filter'), help('cv').includes('cv.Canny'))
    outputText(help('cv.filter').includes('cv.Canny('), help('cv.Canny').includes('示例 '))
    outputText(help('types').includes('types.cv'), help('types.cv').includes('Component'), help('Component').includes('area'))
    outputText(help('effect-js').includes('effect-js/rg'), help('effect-js/rg').includes('rg.renderTarget'))
    const path='/__internal__/sdk'
    for(const lookup of [
      ()=>help('all'), ()=>help('list'), ()=>fs.readText(path+'/README.md'),
      ()=>fs.glob('**',{path}), ()=>fs.grep('clip.get',{path})
    ]) try { lookup() } catch(e) { outputText(e.code) }
  `,
  )
  expect(output.failure).toBeUndefined()
  expect(output.shown.map((_, i) => printed(output, i))).toEqual([
    'true false',
    'true false',
    'true true',
    'true true true',
    'true true',
    'unavailable',
    'unavailable',
    'path_not_found',
    'path_not_found',
    'path_not_found',
  ])
  expect(output.subcalls).toEqual({ succeeded: 0, failed: 3 })
})

test('refreshes help and revokes SDK access after permission changes', async ({ page }) => {
  await run(page, 'fs.writeText("/old.txt","ok")')
  await invoke(page, 'revoke', 'fs.writeText')
  const refused = await run(
    page,
    `
    outputText(help('fs'),help().includes('fs.writeText'))
    fs.writeText('/old.txt','changed')`,
  )
  expect(refused).toMatchObject({
    shown: [{ text: expect.stringMatching(/^(?!.*fs.writeText).* false\n$/s) }],
    failure: { code: 'unavailable', tool: 'fs.writeText' },
  })
  expect((await run(page, "outputText(fs.readText('/old.txt').content)")).shown).toEqual([
    { type: 'text', text: 'ok\n' },
  ])
})

test('uses original snapshot identity, rejects stale and copied snapshots before splitting', async ({
  page,
}) => {
  const id = await invoke(page, 'prepareClip')
  const options = { id }
  const setup = 'const c=clip.get(options.id,{groups:[]});'
  const saved = await run(page, setup + 'fs.write("/copy.json",c)', { options })
  expect(saved.failure).toBeUndefined()
  expect(
    await run(
      page,
      `clip.split(JSON.parse(fs.readText('/copy.json').content),{timeBase:'timeline',frames:[120]})`,
    ),
  ).toMatchObject({ failure: { code: 'invalid_snapshot' } })
  expect(
    await run(
      page,
      setup + `c.id='other';c.start=0;clip.split(c,{timeBase:'timeline',frames:[119,120]})`,
      { options },
    ),
  ).toMatchObject({ failure: { code: 'invalid_split_time' } })
  expect(
    await run(
      page,
      setup + `clip.move(c,{start:101});clip.split(c,{timeBase:'timeline',frames:[120]})`,
      { options },
    ),
  ).toMatchObject({ failure: { code: 'clip_changed' } })
  expect(JSON.parse(printed(await run(page, 'outputText(timeline.clips())')))).toMatchObject([
    { id, start: 101 },
  ])
})

test('rechecks cancellation and clip identity after preparing fragments but before removing the original', async ({
  page,
}) => {
  const id = await invoke(page, 'prepareClip')
  for (const code of ['cancelled', 'unavailable', 'clip_changed']) {
    const result = await invoke(page, 'interruptSplit', code)
    expect(result).toMatchObject({
      prepared: true,
      ids: [id],
      result: {
        failure: { code },
      },
    })
  }
})

test('compares real green-tone frames with an independent full-pixel calculation', async ({
  page,
}) => {
  await invoke(page, 'importVideo', 'green-tone.webm')
  const expected = await invoke(page, 'referenceBrightness')
  const result = await run(
    page,
    `
 const read=n=>np.asarray(cv.cvtColor(media.readVisual("/green-tone.webm",n),cv.COLOR_RGBA2GRAY),"float32")
 const a=read(15), b=read(45), meanA=np.mean(a),meanB=np.mean(b)
 outputText({meanA,meanB,stdA:np.std(a),stdB:np.std(b),mad:np.mean(np.abs(np.subtract(a,b))),brighter:meanB>meanA?'B':'A'})
 `,
  )
  expect(result.failure).toBeUndefined()
  expect(result.shown).toHaveLength(1)
  const item = JSON.parse(printed(result))
  // 彩色视频转 RGBA 时，Chromium 软件渲染与 Metal 在蓝色帧上相差一级。
  // 先核对样片特征，再与当前解码器输出的独立逐像素计算精确比较。
  expect([
    [37, 127, 90],
    [38, 127, 89],
  ]).toContainEqual([item.meanA, item.meanB, item.mad].map(Math.round))
  expect(item.brighter).toBe('B')
  for (const [key, value] of Object.entries(expected))
    expect(item).toMatchObject({ [key]: expect.closeTo(value as number, 2) })
  expect(result).not.toHaveProperty('changes')
  expect(await invoke(page, 'previews')).toEqual([])
})

test('retains full resolution across Canny calls, stages ten ordered previews and reopens PNG and NPY in new Worker', async ({
  page,
}) => {
  const one = await run(
    page,
    `
 const f=cv.asMat(np.full([40,2400,4],255,"uint8"))
 const gray=cv.cvtColor(f,cv.COLOR_RGBA2GRAY)
 outputImage("原图",f)
 outputImage("边缘",cv.Canny(gray,50,150))
 for(let n=1;n<=8;n++)outputImage("缩略图"+n,cv.resize(f,20*n,20))
 fs.write('/wide.png',f)
 fs.write('/data.npy',np.array([[1,2,3],[4,5,6]],"float32"))
 fs.write('/edges.js','const f=media.readVisual("/wide.png"),g=cv.cvtColor(f,cv.COLOR_RGBA2GRAY),e=cv.Canny(g,100,200);outputImage("边缘",e);cv.release(e);cv.release(g);cv.release(f);debug.assert(debug.memory().mediaBytes===0)')
 `,
  )
  expect(one.failure).toBeUndefined()
  expect(one.shown).toEqual(
    Array.from({ length: 10 }, (_, attachmentIndex) => ({ type: 'image', attachmentIndex })),
  )
  expect(await invoke(page, 'previews')).toMatchObject(
    [2048, 2048, 20, 40, 60, 80, 100, 120, 140, 160].map((width) => ({ width })),
  )
  expect(await run(page, '/edges.js', { mode: 'file' })).toMatchObject({
    shown: [{ type: 'image' }],
  })
  await invoke(page, 'end')
  await page.reload()
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
  const next = await run(
    page,
    `
 const f=media.readVisual('/wide.png'), a=fs.readArray('/data.npy')
 outputText(typeof gray,f.width,np.mean(a),fs.stat('/data.npy').array)
 for(const fn of [()=>fs.write('/wide.png',f),()=>fs.write('/data.npy',a),()=>media.readVisual('/wide.png',0)])try{fn()}catch(e){outputText(e.code)}
 `,
  )
  expect(next.failure).toBeUndefined()
  expect(printed(next)).toMatch(/^undefined 2400 3\.5 /)
  expect(JSON.parse(printed(next).slice('undefined 2400 3.5 '.length))).toMatchObject({
    shape: [2, 3],
    dtype: 'float32',
  })
  expect(next.shown.slice(1)).toMatchObject([
    { text: 'path_exists\n' },
    { text: 'path_exists\n' },
    { text: 'invalid_arguments\n' },
  ])
  expect(
    await run(
      page,
      `outputText("前");outputText(true,null,[1,2]);outputImage("原始画面",media.readVisual('/wide.png'));outputText();throw Error('bad')`,
    ),
  ).toMatchObject({
    failure: { code: 'js_error' },
    shown: [
      { type: 'text', text: '前\n' },
      { type: 'text', text: 'true null [1,2]\n' },
      { type: 'image', attachmentIndex: 0 },
      { type: 'text', text: '\n' },
    ],
  })
  expect(await invoke(page, 'previews')).toMatchObject([{ width: 2048, description: '原始画面' }])
})

test('only commits closed video writers, aborts open writers and reopens decoded frames in a new turn', async ({
  page,
}) => {
  const first = await run(
    page,
    `
 const opts={width:96,height:64,fps:30}
 const f=cv.asMat(np.full([64,96,4],255,"uint8"))
 const w=fs.createVideo('/out.webm',opts)
 for(let i=0;i<4;i++)w.write(f)
 const pending=fs.createVideo('/aborted.webm',opts)
 pending.write(f)
 outputText(w.close().path)
 throw Error('after commit')
 `,
  )
  expect(first).toMatchObject({
    failure: { code: 'js_error', message: 'after commit' },
    shown: [{ text: '/out.webm\n' }],
  })
  expect(printed(await run(page, 'outputText(typeof pending)'))).toBe('undefined')
  await invoke(page, 'end')
  await page.reload()
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
  const next = await run(
    page,
    `
 const opts={width:96,height:64,fps:30}
 const w=fs.createVideo('/aborted.webm',opts)
 w.abort()
 outputText(media.readVisual('/out.webm',1).width)
 for(const fn of [()=>fs.createVideo('/out.webm',opts),()=>fs.stat('/aborted.webm'),()=>media.readVisual('/out.webm',4)])try{fn()}catch(e){outputText(e.code)}
 `,
  )
  expect(next.failure).toBeUndefined()
  expect(next.shown).toMatchObject([
    { text: '96\n' },
    { text: 'path_exists\n' },
    { text: 'path_not_found\n' },
    { text: 'time_out_of_range\n' },
  ])
})

test('limits attachment access to current user references, imports original pixels and renders a different timeline resolution', async ({
  page,
}) => {
  const ids = await invoke(page, 'seedImages')
  const output = await run(
    page,
    `
 const [id,other]=options.ids
 for(const fn of [()=>media.readVisual({attachmentId:other}),()=>fs.importAttachment(other)])try{fn()}catch(e){outputText(e.code)}
 outputText(media.readVisual({attachmentId:id}).width)
 const {path}=fs.importAttachment(id)
 outputText(path,fs.stat(path).media.width)
 const p=project.update(project.get(),{canvas:{width:480,height:270}})
 const t=timeline.tracks({type:'video'})[0]
 timeline.insert(path,{trackId:t.id,start:0})
 const frame=media.readVisual(media.TIMELINE,0)
 outputText(frame.width,frame.height,p.canvas)
 `,
    { options: { ids } },
  )
  expect(output.failure).toBeUndefined()
  expect(output.shown).toMatchObject([
    { text: 'attachment_not_found\n' },
    { text: 'attachment_not_found\n' },
    { text: '2400\n' },
    { text: '/source.png 2400\n' },
    { text: '480 270 {"width":480,"height":270,"presetKey":null}\n' },
  ])
})

test('queries and edits tracks, project and clips with snapshot identity, absolute time and static properties', async ({
  page,
}) => {
  await invoke(page, 'importVideo', 'green-tone.webm')
  const result = await run(
    page,
    `
 const p=project.get()
 project.update(p,{description:"abc"})
 try{project.update(p,{description:'def'})}catch(e){outputText(e.code)}
 outputText(time.code2frame("00:00:01+15"),time.frame2code(45),time.second2code(1.5),time.code2second("00:00:01+15"),time.second2frame(1.5),time.frame2second(45))
 let t=timeline.addTrack("video")
 const old=t
 t=timeline.updateTrack(t,{name:"edited",muted:true})
 t=timeline.moveTrack(t,0)
 outputText(t)
 const r=timeline.insert("/green-tone.webm",{trackId:t.id,start:5,sourceStart:10,sourceStop:40})
 let c=clip.get(r.id)
 outputText(time.resolveCut(c,"source",15))
 c=clip.move(c,{trackId:t.id,start:c.start})
 c=clip.resize(c,{stop:c.stop})
 debug.assert(c.id===r.id && c.start===5 && c.stop===35)
 c=clip.move(c,{start:15})
 c=clip.resize(c,{stop:40})
 c=clip.update(c,{"visual.rotation":22})
 outputText(c.start,c.stop,c.sourceStop,c.visual.rotation)
 const stale=c
 c=clip.update(c,{"visual.rotation":3,"audio.volume":0.25})
 outputText(c.visual.rotation,c.audio.volume,typeof keyframes)
 for(const fn of [()=>clip.update(stale,{"visual.rotation":4}),()=>clip.get(c.id,{at:20}),()=>clip.remove([{...c}]),()=>timeline.removeTrack(old)])try{fn()}catch(e){outputText(e.code)}
 const full=timeline.tracks({trackIds:[t.id],includeClips:true})[0]
 outputText(clip.remove([full.clips[0],c]).removedIds.length)
 outputText(timeline.removeTrack(t).removedClipCount)
 `,
  )
  expect(result.failure).toBeUndefined()
  expect(printed(result)).toBe('match_failed')
  expect(printed(result, 1)).toBe('45 00:00:01+15 00:00:01+15 1.5 45 1.5')
  expect(JSON.parse(printed(result, 2))).toMatchObject({ name: 'edited', index: 0, muted: true })
  expect(JSON.parse(printed(result, 3))).toMatchObject({ sourceFrame: 15, timelineFrame: 10 })
  expect(printed(result, 4)).toBe('15 40 35 22')
  expect(printed(result, 5)).toBe('3 0.25 undefined')
  expect(result.shown.slice(6)).toMatchObject(
    ['match_failed', 'invalid_arguments', 'invalid_snapshot', 'match_failed', '1', '0'].map(
      (text) => ({ text: text + '\n' }),
    ),
  )
})

test('preserves the original write error and only aborts an open video writer', async ({
  page,
}) => {
  await invoke(page, 'importVideo')
  const setup = `
    const img = media.readVisual('/red.webm', 0)
    const w = fs.createVideo('/bad-size.webm', {width:128,height:128,fps:30})
  `
  const failed = await run(page, setup + 'try { w.write(img) } finally { w.abort() }')
  expect(failed.failure).toMatchObject({
    code: 'invalid_content_type',
    message: '帧尺寸与视频不符',
  })
  expect(failed.subcalls).toEqual({ succeeded: 2, failed: 1 })
  const rejected = await run(page, setup + 'try { w.write(null) } finally { w.abort() }')
  expect(rejected.failure?.code).toBe('invalid_arguments')
  expect(rejected.subcalls).toEqual({ succeeded: 3, failed: 1 })
  expect(await invoke(page, 'stagingFiles')).toEqual([])
})

test('counts a failed stream next only once even when the script closes it again', async ({
  page,
}) => {
  await invoke(page, 'importVideo')
  await page.route(/mediapipe\.worker\.ts/i, (route) => route.abort())
  const result = await run(
    page,
    `
    const s=ai.detectFaces('/red.webm')
    try { s.next() } finally { s.return() }
  `,
  )
  expect(result.failure?.code).toBe('analysis_failed')
  expect(result.subcalls).toEqual({ succeeded: 1, failed: 1 })
})

test('previews deletion across the 100 hour boundary in exact timeline frames', async ({
  page,
}) => {
  await invoke(page, 'importVideo')
  const result = await run(
    page,
    `
    const t=timeline.tracks({type:'video'})[0]
    timeline.insert('/red.webm',{trackId:t.id,start:10799999,sourceStop:2})
    outputText(fs.delete('/red.webm',{dryRun:true}).preview.timelineRefs)
    outputText(fs.delete('/red.webm').removedTimelineClips)
  `,
  )
  expect(result.failure).toBeUndefined()
  expect(JSON.parse(printed(result))).toMatchObject({
    count: 1,
    items: [{ start: 10799999, stop: 10800001 }],
  })
  expect(printed(result, 1)).toBe('1')
})

test('searches text, performs ordered moves and previews recursive deletion, builds and edits an effect package', async ({
  page,
}) => {
  const result = await run(
    page,
    `
 fs.mkdir('/tests')
 fs.write('/a.txt','hello')
 fs.write('/b.txt','hello')
 outputText(fs.move(['/a.txt','/b.txt'],'/tests'))
 outputText(fs.move('/tests/b.txt','/renamed.txt'))
 outputText(fs.grep('HELLO',{outputMode:'count'}).matchCount,fs.glob('**/*.txt').entries.length)
 fs.mkdir('/fx',{type:'custom-effect'})
 outputText(fs.glob('**/*',{path:'/fx'}).entries.length,effects.compile('/fx').compiledItemCount)
 const t=timeline.addTrack('effect')
 const r=timeline.insert('/fx',{trackId:t.id,start:10})
 let e=clip.get(r.id)
 e=clip.resize(clip.move(e,{start:20}),{start:25,stop:70})
 outputText(e.duration)
 clip.remove([e])
 timeline.removeTrack(t)
 outputText(fs.delete('/tests',{dryRun:true,recursive:true}).preview.assets,fs.readText('/tests/a.txt').content)
 try{fs.delete('/tests')}catch(e){outputText(e.code)}
 outputText(fs.delete('/tests',{recursive:true}).deleted.path)
 `,
  )
  expect(result.failure).toBeUndefined()
  expect(JSON.parse(printed(result))).toMatchObject([
    { from: '/a.txt', to: '/tests/a.txt' },
    { from: '/b.txt', to: '/tests/b.txt' },
  ])
  expect(JSON.parse(printed(result, 1))).toMatchObject([
    { from: '/tests/b.txt', to: '/renamed.txt' },
  ])
  expect(result.shown.slice(2)).toMatchObject(
    ['2 2', '4 0', '45', '1 hello', 'directory_not_empty', '/tests'].map((text) => ({
      text: text + '\n',
    })),
  )
})

test('closes first-frame encoders even when the capability probe outlives the script', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  for (const phase of ['probe', 'gray-probe', 'abort', 'return', 'stop', 'flush']) {
    const { result, staging, onReturn, late, encoded, cancellations } = await invoke(
      page,
      'watchEncoderCleanup',
      phase,
    )
    const probing = phase === 'probe' || phase === 'gray-probe'
    const stopped = phase !== 'abort' && phase !== 'return'
    expect(result.failure?.code, phase).toBe(stopped ? 'cancelled' : undefined)
    expect(staging, phase).toBe(0)
    if (phase !== 'flush') expect(onReturn, phase).toEqual(probing ? [] : ['closed'])
    expect(late, phase).toEqual(['closed'])
    expect(encoded, phase).toBe(probing ? 0 : 1)
    expect(cancellations, phase).toBe(1)
    expect(printed(await run(page, 'outputText(fs.glob("**/*.webm").entries.length)'))).toBe('0')
  }
  expect(errors).toEqual([])
})

for (const failures of [1, 2]) {
  test(
    'handles ' + failures + ' staging deletion failures after committing a video',
    async ({ page }) => {
      const { result, attempts, files } = await invoke(page, 'failStagingCleanup', failures)
      expect(attempts).toHaveLength(2)
      expect(attempts[0]).toBe(attempts[1])
      expect(printed(result)).toBe('/published.webm')
      expect(result.failure).toBeUndefined()
      expect(files).toBe(failures === 1 ? 0 : 1)
      expect(printed(await run(page, 'outputText(fs.stat("/published.webm").path)'))).toBe(
        '/published.webm',
      )
    },
  )
}

test('aborts a live video writer on cancellation, timeout, Worker loss and page exit, preserving committed files', async ({
  page,
}) => {
  for (const reason of ['cancelled', 'worker_lost', 'timeout', 'page_exit']) {
    const result = await invoke(page, 'interruptWriter', reason)
    expect(result).toMatchObject({
      failure: { code: reason === 'page_exit' ? 'cancelled' : reason },
      shown: [{ type: 'image', attachmentIndex: 0 }],
    })
    expect(result).not.toHaveProperty('changes')
    expect(await invoke(page, 'stagingFiles')).toEqual([])
    if (reason === 'page_exit') {
      await page.reload()
      await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
    }
    const fresh = await run(
      page,
      `
    outputText(fs.glob("**/*.webm").entries,JSON.parse(fs.readText("/"+options.reason+".json").content))
    fs.createVideo("/pending.webm",{width:96,height:64,fps:30}).abort()
   `,
      { options: { reason } },
    )
    expect(fresh.failure).toBeUndefined()
    expect(fresh).not.toHaveProperty('runtime')
    expect(printed(fresh)).toBe('[] ' + JSON.stringify({ reason }))
    await invoke(page, 'end')
  }
})

test('writes a numbered silent WebM, reloads all image formats, stitches sampled frames and inserts the movie', async ({
  page,
}) => {
  const saved = await run(
    page,
    `
 const w=fs.createVideo('/movie.webm',{width:64,height:48,fps:30,pixelFormat:'rgba'})
 for(let i=0;i<90;i++){
   const gray=cv.asMat(np.full([48,64],i<30?40:i<60?120:210,'uint8'))
   if(i===15)for(const ext of ['png','jpg','webp'])fs.write('/still.'+ext,gray)
   w.write(cv.cvtColor(gray,cv.COLOR_GRAY2RGBA))
 }
 fs.write('/summary.json',{movie:w.close().path})
 `,
  )
  expect(saved.failure).toBeUndefined()
  expect(saved).not.toHaveProperty('changes')
  await invoke(page, 'end')
  await page.reload()
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
  const reopened = await run(
    page,
    `
 const {movie}=JSON.parse(fs.readText('/summary.json').content)
 const frames=[15,45,75].map(at=>media.readVisual(movie,at))
 const mean=f=>np.mean(np.asarray(cv.cvtColor(f,cv.COLOR_RGBA2GRAY)))
 outputText(frames.map(mean),['png','jpg','webp'].map(ext=>mean(media.readVisual('/still.'+ext))))
 outputImage("采样",cv.hconcat(frames))
 const t=timeline.tracks({type:'video'})[0]
 const r=timeline.insert(movie,{trackId:t.id,start:0})
 outputText(r.start,r.stop)
 `,
  )
  expect(reopened.failure).toBeUndefined()
  const means = printed(reopened)
    .split(' ')
    .map((value) => JSON.parse(value))
  expect(means).toEqual(
    [
      [40, 120, 210],
      [40, 40, 40],
    ].map((row) => row.map((v) => expect.closeTo(v, -1))),
  )
  expect(reopened.shown.slice(1)).toMatchObject([
    { type: 'image', attachmentIndex: 0 },
    { text: '0 90\n' },
  ])
  expect(await invoke(page, 'previews')).toEqual([{ width: 192, height: 48, description: '采样' }])
})

test('reports a nested file stack and re-reads the repaired file with explicit inputs', async ({
  page,
}) => {
  const script = `const fn={}
fn.score=(row,cfg)=>{
  const score=row.a*cfg.weight
  debug.assert(Number.isFinite(score),"missing score")
  return score
}
fn.run=(row,cfg)=>fn.score(row,cfg)
const scores=options.rows.map(row=>fn.run(row,options))
outputText(debug.inspect(scores));outputText(debug.memory())`
  const save = (script: string) =>
    run(page, 'fs.writeText("/analysis.js",options.script)', { options: { script } })
  const evaluate = () =>
    run(page, '/analysis.js', {
      mode: 'file',
      options: { weight: 2, rows: [{ area: 4 }, { area: 10 }] },
    })
  await save(script)
  const result = await evaluate()
  expect(result).toMatchObject({
    scriptPath: '/analysis.js',
    failure: { tool: 'debug.assert', line: 4 },
    subcalls: { succeeded: 0, failed: 0 },
  })
  expect(result.failure?.frames?.slice(0, 2)).toMatchObject([
    { file: '/analysis.js', line: 4, functionName: 'fn.score' },
    { file: '/analysis.js', line: 7, functionName: 'fn.run' },
  ])
  expect(result.failure?.frames?.at(-1)).toMatchObject({ file: '/analysis.js', line: 8 })
  await save(script.replace('row.a*', 'row.area*'))
  const fixed = await evaluate()
  expect(fixed.revision).not.toBe(result.revision)
  expect(JSON.parse(printed(fixed))).toMatchObject({ type: 'Array', length: 2, sample: [8, 20] })
  expect(JSON.parse(printed(fixed, 1))).toMatchObject({
    arrays: 0,
    images: 0,
    mediaBytes: 0,
    jsBytes: expect.any(Number),
  })
  expect(fixed).toMatchObject({
    subcalls: { succeeded: 0, failed: 0 },
  })
})

test('subject tracking accepts an imported MP4 without timeline clips, validates source coordinates and writes nothing', async ({
  page,
}) => {
  await invoke(page, 'importVideo', 'track-30.mp4')
  const result = await run(
    page,
    `
    const path = "/track-30.mp4"
    const img = media.readVisual(path, 6)
    for (const f of [
      () => ai.selectSubject(img,{points:[{x:64,y:12}]}),
      () => ai.selectSubject(img,{points:[{x:10,y:10,label:0}]}),
      () => ai.trackSubject(path,{box:[20,12,10,10],frame:7,start:5,stop:7}),
      () => ai.trackSubject(path,{box:[20,12,10,10],frame:7,stopBelow:1.1}),
      () => ai.trackSubject(path,{box:[50,12,15,10],frame:0})
    ]) try { f() } catch(e) { outputText(e.code) }
    const samples=ai.trackSubject(path,{frame:6,box:[20,12,10,10],start:6,stop:7})
    outputText(Array.isArray(samples),samples[0].frame,samples[0].score,samples[0].box)
    outputText(timeline.clips().length)
  `,
  )
  expect(result.failure).toBeUndefined()
  expect(result).not.toHaveProperty('changes')
  expect(result.shown.map((_, i) => printed(result, i))).toEqual([
    'invalid_range',
    'invalid_arguments',
    'invalid_range',
    'invalid_range',
    'invalid_range',
    'true 6 1 [20,12,10,10]',
    '0',
  ])
})

test('local SAM2 selection and TGTrack return ordered samples across both sweeps', async ({
  page,
}) => {
  test.skip(
    !existsSync('.model-assets/models/tgtrack-s224') ||
      !existsSync('.model-assets/models/sam2.1-hiera-tiny-encoder') ||
      !existsSync('.model-assets/models/sam2.1-hiera-tiny-decoder'),
    'local models required',
  )
  test.setTimeout(150000)
  await invoke(page, 'importVideo')
  const fixture = await run(
    page,
    `
    const writer = fs.createVideo("/moving.webm", {width:64,height:48,fps:30})
    const background = media.readVisual("/red.webm", 0)
    for (let i=0;i<13;i++) {
      const x = 8 + i*2
      writer.write(cv.rectangle(background, {x,y:14}, {x:x+24,y:34}, [0,255,0,255], -1))
    }
    writer.close()
  `,
  )
  expect(fixture.failure).toBeUndefined()
  const result = await run(
    page,
    `
    const path = "/moving.webm"
    const img = media.readVisual(path, 6)
    const {box,mask,score} = ai.selectSubject(img, {points:[{x:32,y:24}]})
    debug.assert(mask.width===64 && mask.height===48 && Number.isFinite(score))
    cv.release(mask)
    if (!box || box[2] < 10 || box[3] < 10) throw Error("missing selected box")
    const rows = ai.trackSubject(path, {frame:6,box,start:4,stop:9})
    outputText(rows.map(r=>r.frame),rows[2].score,JSON.stringify(box)===JSON.stringify(rows[2].box))
    outputText(rows.every(r=>r.box.length===4 && Number.isFinite(r.score)))
    outputText(img.width)
    outputText(rows.map(r=>r.box[0]+r.box[2]/2))
    const span = {frame:6,box,start:2,stop:11}
    const full = ai.trackSubject(path,{...span,stopBelow:0})
    const stopped = ai.trackSubject(path,{...span,stopBelow:1})
    outputText(full.map(r=>r.frame),stopped.map(r=>r.frame))
    outputText(help('ai.trackSubject').includes('stopBelow'))
  `,
  )
  expect(result.failure).toBeUndefined()
  expect(result).not.toHaveProperty('changes')
  const centers = JSON.parse(printed(result, 3))
  expect(centers[0]).toBeLessThan(centers[2])
  expect(centers[4]).toBeGreaterThan(centers[2])
  expect(printed(result, 4)).toBe('[2,3,4,5,6,7,8,9,10] [3,4,5,6,7,8,9]')
  expect(printed(result, 5)).toBe('true')
  expect(result.shown.slice(0, 3).map((_, i) => printed(result, i))).toEqual([
    '[4,5,6,7,8] 1 true',
    'true',
    '64',
  ])
})

test('reopens lossless Gray8 as exact Mat bytes and samples Y in an effect texture', async ({
  page,
}) => {
  const pixels = `const pixels = i => Array.from({ length: 64 }, (_, y) =>
    Array.from({ length: 64 }, (_, x) => (64 * y + x + 37 * i) % 256))`
  const written = await run(
    page,
    `
    ${pixels}
    const w = fs.createVideo('/gray.webm', {
      width:64, height:64, fps:30, pixelFormat:'gray8'
    })
    for(let i=0;i<3;i++){
      const a=np.array(pixels(i),'uint8')
      const mat=cv.asMat(a)
      w.write(mat)
      cv.release(mat)
      np.release(a)
    }
    outputText(w.close())
    w.abort()
  `,
  )
  expect(written.failure).toBeUndefined()
  expect(written).not.toHaveProperty('changes')
  expect(JSON.parse(printed(written))).toMatchObject({
    path: '/gray.webm',
    format: 'media.webm',
    family: 'media',
  })
  await invoke(page, 'end')
  await page.reload()
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
  const read = await run(
    page,
    `
    ${pixels}
    for(let i=0;i<3;i++){
      const mat=media.readVisual('/gray.webm',i,{pixelFormat:'gray8'})
      const a=np.asarray(mat)
      debug.assert(debug.inspect(mat).type==='Mat' && JSON.stringify(np.tolist(a))===JSON.stringify(pixels(i)), 'gray frame '+i)
      np.release(a)
      cv.release(mat)
    }
    const free=debug.memory().mediaBytes
    const rgba=media.readVisual('/gray.webm',1)
    outputText(free,debug.inspect(rgba).type)
    const invalid=fs.createVideo('/invalid.webm',{width:64,height:64,fps:30,pixelFormat:'gray8'})
    for(const op of [()=>invalid.write(rgba),()=>invalid.close()])try{op()}catch(e){outputText(e.code)}
    cv.release(rgba)
    try{media.readVisual('/gray.webm',3,{pixelFormat:'gray8'})}catch(e){outputText(e.code)}
  `,
  )
  expect(await invoke(page, 'writerFrames', '/gray.webm')).toEqual({ gray: true, frames: 3 })
  expect(read.failure).toBeUndefined()
  expect(read).not.toHaveProperty('changes')
  expect(read.shown.map((_, i) => printed(read, i))).toEqual([
    '0 Frame',
    'invalid_content_type',
    'invalid_handle',
    'time_out_of_range',
  ])
  expect(await invoke(page, 'stagingFiles')).toEqual([])
  // 直接采样四个亮度边界，避免画布缩放对测试值做插值。
  const effect = await run(
    page,
    `
    project.update(project.get(),{canvas:{width:480,height:270}})
    const v=timeline.insert('/gray.webm',{trackId:timeline.tracks({type:'video'})[0].id,start:0})
    fs.mkdir('/fx',{type:'custom-effect'})
    const config=JSON.parse(fs.readText('/fx/config.json').content)
    config.params={mask:{type:'texture'}}
    fs.write('/fx/config.json',config)
    fs.writeText('/fx/main.js',fs.readText('/fx/main.js').content.replace('MAIN_INPUT','mask'))
    fs.writeText('/fx/shaders/effect.frag',options.fragment)
    const fx=timeline.insert('/fx',{trackId:timeline.addTrack('effect').id,start:0,duration:3})
    clip.update(clip.get(fx.id),{'effect.mask':v.id})
    const compiled=effects.compile('/fx')
    debug.assert(compiled.compiledItemCount===1 && !compiled.failures.length,JSON.stringify(compiled))
    for(let i=0;i<3;i++){
      const a=np.asarray(media.readVisual(media.TIMELINE,i))
      outputText(np.tolist(np.slice(a,'20','60:480:120','0')))
    }
  `,
    {
      options: {
        fragment: `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_input;
out vec4 outColor;
void main(){
  int i = int(v_uv.x*4.0);
  int p = i==0 ? 0 : i==1 ? 16 : i==2 ? 235 : 255;
  float y = texelFetch(u_input,ivec2(p%64,63-p/64),0).r;
  outColor=vec4(y,y,y,1.);
}`,
      },
    },
  )
  expect(effect.failure).toBeUndefined()
  for (let i = 0; i < 3; i++)
    expect(JSON.parse(printed(effect, i))).toEqual([0, 16, 235, 255].map((v) => (v + i * 37) % 256))
})

test('retries a transient VP9 capability failure in a fresh Worker without reloading the page', async ({
  page,
}) => {
  await page.evaluate(() => {
    const supported = VideoEncoder.isConfigSupported.bind(VideoEncoder)
    let ready = false
    window.addEventListener(
      'encoder-ready',
      () => {
        ready = true
      },
      { once: true },
    )
    VideoEncoder.isConfigSupported = async (config) => {
      if (!ready && config.codec.startsWith('vp09')) {
        throw new DOMException('encoder busy', 'OperationError')
      }
      return supported(config)
    }
  })
  const check = 'outputText(help("fs").includes("fs.createVideo"))'
  const first = await run(page, check)
  expect(printed(first)).toBe('false')
  await page.evaluate(() => window.dispatchEvent(new Event('encoder-ready')))
  const retry = await run(page, check)
  expect(retry.failure).toBeUndefined()
  expect(printed(retry)).toBe('true')
  const create = await run(
    page,
    'fs.createVideo("/retry.webm",{width:64,height:48,fps:30}).abort()',
  )
  expect(create.failure).toBeUndefined()
})

test('hides video writing without VP9, rejects unsupported sizes and never falls back from lossless', async ({
  page,
}) => {
  await page.evaluate(() => {
    const supported = VideoEncoder.isConfigSupported.bind(VideoEncoder)
    VideoEncoder.isConfigSupported = async (config) =>
      config.codec.startsWith('vp09') ? { supported: false, config } : supported(config)
  })
  const hidden = await run(
    page,
    `
    outputText(help('fs').includes('fs.createVideo'))
    for(const key of ['fs.createVideo','VideoWriter.close'])try{help(key)}catch(e){outputText(e.code)}
  `,
  )
  expect(hidden.shown).toMatchObject(
    ['false', 'unavailable', 'unavailable'].map((text) => ({ text: text + '\n' })),
  )
  await page.reload()
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
  await page.evaluate(() => {
    const supported = VideoEncoder.isConfigSupported.bind(VideoEncoder)
    VideoEncoder.isConfigSupported = async (config) =>
      config.width === 94 ? { supported: false, config } : supported(config)
    // 让编解码器真实往返，但自测读回的首个字节错误。
    const copy = VideoFrame.prototype.copyTo
    VideoFrame.prototype.copyTo = async function (dest, opts) {
      const layout = await copy.call(this, dest, opts)
      if (dest instanceof Uint8Array) dest[layout[0]!.offset] = 17
      return layout
    }
  })
  const failed = await run(
    page,
    `
    const cfg={width:64,height:48,fps:30}
    for(const opt of [
      {width:94},{pixelFormat:'gray8'},{pixelFormat:'rgba8'},
      {pixelFormat:'gray8',lossless:true},{codec:'vp9'},{format:'webm'}
    ]){
      try{fs.createVideo('/bad.webm',{...cfg,...opt})}catch(e){outputText(e.code)}
    }
    try{fs.createVideo('/bad.mp4',cfg)}catch(e){outputText(e.code)}
    for(const src of [media.TIMELINE,{attachmentId:'test'}]){
      try{media.readVisual(src,0,{pixelFormat:'gray8'})}catch(e){outputText(e.code)}
    }
    fs.createVideo('/ok.webm',cfg).abort()
  `,
  )
  expect(failed.failure).toBeUndefined()
  expect(failed).not.toHaveProperty('changes')
  expect(failed.shown.map((_, i) => printed(failed, i))).toEqual([
    'unavailable',
    'unavailable',
    'invalid_arguments',
    'invalid_arguments',
    'invalid_arguments',
    'invalid_arguments',
    'unsupported_extension',
    'invalid_arguments',
    'invalid_arguments',
  ])
  expect(await invoke(page, 'stagingFiles')).toEqual([])
})

// Keep real decoding, QuickJS, Mat accounting and writer paths. Only replace model outputs.
async function controlledMasks(page: Page) {
  const control = await page.evaluateHandle(() => {
    const calls: string[] = []
    const states = new Set<Worker>()
    const Native = window.Worker
    window.Worker = class extends Native {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        if (!/segmentation\/(inference|stream)\.worker/.test(String(url))) return
        states.add(this)
        this.addEventListener('message', ({ data }) => {
          if (data.event?.call) calls.push(data.event.call)
        })
      }
      terminate() {
        states.delete(this)
        super.terminate()
      }
    }
    return { calls, states, fail: false, stall: false }
  })
  await page.route(/\/segmentation\/model\.ts(?:\?.*)?$/, async (route) => {
    const { fail, stall } = await control.evaluate(({ fail, stall }) => ({ fail, stall }))
    await route.fulfill({
      contentType: 'text/javascript',
      body: `
        import {reportProgress} from '/src/core/agent/ptc/ai/runtime/serve.ts'
        let next=0
        export async function inferMask(job){
          const { task }=job
          if ((task==='anchor'||task==='propagate') &&
            (job.image.width!==1024 || job.image.height!==1024)) throw Error('wrong grid')
          const n=task==='select'||task==='anchor'?0:next
          next=job.last?1:n+1
          const detail=task==='select'?job.points.map(p=>p.label).join(''):
            task==='anchor'?'anchor':job.last?'last':''
          const call=[job.model,n,detail].join('/')
          reportProgress({stage:'ready',part:'test',call})
          job.image.close?.()
          if(${stall})return new Promise(()=>{})
          if(${fail})throw Error('failed')
          const alpha=new Uint8Array(job.width*job.height)
          if(job.task==='portrait')alpha.fill(75+n)
          else if(job.prior)alpha.set(job.prior)
          else alpha[n]=255
          return {alpha,score:0.8}
        }
      `,
    })
  })
  return control
}

test('runs the segmentation skill preview example and releases every mask', async ({ page }) => {
  await invoke(page, 'prepareClip', true)
  await controlledMasks(page)
  const doc = await run(
    page,
    "outputText(fs.readText('/__internal__/skills/segmentation/SKILL.md').content)",
  )
  const sample = printed(doc).match(/```js\n([\s\S]+?)\n```/)
  expect(sample).not.toBeNull()
  const result = await run(page, sample![1]! + '\noutputText(debug.memory().mediaBytes)', {
    options: { path: '/cuts.webm', start: 60, stop: 65, frame: 62, box: [1, 1, 10, 10] },
  })
  expect(result.failure).toBeUndefined()
  expect(result).not.toHaveProperty('changes')
  expect(printed(result, result.shown.length - 1)).toBe('0')
  expect(await invoke(page, 'previews')).toMatchObject(
    [60, 62, 64].map((i) => ({ description: '源帧 ' + i })),
  )
})

test('streams ordered Gray8 masks without an encoder, resets recurrent state and cleans up', async ({
  page,
}) => {
  await invoke(page, 'prepareClip', true)
  const control = await controlledMasks(page)
  await page.evaluate(() => Object.defineProperty(window, 'VideoEncoder', { value: undefined }))
  const result = await run(
    page,
    `
    const path='/cuts.webm', start=60, stop=65, frame=62
    const before=JSON.stringify([fs.glob('**/*'),fs.stat(path),timeline.clips()])
    const img=media.readVisual(path,frame)
    const selection=ai.selectSubject(img,{box:[1,1,10,10],points:[{x:3,y:4,label:0}]})
    debug.assert(selection.score===0.8 && selection.box===null)
    const precise=ai.selectSubject(img,{quality:'precise',points:[{x:4,y:6}]})
    cv.release(precise.mask)
    cv.release(img)
    function sample(mask) {
      const a=np.asarray(mask)
      const part=np.slice(a,'0','0:3')
      try{return np.tolist(part)}finally{np.release(part);np.release(a)}
    }
    const masks=ai.segmentSubject(path,{start,stop,frame,mask:selection.mask,quality:'precise'})
    debug.assert(masks.width===96 && masks.height===64 && masks.start===start && masks.stop===stop)
    const rows=[]
    for (const row of masks) {
      rows.push([row.frame,...sample(row.mask)])
      cv.release(row.mask)
      debug.assert(debug.memory().images===1)
    }
    outputText(rows)
    outputText(sample(selection.mask))
    for (const frame of [start,stop-1]) {
      for(const {mask} of ai.segmentSubject(path,{start,stop,frame,mask:selection.mask})) {
        cv.release(mask)
        break
      }
    }
    cv.release(selection.mask)
    for(const end of [63,61]) {
      const values=[]
      for(const {mask} of ai.segmentPortrait(path,{start,stop:end})) {
        values.push(sample(mask)[0])
        cv.release(mask)
      }
      outputText(values)
    }
    debug.assert(before===JSON.stringify([fs.glob('**/*'),fs.stat(path),timeline.clips()]))
    outputText(debug.memory().mediaBytes)
  `,
  )
  expect(result.failure).toBeUndefined()
  expect(result).not.toHaveProperty('changes')
  expect(JSON.parse(printed(result))).toEqual([
    [60, 0, 0, 255],
    [61, 0, 255, 0],
    [62, 255, 0, 0],
    [63, 0, 255, 0],
    [64, 0, 0, 255],
  ])
  expect([1, 2, 3, 4].map((i) => printed(result, i))).toEqual([
    '[255,0,0]',
    '[75,76,77]',
    '[75]',
    '0',
  ])
  expect(await control.evaluate((c) => c.calls)).toEqual([
    'sam2.1-hiera-tiny/0/230',
    'sam2.1-bplus/0/1',
    'sam2.1-bplus/0/anchor',
    'sam2.1-bplus/1/',
    'sam2.1-bplus/2/last',
    'sam2.1-bplus/1/',
    'sam2.1-bplus/2/last',
    'edgetam/0/anchor',
    'edgetam/0/anchor',
    'edgetam/1/',
    'edgetam/2/',
    'edgetam/3/',
    'edgetam/4/last',
    'rvm-mobilenetv3/0/',
    'rvm-mobilenetv3/1/',
    'rvm-mobilenetv3/2/',
    'rvm-mobilenetv3/0/',
  ])
  expect(await control.evaluate((c) => c.states.size)).toBe(0)
})

test('composites a portrait stream through ordinary source and mask slots', async ({ page }) => {
  await invoke(page, 'importVideo')
  await controlledMasks(page)
  const result = await run(
    page,
    `
    project.update(project.get(),{canvas:{width:480,height:270}})
    const stream=ai.segmentPortrait('/red.webm',{start:3,stop:6})
    const writer=fs.createVideo('/portrait.webm',{
      width:stream.width,height:stream.height,fps:30,pixelFormat:'gray8'
    })
    for(const {mask} of stream){
      try { writer.write(mask) } finally { cv.release(mask) }
    }
    writer.close()
    const source=timeline.insert('/red.webm',{
      trackId:timeline.tracks({type:'video'})[0].id,start:0,sourceStart:3,sourceStop:6
    })
    function sampleCenter(i) {
      const a=np.asarray(media.readVisual(media.TIMELINE,i))
      outputText(np.tolist(np.slice(a,'135','240','0:3')))
    }
    sampleCenter(0)
    const mask=timeline.insert('/portrait.webm',{trackId:timeline.addTrack('video').id,start:0})
    fs.mkdir('/fx',{type:'custom-effect'})
    const config=JSON.parse(fs.readText('/fx/config.json').content)
    config.params={source:{type:'texture'},mask:{type:'texture'}}
    fs.write('/fx/config.json',config)
    const main=fs.readText('/fx/main.js').content.replace('MAIN_INPUT','source')
      .replace('u_input: mainInput', "u_input: mainInput, u_mask: rg.externalTexture('mask')")
    fs.writeText('/fx/main.js',main)
    fs.writeText('/fx/shaders/effect.frag',options.fragment)
    const fx=timeline.insert('/fx',{trackId:timeline.addTrack('effect').id,start:0,duration:3})
    clip.update(clip.get(fx.id),{'effect.source':source.id,'effect.mask':mask.id})
    const compiled=effects.compile('/fx')
    debug.assert(compiled.compiledItemCount===1 && !compiled.failures.length,JSON.stringify(compiled))
    for(let i=0;i<3;i++) sampleCenter(i)
  `,
    {
      options: {
        fragment: `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_input;
uniform sampler2D u_mask;
out vec4 outColor;
void main(){
  outColor=mix(vec4(0.,0.,1.,1.),texture(u_input,v_uv),texture(u_mask,v_uv).r);
}`,
      },
    },
  )
  expect(result.failure).toBeUndefined()
  // Compare against the browser's decoded red, including its YUV color conversion.
  const source: number[] = JSON.parse(printed(result))
  expect(source[0]).toBeGreaterThan(240)
  const blue = [0, 0, 255]
  for (let i = 0; i < 3; i++) {
    const pixel: number[] = JSON.parse(printed(result, i + 1))
    const weight = (75 + i) / 255
    for (const [channel, background] of blue.entries()) {
      const expected = background * (1 - weight) + source[channel] * weight
      expect(Math.abs(pixel[channel] - expected)).toBeLessThanOrEqual(1)
    }
  }
})

test('writes both mask streams losslessly and rejects invalid prompts, masks and ranges', async ({
  page,
}) => {
  await invoke(page, 'importVideo')
  const control = await controlledMasks(page)
  const result = await run(
    page,
    `
    const path='/red.webm', start=3, stop=6, frame=4
    const full=media.readVisual(path,4)
    const pixels=np.full([48,64],255,'uint8'),seed=cv.asMat(pixels)
    np.release(pixels)
    const array=np.zeros([48,64],'uint8'),empty=cv.asMat(array)
    for(const opts of [
      {frame},{frame,mask:empty},{frame,mask:full},{frame,mask:seed,box:[1,1,3,3]},
      {frame,points:[{x:1,y:1}]},{frame,box:[1,1,3,3]},{frame,mask:seed,points:[{x:1,y:1}]},
      {frame:6,start,stop,mask:seed},{frame,mask:seed,quality:'bad'}, {frame,mask:{width:64,height:48}}
    ]) {
      let failed=false
      try{ai.segmentSubject(path,opts)}catch(e){failed=true}
      debug.assert(failed)
    }
    cv.release(full);cv.release(empty);np.release(array)
    for(const stream of [ai.segmentPortrait(path,{start,stop,model:'rvm-resnet50'}),
      ai.segmentSubject(path,{start,stop,frame,quality:'precise',mask:seed})]){
      const out='/mask'+timeline.clips().length+'-'+fs.glob('**/*').entries.length+'.webm'
      const writer=fs.createVideo(out,{width:stream.width,height:stream.height,fps:30,pixelFormat:'gray8'})
      const expected=[]
      const read=m=>{const a=np.asarray(m);try{return JSON.stringify(np.tolist(a))}finally{np.release(a)}}
      for(const {mask} of stream){
        expected.push(read(mask));writer.write(mask);cv.release(mask)
      }
      writer.close()
      for(let i=0;i<3;i++){
        const m=media.readVisual(out,i,{pixelFormat:'gray8'})
        debug.assert(read(m)===expected[i])
        cv.release(m)
      }
    }
    cv.release(seed)
    outputText(debug.memory().mediaBytes)
  `,
  )
  expect(result.failure).toBeUndefined()
  expect(printed(result)).toBe('0')
  expect(result).not.toHaveProperty('changes')
  expect(await control.evaluate((c) => c.states.size)).toBe(0)
  await control.evaluate((c) => {
    c.fail = true
  })
  const script = 'for(const {mask} of ai.segmentPortrait("/red.webm")) cv.release(mask)'
  expect((await run(page, script)).failure?.code).toBe('analysis_failed')
  expect(await control.evaluate((c) => c.states.size)).toBe(0)
  await control.evaluate((c) => {
    c.stall = true
  })
  expect(
    await run(page, 'const stream=ai.segmentPortrait("/red.webm");stream.next()', {
      timeoutMs: 1500,
    }),
  ).toMatchObject({ failure: { code: 'timeout' } })
  expect(await run(page, 'outputText(typeof stream)')).toMatchObject({
    shown: [{ text: 'undefined\n' }],
  })
  expect(await control.evaluate((c) => c.states.size)).toBe(0)
})

test('MediaPipe runs all six tasks on local frames and sampled video inside PTC', async ({
  page,
}) => {
  test.skip(!existsSync('.model-assets/models/mp-holistic'), 'run npm run assets:prepare first')
  test.setTimeout(180000)
  const external: string[] = []
  const headers: string[] = []
  await page.context().route(
    (url) => url.origin !== new URL(page.url()).origin && /^https?:/.test(url.protocol),
    async (route) => {
      external.push(route.request().url())
      await route.abort()
    },
  )
  page.on('response', (response) => {
    if (response.url().includes('mediapipe.worker.ts?worker_file'))
      headers.push(response.headers()['content-security-policy'] ?? '')
  })
  await invoke(page, 'importVideo', 'track-30.mp4')
  const result = await run(
    page,
    `
    const path='/track-30.mp4', sourceFrame=media.readVisual(path,2)
    for (const name of ['detectFaces','detectObjects','faceLandmarks','poseLandmarks','handLandmarks','holisticLandmarks']) {
      const opts=name==='detectObjects'?{categories:['person']}:{}
      const still=ai[name](sourceFrame,opts)
      const stream=ai[name](path,{...opts,start:2,stop:12,step:4})
      const rows=[]
      for (const {frame,items} of stream) {
        debug.assert(Array.isArray(items))
        rows.push(frame)
      }
      outputText(name,Array.isArray(still),stream.width,stream.height,stream.step,rows)
    }
    cv.release(sourceFrame)
  `,
    { timeoutMs: 150000 },
  )
  expect(result.failure).toBeUndefined()
  expect(result).not.toHaveProperty('changes')
  expect(result.shown.map((_, i) => printed(result, i))).toEqual(
    [
      'detectFaces',
      'detectObjects',
      'faceLandmarks',
      'poseLandmarks',
      'handLandmarks',
      'holisticLandmarks',
    ].map((name) => name + ' true 64 48 4 [2,6,10]'),
  )
  expect(headers.length).toBeGreaterThanOrEqual(12)
  expect(new Set(headers)).toEqual(new Set(["connect-src 'self' blob:"]))
  expect(external).toEqual([])
  const started = headers.length
  const repeated = await run(
    page,
    `
    const path = '/track-30.mp4'
    const rows = ai.detectFaces(path,{start:2,stop:12,step:4})
    fs.mkdir('/moved')
    fs.move(path, '/moved/renamed.mp4')
    outputText([...rows].map(row=>row.frame))
    try { ai.detectFaces(path) } catch(e) { outputText(e.code) }
  `,
  )
  expect(repeated.failure).toBeUndefined()
  expect(printed(repeated)).toBe('[2,6,10]')
  expect(printed(repeated, 1)).toBe('path_not_found')
  expect(headers).toHaveLength(started + 1)
})

test('rolls back only untouched project fields and preserves a completed save', async ({
  page,
}) => {
  for (const phase of ['queued', 'failed', 'edited', 'saved']) {
    const result = await invoke(page, 'cancelProjectSave', phase)
    const expected = phase === 'saved' ? { name: 'change', description: 'script' } : result.before
    expect(result, phase).toMatchObject({
      hit: true,
      code: 'cancelled',
      disk: expected,
      memory: phase === 'edited' ? { ...expected, name: 'user edit' } : expected,
    })
  }
  await page.reload()
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
  const result = await run(page, 'outputText(project.get().name, project.get().description)')
  expect(printed(result)).toBe('change script')
})
for (const operation of ['split', 'track', 'remove']) {
  test('keeps one undoable edit when stopped during ' + operation, async ({ page }) => {
    const result = await invoke(page, 'stopTimelineEdit', operation)
    expect(result.code).toBe('cancelled')
    expect(result.delta).toBe(1)
    expect(result.after.ids).toHaveLength(operation === 'split' ? 2 : operation === 'track' ? 0 : 1)
    expect(result.after.track).toBe(operation !== 'track')
    expect(result.undo).toEqual(result.before)
    expect(result.redo).toEqual(result.after)
  })
}

test('stops local TransNetV2 after model readiness and completes a fresh detection', async ({
  page,
}) => {
  test.skip(!existsSync('.model-assets/models/transnetv2'), 'local TransNetV2 model required')
  test.setTimeout(150000)
  // Worker 默认按模型清单走远端地址。验收只提供本机已校验的模型分片与 ORT 运行时。
  await page
    .context()
    .route(/\/(models\/transnetv2|wasm\/onnxruntime)\/sha256-[a-f0-9]+\/[\w.-]+$/, (route) => {
      const path = new URL(route.request().url()).pathname
      if (!/^\/(models\/transnetv2|wasm\/onnxruntime)\//.test(path)) return route.continue()
      return route.fulfill({
        path: '.model-assets' + path,
        headers: { 'access-control-allow-origin': '*' },
      })
    })
  expect(await invoke(page, 'interruptSceneDetection')).toEqual({
    afterStop: { code: 'cancelled', completed: 0, terminated: 1 },
    completed: 1,
    terminated: 2,
    loads: 2,
    extraProgressFields: 0,
    retried: true,
  })
})

test('measures cold and warm PTC runs, actual VM initialization and permission changes', async ({
  page,
  browser,
}) => {
  test.setTimeout(300000)
  const init = { vm: 0, bindings: 0, help: 0 }
  page.on('console', (message) => {
    const key = message.text().replace(/^ptc-test:/, '')
    if (message.text().startsWith('ptc-test:') && Object.hasOwn(init, key))
      init[key as keyof typeof init]++
  })
  // 在 Vite 向真实 Worker 提供的模块中统计调用，不把探针带到生产代码。
  await page.route(/\/ptc\/(worker\/vm|sdk\/help)\.ts(\?.*)?$/, async (route) => {
    const response = await route.fetch()
    const source = (await response.text())
      .replace(/(function createVm\([^)]*\)\s*\{)/, '$1 console.debug("ptc-test:vm");')
      .replace(/(const detach = Scope.withScope)/, 'console.debug("ptc-test:bindings"); $1')
      .replace(/(function sdkHelp\([^)]*\)\s*\{)/, '$1 console.debug("ptc-test:help");')
    await route.fulfill({ response, body: source })
  })
  const data = await page.evaluate(async () => {
    const path = '/test/browser/ptcBenchmark.ts'
    return (await import(/* @vite-ignore */ path)).measure()
  })
  console.log('PTC benchmark', JSON.stringify({ browser: browser.version(), init, ...data }))
  expect(data.initialized).toMatchObject({
    worker: 23,
    terminated: 23,
    snapshots: 23,
    contexts: 23,
    results: 23,
    workspaces: 23,
    resources: 23,
    residual: 0,
    subcalls: 0,
    images: { 'image/png': 1, 'image/jpeg': 1, 'image/webp': 1 },
  })
  expect(data.initialized.vp9).toBe(1)
  expect(data.pure.delta).toEqual({
    contexts: 20,
    workspaces: 20,
    results: 20,
    resources: 20,
    subcalls: 0,
  })
  expect(data.pure.media).toEqual([0, 0, 0, 0])
  expect(data.tracks.delta.subcalls).toBe(20)
  expect(data.files.delta.subcalls).toBe(40)
  expect(data.image.delta.subcalls).toBe(0)
  expect(data.permissions.delta.subcalls).toBe(10)
  // 冷启动、七组各两次预热与二十次采样、写入文件、最后一次隔离检查。
  const executions = 1 + 7 * (2 + 20) + 1 + 1
  expect(data.counts).toMatchObject({
    worker: executions,
    terminated: executions,
    snapshots: executions,
    residual: 0,
    images: data.initialized.images,
    vp9: data.initialized.vp9,
  })
  // 仅帮助和变更权限两组，以及最后一次隔离检查会请求帮助。
  expect(init).toEqual({ vm: executions, bindings: executions, help: 2 * (2 + 20) + 1 })
})

test('releases each offscreen WebGL context without evicting the preview', async ({ page }) => {
  await invoke(page, 'importVideo')
  const preview = page.locator('canvas.bunny-canvas')
  const lost = (canvas: HTMLCanvasElement) => canvas.getContext('webgl2')?.isContextLost()
  expect(await preview.evaluate(lost)).toBe(false)
  const output = await run(
    page,
    `
    project.update(project.get(),{canvas:{width:320,height:240}})
    timeline.insert('/red.webm',{trackId:timeline.tracks({type:'video'})[0].id,start:0})
    for(let i=0;i<32;i++) cv.release(media.readVisual(media.TIMELINE,0))
    outputText('done')
  `,
    { timeoutMs: 30000 },
  )
  expect(output.failure).toBeUndefined()
  expect(printed(output)).toBe('done')
  expect(await preview.evaluate(lost)).toBe(false)
})

test('closes a probed bitmap on cancellation before the importer takes ownership', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const path = '/test/browser/ptcHarness.ts'
    const harness = await import(/* @vite-ignore */ path)
    const controller = new AbortController()
    const gate = Promise.withResolvers<void>(),
      entered = Promise.withResolvers<void>()
    let bitmap: ImageBitmap | undefined
    const create = window.createImageBitmap,
      estimate = navigator.storage.estimate
    try {
      window.createImageBitmap = new Proxy(create, {
        async apply(target, receiver, args) {
          const decoded = await Reflect.apply(target, receiver, args)
          if (args[0]?.name === 'cancel.png') bitmap = decoded
          return decoded
        },
      })
      navigator.storage.estimate = async function () {
        if (bitmap) {
          entered.resolve()
          await gate.promise
        }
        return estimate.call(this)
      }
      const task = harness.run(
        { script: 'fs.write("/cancel.png",cv.asMat(np.ones([64,96,4],"uint8")))' },
        controller.signal,
      )
      await Promise.race([
        entered.promise,
        task.then(() => {
          throw Error('storage check was skipped')
        }),
      ])
      controller.abort()
      const output = await task
      return { failure: output.failure?.code, width: bitmap?.width }
    } finally {
      gate.resolve()
      window.createImageBitmap = create
      navigator.storage.estimate = estimate
    }
  })
  expect(result).toEqual({ failure: 'cancelled', width: 0 })
  expect(printed(await run(page, 'outputText(fs.glob("*.png").entries)'))).toBe('[]')
})

test('interrupts a pending offscreen font download and immediately accepts another script', async ({
  page,
}) => {
  const setup = await run(
    page,
    `project.update(project.get(),{canvas:{width:320,height:240}})
    fs.mkdir('/fonttest',{type:'custom-effect'})
    fs.writeText('/fonttest/main.js',fs.readText('/fonttest/main.js').content.replace('function setup() {','function setup() { rg.font("ui", {family:"Noto Sans SC"});'))
    timeline.insert('/fonttest',{trackId:timeline.addTrack('effect').id,start:0,duration:3})
    effects.compile('/fonttest')`,
  )
  expect(setup.failure).toBeUndefined()
  const result = await page.evaluate(async () => {
    const path = '/test/browser/ptcHarness.ts'
    const harness = await import(/* @vite-ignore */ path)
    const gate = Promise.withResolvers<void>(),
      entered = Promise.withResolvers<AbortSignal | undefined>()
    const original = window.fetch
    const renderer = harness.TimelineWebGLRenderer.prototype
    const compile = renderer.compileCustomEffects
    const controller = new AbortController()
    let offscreen = false
    renderer.compileCustomEffects = async function (...args: unknown[]) {
      offscreen = true
      try {
        return await compile.apply(this, args)
      } finally {
        offscreen = false
      }
    }
    window.fetch = async function (url, options) {
      if (offscreen && String(url).includes('NotoSansSC-Regular.otf')) {
        entered.resolve(options?.signal ?? undefined)
        await gate.promise
      }
      return original.call(window, url, options)
    }
    try {
      const task = harness.run({ script: 'media.readVisual(media.TIMELINE,0)' }, controller.signal)
      const signal = await Promise.race([
        entered.promise,
        task.then(() => {
          throw Error('font download was skipped')
        }),
      ])
      controller.abort()
      const output = await task
      return {
        aborted: signal?.aborted,
        failure: output.failure?.code,
      }
    } finally {
      gate.resolve()
      window.fetch = original
      renderer.compileCustomEffects = compile
    }
  })
  expect(result).toEqual({ aborted: true, failure: 'cancelled' })
  expect(printed(await run(page, 'outputText("ok")'))).toBe('ok')
})

test('cancels a stalled Gray8 probe and only caches the completed retry', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const { first, released, retry, cached, copies, staging } = await invoke(
    page,
    'interruptGrayProbe',
  )
  expect(first.failure?.code).toBe('cancelled')
  expect(released).toBe(true)
  expect(retry.failure).toBeUndefined()
  expect(cached.failure).toBeUndefined()
  expect(copies).toBe(4)
  expect(staging).toBe(0)
  expect(errors).toEqual([])
})

test('returns to baseline after alternating success, exceptions and stopped loops', async ({
  page,
}) => {
  test.setTimeout(120000)
  const cdp = await page.context().newCDPSession(page)
  async function mainHeap() {
    await cdp.send('HeapProfiler.collectGarbage')
    return (await cdp.send('Runtime.getHeapUsage')).usedSize
  }
  async function exercise(cycles: number) {
    return page.evaluate(async (cycles) => {
      const path = '/test/browser/ptcHarness.ts'
      const harness = await import(/* @vite-ignore */ path)
      const Native = window.Worker
      let starts = 0,
        stops = 0,
        live = 0,
        peak = 0,
        abortAt = 0
      const heaps: number[] = [],
        cancelMs: number[] = []
      let cancel: AbortController | undefined
      window.Worker = class extends Native {
        constructor(url: string | URL, opts?: WorkerOptions) {
          super(url, opts)
          if (!String(url).includes('/ptc/worker/worker')) return
          starts++
          peak = Math.max(peak, ++live)
          this.terminate = () => {
            stops++
            live--
            super.terminate()
          }
          this.addEventListener('message', ({ data }) => {
            const current = cancel
            if (current && data.type === 'text') {
              // 让宿主先接收中止前的显式输出。
              setTimeout(() => {
                abortAt = performance.now()
                current.abort()
              }, 0)
            }
          })
        }
      }
      try {
        for (let i = 0; i < cycles; i++) {
          for (const [failure, tail] of [
            [undefined, 'np.release(values)'],
            ['js_error', 'throw Error("test")'],
            ['cancelled', 'while(true){}'],
          ] as const) {
            cancel = failure === 'cancelled' ? new AbortController() : undefined
            const output: RunOutput = await harness.run(
              {
                timeoutMs: 10000,
                script:
                  `debug.assert(typeof state==="undefined" && typeof ({}).leak==="undefined")
                Object.prototype.leak=1
                const first=timeline.tracks()[0]
                const before=debug.memory()
                const values=np.ones([1024,1024],"uint8");outputText(before)
                ` + tail,
              },
              cancel?.signal,
            )
            if (cancel) cancelMs.push(performance.now() - abortAt)
            const initial = output.shown[0]
            if (
              live ||
              output.failure?.code !== failure ||
              initial?.type !== 'text' ||
              output.shown.length !== 1
            )
              throw Error(JSON.stringify({ live, failure, output }))
            const memory = JSON.parse(initial.text)
            if (memory.mediaBytes !== 0) throw Error('residual media memory')
            heaps.push(memory.jsBytes)
          }
        }
      } finally {
        window.Worker = Native
      }
      return { starts, stops, live, peak, heaps, cancelMs }
    }, cycles)
  }
  try {
    await exercise(2)
    const heap = [await mainHeap()]
    const heaps: number[] = [],
      delays: number[] = []
    for (let i = 0; i < 4; i++) {
      const result = await exercise(5)
      expect(result).toMatchObject({ starts: 15, stops: 15, peak: 1, live: 0 })
      heaps.push(...result.heaps)
      delays.push(...result.cancelMs)
      heap.push(await mainHeap())
    }
    console.log(
      'PTC mixed stress',
      JSON.stringify({ heap, min: Math.min(...heaps), max: Math.max(...heaps), cancelMs: delays }),
    )
  } finally {
    await cdp.detach()
  }
})
