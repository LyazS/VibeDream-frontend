import { test, expect, type Page } from '@playwright/test'
import type { RunOutput, RunJsArgs } from '@/core/agent/ptc/sdk.generated'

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
test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.workspace-name')).toHaveText('automation')
  await invoke(page, 'createProject')
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
})

test('real Worker shares raw and file state, saves only changes and reopens the report', async ({
  page,
}) => {
  const first = await run(
    page,
    `state.n=2; const local=1; save('/script.js','print(typeof local,state.n,options.n); save("/report.json",{n:state.n})')`,
    { options: { n: 7 } },
  )
  expect(first).toMatchObject({
    runtime: { executionCount: 1, state: 'ready' },
    shown: [],
    changes: [{ paths: ['/script.js'], undoable: false }],
  })
  const file = await run(page, '/script.js', { mode: 'file', options: { n: 9 } })
  expect(file).toMatchObject({
    runtime: { executionCount: 2, scriptPath: '/script.js', revision: expect.any(String) },
    shown: [{ text: 'undefined' }, { value: 2 }, { value: 9 }],
    changes: [{ paths: ['/report.json'], undoable: false }],
  })
  const third = await run(
    page,
    `fs.write('/report.json',{n:2}); fs.writeText('/script.js','print("new")'); throw Error("after")`,
  )
  expect(third).toMatchObject({
    failure: { code: 'js_error', line: 1 },
    changes: [{ paths: ['/script.js'] }],
  })
  const revised = await run(page, '/script.js', { mode: 'file' })
  expect(revised.shown).toEqual([{ type: 'text', text: 'new' }])
  expect(revised.runtime.revision).not.toEqual(file.runtime.revision)
  await invoke(page, 'end')
  // 新建工程首次自动保存前也不能丢失根目录的资产归属。
  await page.reload()
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
  const fresh = await run(
    page,
    `print(typeof state.n, JSON.parse(fs.readText('/report.json').content))`,
  )
  expect(fresh).toMatchObject({
    runtime: { executionCount: 1 },
    shown: [{ text: 'undefined' }, { value: { n: 2 } }],
  })
})

test('maps source cuts to frames 15, 45 and 75 and finds no cut in the first shot', async ({
  page,
}) => {
  await page.route(/transnetv2\.worker\.ts\?worker_file/i, (route) => route.abort())
  const id = await invoke(page, 'prepareClip', true)
  const result = await run(
    page,
    `const c=clip.get(options.id), cuts=ai.detectScenes(c)
    save('/shots.json',cuts)
    print(clip.split(c,cuts).map(piece=>piece.start))`,
    { options: { id } },
  )
  expect(result).toMatchObject({
    shown: [{ value: [15, 45, 75] }],
    changes: [
      { tool: 'save', undoable: false },
      { tool: 'clip.split', undoable: true },
    ],
  })
  const shot = await run(page, 'print(ai.detectScenes(clip.get(timeline.clips()[0].id)))')
  expect(shot).toMatchObject({
    shown: [{ value: { timeBase: 'source', frames: [] } }],
    changes: [],
  })
  await invoke(page, 'end')
  const { after, undo, redo } = await invoke(page, 'history')
  expect(after).toHaveLength(3)
  expect(undo).toHaveLength(1)
  expect(redo).toEqual(after)
  expect(await run(page, `print(JSON.parse(fs.readText('/shots.json').content))`)).toMatchObject({
    shown: [{ value: { timeBase: 'source', frames: [30, 60] } }],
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
    print(c.id,c.sourceStart,c.sourceStop,cuts)
    if(cuts.frames.length) {
      const pieces=clip.split(c,cuts)
      fs.write('/cuts.json',{pieces,cuts})
    }`,
  )
  expect(result).toMatchObject({
    runtime: { state: 'ready' },
    subcalls: { succeeded: 5, failed: 0 },
    shown: [
      { text: id },
      { value: 9 },
      { value: 81 },
      { value: { timeBase: 'source', frames: [30, 60] } },
    ],
    changes: [
      { tool: 'clip.split', undoable: true },
      { tool: 'fs.write', undoable: false },
    ],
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
    (await run(page, `print(JSON.parse(fs.readText('/cuts.json').content).pieces.length)`)).shown,
  ).toEqual([{ type: 'json', value: 3 }])
})
test('cancellation, timeout and pending jobs close the environment without reverting saved text', async ({
  page,
}) => {
  const cancelled = await invoke(page, 'cancel')
  expect(cancelled).toMatchObject({
    runtime: { state: 'closed' },
    failure: { code: 'cancelled' },
    changes: [{ paths: ['/keep.txt'] }],
  })
  await invoke(page, 'end')
  // 先确认旧状态已存在，避免把首次准备阶段超时误判为已创建的环境被关闭。
  expect(await run(page, 'state.old=true')).toMatchObject({
    runtime: { state: 'ready', executionCount: 1 },
  })
  expect(await run(page, 'while(true){}', { timeoutMs: 500 })).toMatchObject({
    failure: { code: 'timeout' },
    runtime: { state: 'closed' },
  })
  expect(await run(page, `Promise.resolve().then(()=>save('/keep.txt','late'))`)).toMatchObject({
    failure: { code: 'js_error' },
    runtime: { state: 'closed' },
  })
  expect(await run(page, `print(typeof state.old,fs.readText('/keep.txt').content)`)).toMatchObject(
    { shown: [{ text: 'undefined' }, { text: 'kept' }] },
  )
})

test('filters SDK help, preserves original line endings and refuses unauthorized arguments', async ({
  page,
}) => {
  const result = await run(
    page,
    `
    fs.writeText('/lines.txt',options.text)
    print(fs.readText('/lines.txt',{offset:2,limit:1}), fs.readText('/lines.txt',{offset:9}))
    print(fs.readText('/__internal__/sdk/README.md').revision, help('fs'))
    for(const call of [
      ()=>fs.write('/__internal__/sdk/README.md','X'),
      ()=>fs.write('/data.txt',{}),
      ()=>fs.write('/x.xyz','x'),
      ()=>fs.writeText('/lines.txt','x',{}),
      ()=>fs.readText('/lines.txt',{offset:0}),
      ()=>help('media.readAudio'),
    ]) try {call()} catch(e) {print(e.code)}
    print(fs.readText('/lines.txt').content)
  `,
    { options: { text: 'one\r\ntwo\nthree\r\n' } },
  )
  expect(result.shown).toMatchObject([
    { value: { content: 'two\n', totalLines: 3, truncated: true } },
    { value: { content: '', truncated: true } },
    { value: null },
    { text: expect.stringContaining('fs.writeText') },
    { text: 'read_only' },
    { text: 'invalid_content_type' },
    { text: 'unsupported_extension' },
    { text: 'invalid_arguments' },
    { text: 'invalid_arguments' },
    { text: 'unavailable' },
    { text: 'one\r\ntwo\nthree\r\n' },
  ])
  expect(result.changes).toHaveLength(1)
  expect(result.subcalls).toEqual({ succeeded: 5, failed: 4 })
})

test('publishes the same full SDK help to scripts and the read-only SDK file', async ({ page }) => {
  const output = await run(
    page,
    `
    const all=help('all'), list=help('list').split('、')
    const doc=fs.readText('/__internal__/sdk/README.md')
    print(all===doc.content, list.every(n=>all.includes(help(n))))
    print(help('cv.connectedComponents').includes(help('Component')),help('np.random.randint'),help('state'))
    print(list.includes('np.linalg.lstsq'),list.includes('cv.TM_CCOEFF_NORMED'))
  `,
  )
  expect(output.failure).toBeUndefined()
  expect(output.shown).toMatchObject([
    { value: true },
    { value: true },
    { value: true },
    { text: expect.stringContaining('np.random.randint(') },
    { text: expect.stringContaining('state.fn') },
    { value: true },
    { value: true },
  ])
  expect(output.subcalls).toEqual({ succeeded: 1, failed: 0 })
})

test('refreshes help and refuses a saved SDK function after permission changes', async ({
  page,
}) => {
  await run(page, 'state.write = fs.writeText; state.write("/old.txt","ok")')
  await invoke(page, 'revoke', 'fs.writeText')
  const refused = await run(
    page,
    `
    print(help('fs'),fs.readText('/__internal__/sdk/README.md').content.includes('fs.writeText'))
    state.write('/old.txt','changed')`,
  )
  expect(refused).toMatchObject({
    runtime: { executionCount: 2 },
    shown: [{ text: expect.not.stringContaining('fs.writeText') }, { value: false }],
    failure: { code: 'unavailable', tool: 'fs.writeText' },
    changes: [],
  })
  expect((await run(page, "print(fs.readText('/old.txt').content)")).shown).toEqual([
    { type: 'text', text: 'ok' },
  ])
})

test('uses original snapshot identity, rejects stale and copied snapshots before splitting', async ({
  page,
}) => {
  const id = await invoke(page, 'prepareClip')
  expect(
    await run(
      page,
      `state.c=clip.get(options.id,{groups:[]}); state.c.id='other'; state.c.start=0`,
      { options: { id } },
    ),
  ).toMatchObject({ runtime: { state: 'ready' } })
  expect(
    await run(page, `clip.split({...state.c},{timeBase:'timeline',frames:[120]})`),
  ).toMatchObject({ failure: { code: 'invalid_snapshot' }, changes: [] })
  expect(
    await run(page, `clip.split(state.c,{timeBase:'timeline',frames:[119,120]})`),
  ).toMatchObject({ failure: { code: 'invalid_split_time' }, changes: [] })
  await invoke(page, 'moveClip')
  expect(await run(page, `clip.split(state.c,{timeBase:'timeline',frames:[120]})`)).toMatchObject({
    failure: { code: 'clip_changed' },
    changes: [],
  })
  expect(await run(page, 'print(timeline.clips())')).toMatchObject({
    shown: [{ value: [{ id, start: 101 }] }],
  })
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
        changes: [{ paths: ['/before.json'], undoable: false }],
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
 print({meanA,meanB,stdA:np.std(a),stdB:np.std(b),mad:np.mean(np.abs(np.subtract(a,b))),brighter:meanB>meanA?'B':'A'})
 `,
  )
  expect(result.failure).toBeUndefined()
  expect(result.shown).toHaveLength(1)
  const item = result.shown[0]
  if (item?.type !== 'json') throw Error('expected JSON')
  expect(item.value).toMatchObject({
    meanA: expect.closeTo(37, 0),
    meanB: expect.closeTo(127, 0),
    mad: expect.closeTo(90, 0),
    brighter: 'B',
  })
  for (const [key, value] of Object.entries(expected))
    expect(item.value).toMatchObject({ [key]: expect.closeTo(value as number, 2) })
  expect(result.changes).toEqual([])
  expect(await invoke(page, 'previews')).toEqual([])
})

test('retains full resolution across Canny calls, stages ten ordered previews and reopens PNG and NPY in new Worker', async ({
  page,
}) => {
  const one = await run(
    page,
    `
 const f=cv.asMat(np.full([40,2400,4],255,"uint8"))
 state.gray=cv.cvtColor(f,cv.COLOR_RGBA2GRAY)
 show(f,cv.Canny(state.gray,50,150))
 for(let n=1;n<=8;n++)show(cv.resize(f,20*n,20))
 fs.write('/wide.png',f)
 fs.write('/data.npy',np.array([[1,2,3],[4,5,6]],"float32"))
 save('/edges.js','show(cv.Canny(state.gray,100,200));cv.release(state.gray)')
 `,
  )
  expect(one.failure).toBeUndefined()
  expect(one.shown).toEqual(
    Array.from({ length: 10 }, (_, attachmentIndex) => ({ type: 'image', attachmentIndex })),
  )
  expect(await invoke(page, 'previews')).toMatchObject(
    [2048, 2048, 20, 40, 60, 80, 100, 120, 140, 160].map((width) => ({ width })),
  )
  expect(one.runtime.mediaBytes).toBe(96000)
  expect(await run(page, '/edges.js', { mode: 'file' })).toMatchObject({
    shown: [{ type: 'image' }],
    runtime: { mediaBytes: 0 },
  })
  await invoke(page, 'end')
  await page.reload()
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
  const next = await run(
    page,
    `
 const f=media.readVisual('/wide.png'), a=fs.readArray('/data.npy')
 print(typeof state.gray,f.width,np.mean(a),fs.stat('/data.npy').array)
 for(const fn of [()=>fs.write('/wide.png',f),()=>fs.write('/data.npy',a),()=>media.readVisual('/wide.png',0)])try{fn()}catch(e){print(e.code)}
 `,
  )
  expect(next.failure).toBeUndefined()
  expect(next.shown).toMatchObject([
    { text: 'undefined' },
    { value: 2400 },
    { value: 3.5 },
    { value: { shape: [2, 3], dtype: 'float32' } },
    { text: 'path_exists' },
    { text: 'path_exists' },
    { text: 'invalid_arguments' },
  ])
  expect(await run(page, `show(media.readVisual('/wide.png')); throw Error('bad')`)).toMatchObject({
    failure: { code: 'js_error' },
    shown: [],
  })
  expect(await invoke(page, 'previews')).toEqual([])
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
 print(w.close().path)
 state.w=fs.createVideo('/aborted.webm',opts)
 state.w.write(f)
 throw Error('after commit')
 `,
  )
  expect(first).toMatchObject({
    failure: { code: 'js_error', message: 'after commit' },
    changes: [{ paths: ['/out.webm'] }],
    shown: [{ text: '/out.webm' }],
  })
  expect(await run(page, 'state.w.close()')).toMatchObject({ failure: { code: 'invalid_handle' } })
  await invoke(page, 'end')
  await page.reload()
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
  const next = await run(
    page,
    `
 const opts={width:96,height:64,fps:30}
 const w=fs.createVideo('/aborted.webm',opts)
 w.abort()
 print(media.readVisual('/out.webm',1).width)
 for(const fn of [()=>fs.createVideo('/out.webm',opts),()=>fs.stat('/aborted.webm'),()=>media.readVisual('/out.webm',4)])try{fn()}catch(e){print(e.code)}
 `,
  )
  expect(next.failure).toBeUndefined()
  expect(next.shown).toMatchObject([
    { value: 96 },
    { text: 'path_exists' },
    { text: 'path_not_found' },
    { text: 'time_out_of_range' },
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
 for(const fn of [()=>media.readVisual({attachmentId:other}),()=>fs.importAttachment(other)])try{fn()}catch(e){print(e.code)}
 print(media.readVisual({attachmentId:id}).width)
 const {path}=fs.importAttachment(id)
 print(path,fs.stat(path).media.width)
 const p=project.update(project.get(),{canvas:{width:480,height:270}})
 const t=timeline.tracks({type:'video'})[0]
 timeline.insert(path,{trackId:t.id,start:0})
 const frame=media.readVisual(media.TIMELINE,0)
 print(frame.width,frame.height,p.canvas)
 `,
    { options: { ids } },
  )
  expect(output.failure).toBeUndefined()
  expect(output.shown).toMatchObject([
    { text: 'attachment_not_found' },
    { text: 'attachment_not_found' },
    { value: 2400 },
    { text: '/source.png' },
    { value: 2400 },
    { value: 480 },
    { value: 270 },
    { value: { width: 480, height: 270 } },
  ])
})

test('queries and edits tracks, project and clips with snapshot identity, absolute time and keyframe conflicts', async ({
  page,
}) => {
  await invoke(page, 'importVideo', 'green-tone.webm')
  const result = await run(
    page,
    `
 const p=project.get()
 project.update(p,{description:"abc"})
 try{project.update(p,{description:'def'})}catch(e){print(e.code)}
 print(time.code2frame("00:00:01+15"),time.frame2code(45),time.second2code(1.5),time.code2second("00:00:01+15"),time.second2frame(1.5),time.frame2second(45))
 let t=timeline.addTrack("video")
 const old=t
 t=timeline.updateTrack(t,{name:"edited",muted:true})
 t=timeline.moveTrack(t,0)
 print(t)
 const r=timeline.insert("/green-tone.webm",{trackId:t.id,start:5,sourceStart:10,sourceStop:40})
 let c=clip.get(r.id)
 print(time.resolveCut(c,"source",15))
 c=clip.move(c,{start:15})
 c=clip.resize(c,{stop:40})
 c=clip.update(c,{"visual.rotation":22})
 print(c.start,c.stop,c.sourceStop,c.visual.rotation)
 const curve=keyframes.read(c.id,"visual.rotation")
 const next=keyframes.write(curve,[{at:30,value:10},{at:15,value:2},{at:30,value:20}])
 print(next.keys)
 for(const fn of [()=>keyframes.write(curve,[]),()=>clip.update(c,{"visual.rotation":3}),()=>clip.remove([{...c}]),()=>timeline.removeTrack(old)])try{fn()}catch(e){print(e.code)}
 keyframes.write(next,[])
 try{keyframes.write(curve,[])}catch(e){print(e.code)}
 const full=timeline.tracks({trackIds:[t.id],includeClips:true})[0]
 print(clip.remove([full.clips[0],c]).removedIds.length)
 print(timeline.removeTrack(t).removedClipCount)
 `,
  )
  expect(result.failure).toBeUndefined()
  expect(result.shown).toMatchObject([
    { text: 'match_failed' },
    { value: 45 },
    { text: '00:00:01+15' },
    { text: '00:00:01+15' },
    { value: 1.5 },
    { value: 45 },
    { value: 1.5 },
    { value: { name: 'edited', index: 0, muted: true } },
    { value: { sourceFrame: 15, timelineFrame: 10 } },
    { value: 15 },
    { value: 40 },
    { value: 35 },
    { value: 22 },
    {
      value: [
        { at: 15, value: 2 },
        { at: 30, value: 20 },
      ],
    },
    { text: 'revision_conflict' },
    { text: 'animated_property_requires_keyframe_tool' },
    { text: 'invalid_snapshot' },
    { text: 'match_failed' },
    { text: 'revision_conflict' },
    { value: 1 },
    { value: 0 },
  ])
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
 print(fs.move(['/a.txt','/b.txt'],'/tests'))
 print(fs.move('/tests/b.txt','/renamed.txt'))
 print(fs.grep('HELLO',{outputMode:'count'}).matchCount,fs.glob('**/*.txt').entries.length)
 fs.mkdir('/fx',{type:'custom-effect'})
 print(fs.glob('**/*',{path:'/fx'}).entries.length,effects.compile('/fx').compiledItemCount)
 const t=timeline.addTrack('effect')
 const r=timeline.insert('/fx',{trackId:t.id,start:10})
 let e=clip.get(r.id)
 e=clip.resize(clip.move(e,{start:20}),{start:25,stop:70})
 print(e.duration)
 clip.remove([e])
 timeline.removeTrack(t)
 print(fs.delete('/tests',{dryRun:true,recursive:true}).preview.assets,fs.readText('/tests/a.txt').content)
 try{fs.delete('/tests')}catch(e){print(e.code)}
 print(fs.delete('/tests',{recursive:true}).deleted.path)
 `,
  )
  expect(result.failure).toBeUndefined()
  expect(result.shown).toMatchObject([
    {
      value: [
        { from: '/a.txt', to: '/tests/a.txt' },
        { from: '/b.txt', to: '/tests/b.txt' },
      ],
    },
    { value: [{ from: '/tests/b.txt', to: '/renamed.txt' }] },
    { value: 2 },
    { value: 2 },
    { value: 4 },
    { value: 0 },
    { value: 45 },
    { value: 1 },
    { text: 'hello' },
    { text: 'directory_not_empty' },
    { text: '/tests' },
  ])
})

test('aborts a live video writer on cancellation and Worker loss, preserving only committed changes', async ({
  page,
}) => {
  for (const reason of ['cancelled', 'worker_lost']) {
    const result = await invoke(page, 'interruptWriter', reason)
    expect(result).toMatchObject({
      failure: { code: reason },
      runtime: { state: 'closed' },
      changes: [{ paths: ['/' + reason + '.json'] }],
      shown: [],
    })
    await invoke(page, 'end')
    const fresh = await run(
      page,
      `
    print(fs.glob("**/*.webm").entries,JSON.parse(fs.readText("/"+options.reason+".json").content))
    fs.createVideo("/pending.webm",{width:96,height:64,fps:30}).abort()
   `,
      { options: { reason } },
    )
    expect(fresh.failure).toBeUndefined()
    expect(fresh.shown).toMatchObject([{ value: [] }, { value: { reason } }])
    await invoke(page, 'end')
  }
})

test('writes a numbered silent MP4, reloads all image formats, stitches sampled frames and inserts the movie', async ({
  page,
}) => {
  const saved = await run(
    page,
    `
 const w=fs.createVideo('/movie.mp4',{width:64,height:48,fps:30})
 for(let i=0;i<90;i++){
   const gray=cv.asMat(np.full([48,64],i<30?40:i<60?120:210,'uint8'))
   if(i===15)for(const ext of ['png','jpg','webp'])fs.write('/still.'+ext,gray)
   w.write(cv.cvtColor(gray,cv.COLOR_GRAY2RGBA))
 }
 save('/summary.json',{movie:w.close().path})
 `,
  )
  expect(saved.failure).toBeUndefined()
  expect(saved.changes.filter((c) => c.tool === 'fs.createVideo')).toHaveLength(1)
  await invoke(page, 'end')
  await page.reload()
  await expect.poll(() => invoke(page, 'projectReady')).toBe(true)
  const reopened = await run(
    page,
    `
 const {movie}=JSON.parse(fs.readText('/summary.json').content)
 const frames=[15,45,75].map(at=>media.readVisual(movie,at))
 const mean=f=>np.mean(np.asarray(cv.cvtColor(f,cv.COLOR_RGBA2GRAY)))
 print(frames.map(mean),['png','jpg','webp'].map(ext=>mean(media.readVisual('/still.'+ext))))
 show(cv.hconcat(frames))
 const t=timeline.tracks({type:'video'})[0]
 const r=timeline.insert(movie,{trackId:t.id,start:0})
 print(r.start,r.stop)
 `,
  )
  expect(reopened.failure).toBeUndefined()
  expect(reopened.shown).toMatchObject([
    { value: [40, 120, 210].map((v) => expect.closeTo(v, -1)) },
    { value: [40, 40, 40].map((v) => expect.closeTo(v, -1)) },
    { type: 'image', attachmentIndex: 0 },
    { value: 0 },
    { value: 90 },
  ])
  expect(await invoke(page, 'previews')).toEqual([{ width: 192, height: 48 }])
})

test('recovers a failed file-defined function using the same Worker and cached data', async ({
  page,
}) => {
  const script = `state.rows=[{area:4},{area:10}]
state.fn={}
state.fn.score=(row,cfg)=>{
  const score=row.a*cfg.weight
  debug.assert(Number.isFinite(score),"missing score")
  return score
}`
  await run(page, 'fs.writeText("/analysis.js",options.script)', { options: { script } })
  await run(page, '/analysis.js', { mode: 'file' })
  const result = await run(
    page,
    `state.config={weight:2}
state.fn.run=(row,cfg)=>state.fn.score(row,cfg)
state.original=state.fn.run
state.fn.run(state.rows[0],state.config)`,
  )
  expect(result).toMatchObject({
    runtime: { state: 'ready', executionCount: 3, jsBytes: expect.any(Number) },
    failure: {
      tool: 'debug.assert',
      line: 5,
      frames: [
        { file: '/analysis.js', run: 2, line: 5, functionName: 'state.fn.score' },
        { file: '@raw', run: 3, line: 2, functionName: 'state.fn.run' },
        { file: '@raw', run: 3, line: 4 },
      ],
    },
    subcalls: { succeeded: 0, failed: 0 },
  })
  const fixed = await run(
    page,
    `state.fn.score=(row,cfg)=>row.area*cfg.weight
  debug.assert(state.original===state.fn.run)
  const scores=state.rows.map(c=>state.fn.run(c,state.config))
  debug.assert(scores.every(Number.isFinite))
  print(debug.inspect(scores),debug.memory())`,
  )
  expect(fixed).toMatchObject({
    runtime: { state: 'ready', executionCount: 4 },
    shown: [
      { value: { type: 'Array', length: 2, sample: [8, 20] } },
      { value: { arrays: 0, images: 0, mediaBytes: 0, jsBytes: expect.any(Number) } },
    ],
    subcalls: { succeeded: 0, failed: 0 },
  })
})
