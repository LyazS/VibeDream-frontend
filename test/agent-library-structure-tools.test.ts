/** 路径结构、效果包与插入工具：mkdir / rename / move / delete / effect / insert_asset。 */

import { beforeEach, expect, it, vi } from 'vitest'
import { executeAddTrack } from '@/core/agent/tools/addTrack'
import { executeLibraryStructure } from '@/core/agent/tools/libraryStructure'
import { executeCreateCustomEffect } from '@/core/agent/tools/createCustomEffect'
import { executeCompileEffect } from '@/core/agent/tools/compileEffect'
import { executeInsertAsset } from '@/core/agent/tools/insertAsset'
import type { ToolExecutionContext } from '@/core/agent/tools/types'
import { createLibraryFixture, type LibraryFixture } from './helpers/library-fixture'

const hoisted = vi.hoisted(() => ({ store: null as unknown }))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => hoisted.store }))
vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))
vi.mock('@/core/asset/storage', () => ({ assetStorageService: {} }))
vi.mock('@/core/custom-effects/packageRepository', () => ({
  customEffectPackageRepository: {
    readPackage: vi.fn(async () => ({ config: { params: {} } })),
  },
}))

let fixture: LibraryFixture

function context(): ToolExecutionContext {
  return {
    toolCallId: 'call',
    userId: 'user',
    projectId: 'project',
    sessionId: 'session',
    modelCallId: 'model',
    signal: new AbortController().signal,
    isCurrent: () => true,
  }
}

function payload(result: { output: string }): Record<string, unknown> {
  return JSON.parse(result.output)
}

function run(tool: 'mkdir' | 'rename' | 'move' | 'delete', args: Record<string, unknown>) {
  return executeLibraryStructure(tool, args, context())
}

beforeEach(() => {
  fixture = createLibraryFixture()
  hoisted.store = fixture
})

it('creates nested folders with parents and refuses duplicates', async () => {
  const denied = await run('mkdir', { path: '/视频/精选/封面' })
  expect(denied.success).toBe(false)
  expect(payload(denied).code).toBe('directory_not_found')

  const created = await run('mkdir', { path: '/视频/精选/封面', parents: true })
  expect(created.success).toBe(true)
  expect(payload(created)).toMatchObject({
    path: '/视频/精选/封面',
    createdDirectories: ['/视频', '/视频/精选', '/视频/精选/封面'],
  })
  expect(fixture.history.at(-1)).toBe('创建文件夹：封面')

  const duplicate = await run('mkdir', { path: '/视频/精选/封面' })
  expect(duplicate.success).toBe(false)
  expect(payload(duplicate).code).toBe('path_exists')

  const root = await run('mkdir', { path: '/' })
  expect(root.success).toBe(false)
  expect(payload(root).code).toBe('root_protected')
})

it('renames folders and files with extension and duplicate rules', async () => {
  const videos = fixture.addDirectory('视频')
  fixture.addTextAsset('分镜.md', videos.id, '# 分镜')

  const folder = await run('rename', { path: '/视频', newName: '素材' })
  expect(folder.success).toBe(true)
  expect(payload(folder)).toMatchObject({
    path: '/素材',
    previousPath: '/视频',
    kind: 'directory',
    changed: true,
  })

  const missingExtension = await run('rename', { path: '/素材/分镜.md', newName: '分镜' })
  expect(missingExtension.success).toBe(false)
  expect(payload(missingExtension).code).toBe('missing_extension')

  const mismatch = await run('rename', { path: '/素材/分镜.md', newName: '分镜.txt' })
  expect(mismatch.success).toBe(false)
  expect(payload(mismatch).code).toBe('extension_mismatch')

  const renamed = await run('rename', { path: '/素材/分镜.md', newName: '脚本.md' })
  expect(renamed.success).toBe(true)
  expect(payload(renamed)).toMatchObject({ path: '/素材/脚本.md', kind: 'file' })

  fixture.addTextAsset('脚本.md', fixture.root.id)
  const duplicate = await run('rename', { path: '/素材/脚本.md', newName: '脚本.md' })
  expect(duplicate.success).toBe(true)
  expect(payload(duplicate).changed).toBe(false)

  const root = await run('rename', { path: '/', newName: '根' })
  expect(root.success).toBe(false)
  expect(payload(root).code).toBe('root_protected')
})

it('moves a batch in one history entry and rejects duplicate paths', async () => {
  const videos = fixture.addDirectory('视频')
  const target = fixture.addDirectory('归档')
  fixture.addMediaAsset('开场.mp4', videos.id, 'video')
  fixture.addTextAsset('分镜.md', videos.id, '# 分镜')

  const moved = await run('move', {
    paths: ['/视频/开场.mp4', '/视频/分镜.md'],
    targetDir: '/归档',
  })
  expect(moved.success).toBe(true)
  expect(payload(moved).moved).toEqual([
    { from: '/视频/开场.mp4', to: '/归档/开场.mp4' },
    { from: '/视频/分镜.md', to: '/归档/分镜.md' },
  ])
  expect(fixture.history.filter((entry) => entry === '移动素材库项目')).toHaveLength(1)

  const duplicate = await run('move', {
    paths: ['/归档/开场.mp4', '/归档/开场.mp4'],
    targetDir: '/视频',
  })
  expect(duplicate.success).toBe(false)
  expect(payload(duplicate).code).toBe('duplicate_item')

  const missingTarget = await run('move', {
    paths: ['/归档/开场.mp4'],
    targetDir: '/不存在',
  })
  expect(missingTarget.success).toBe(false)
  expect(payload(missingTarget).code).toBe('path_not_found')
  expect(fixture.getAsset(fixture.getAllAssets()[0]!.id)?.parentDirectoryId).toBe(target.id)
})

it('previews deletion impact with track and timecode before deleting media', async () => {
  const videos = fixture.addDirectory('视频')
  const media = fixture.addMediaAsset('开场.mp4', videos.id, 'video', { duration: 150 })
  fixture.addTrack({ id: 'track_video', name: '视频 1', type: 'video' })
  fixture.addTimelineItem({
    id: 'clip_1',
    trackId: 'track_video',
    mediaItemId: media.id,
    timeRange: {
      timelineStartTime: 0,
      timelineEndTime: 90,
      clipStartTime: 0,
      clipEndTime: 90,
    },
  })

  const preview = await run('delete', { path: '/视频/开场.mp4' })
  expect(preview.success).toBe(true)
  expect(payload(preview)).toMatchObject({
    confirmRequired: true,
    preview: {
      assets: 1,
      directories: 0,
      timelineRefs: {
        count: 1,
        items: [{ track: '视频 1', start: '00:00:00+00', end: '00:00:03+00' }],
      },
    },
  })
  expect(fixture.getAllAssets()).toHaveLength(1)

  const confirmed = await run('delete', { path: '/视频/开场.mp4', confirm: true })
  expect(confirmed.success).toBe(true)
  expect(payload(confirmed)).toMatchObject({
    deleted: { path: '/视频/开场.mp4', kind: 'media' },
    undoable: false,
    deletedAssets: 1,
    removedTimelineClips: 1,
  })
  expect(fixture.getAllAssets()).toHaveLength(0)
  expect(fixture.timelineItems).toHaveLength(0)
})

it('deletes text and empty folders with undo, and requires recursive for non-empty folders', async () => {
  const notes = fixture.addDirectory('notes')
  fixture.addTextAsset('分镜.md', notes.id, '# 分镜')
  fixture.addDirectory('空目录')

  const text = await run('delete', { path: '/notes/分镜.md', confirm: true })
  expect(text.success).toBe(true)
  expect(payload(text)).toMatchObject({
    deleted: { kind: 'text' },
    undoable: true,
  })

  const empty = await run('delete', { path: '/空目录', confirm: true })
  expect(empty.success).toBe(true)
  expect(payload(empty)).toMatchObject({ undoable: true, deletedDirectories: 1 })

  const nested = fixture.addDirectory('项目')
  fixture.addTextAsset('说明.md', nested.id, '# 说明')
  const refused = await run('delete', { path: '/项目', confirm: true })
  expect(refused.success).toBe(false)
  expect(payload(refused).code).toBe('directory_not_empty')

  const recursive = await run('delete', { path: '/项目', confirm: true, recursive: true })
  expect(recursive.success).toBe(true)
  expect(payload(recursive)).toMatchObject({
    undoable: false,
    deletedDirectories: 1,
    deletedAssets: 1,
  })

  const root = await run('delete', { path: '/', confirm: true })
  expect(root.success).toBe(false)
  expect(payload(root).code).toBe('root_protected')
})

it('creates a blank effect package by default and reports its files', async () => {
  fixture.addDirectory('效果')
  const created = await executeCreateCustomEffect(
    { parentPath: '/效果', name: '城市霓虹' },
    context(),
  )
  expect(created.success).toBe(true)
  expect(payload(created)).toMatchObject({ path: '/效果/城市霓虹', presetId: 'blank' })
  expect(payload(created).createdFiles).toEqual([
    'config.json',
    'main.js',
    'shaders/fullscreen.vert',
    'shaders/effect.frag',
  ])
  expect(fixture.getAllAssets().map((asset) => asset.name)).toEqual([
    'config.json',
    'main.js',
    'fullscreen.vert',
    'effect.frag',
  ])
  expect(fixture.getAllAssets().find((asset) => asset.name === 'main.js')).toMatchObject({
    format: 'text.js',
    content: { extension: '.js', mimeType: 'text/javascript' },
  })

  const demo = await executeCreateCustomEffect(
    { parentPath: '/效果', name: '参数演示', presetId: 'parameter-demo' },
    context(),
  )
  expect(demo.success).toBe(true)
  expect(payload(demo).presetId).toBe('parameter-demo')
  expect(payload(demo).createdFiles).toEqual(
    expect.arrayContaining(['assets/test-pattern.png', 'assets/cinematic.cube']),
  )

  const duplicate = await executeCreateCustomEffect(
    { parentPath: '/效果', name: '城市霓虹' },
    context(),
  )
  expect(duplicate.success).toBe(false)
  expect(payload(duplicate).code).toBe('duplicate_name')

  const invalidPreset = await executeCreateCustomEffect(
    { parentPath: '/效果', name: '另一个', presetId: 'unknown' },
    context(),
  )
  expect(invalidPreset.success).toBe(false)
  expect(payload(invalidPreset).code).toBe('invalid_preset')

  const invalidParent = await executeCreateCustomEffect(
    { parentPath: '/效果/城市霓虹', name: '嵌套' },
    context(),
  )
  expect(invalidParent.success).toBe(false)
  expect(payload(invalidParent).code).toBe('invalid_parent')
})

it('compiles effect packages and reports renderer readiness', async () => {
  const effect = fixture.addDirectory('城市霓虹', fixture.root.id, 'custom-effect')
  fixture.addTrack({ id: 'track_effect', name: '效果 1', type: 'effect' })
  await fixture.createCustomEffectItem(effect.id, 'track_effect', 0)

  const compiled = await executeCompileEffect({ path: '/城市霓虹' }, context())
  expect(compiled.success).toBe(true)
  expect(payload(compiled)).toMatchObject({
    compiledItemCount: 1,
    failures: [],
    compileSkipped: null,
  })

  fixture.addDirectory('普通目录')
  const notEffect = await executeCompileEffect({ path: '/普通目录' }, context())
  expect(notEffect.success).toBe(false)
  expect(payload(notEffect).code).toBe('not_an_effect_package')

  const base = fixture.recompileCustomEffectPackage
  fixture.recompileCustomEffectPackage = async () => {
    throw new Error('预览渲染器未初始化')
  }
  const skipped = await executeCompileEffect({ path: '/城市霓虹' }, context())
  expect(payload(skipped)).toMatchObject({ compileSkipped: 'renderer_not_ready', failures: [] })
  fixture.recompileCustomEffectPackage = base
})

it('inserts media by path with track and source range validation', async () => {
  const videos = fixture.addDirectory('视频')
  const media = fixture.addMediaAsset('开场.mp4', videos.id, 'video', { duration: 150 })
  fixture.addTrack({ id: 'track_video', name: '视频 1', type: 'video' })
  fixture.addTrack({ id: 'track_audio', name: '音频 1', type: 'audio' })

  const inserted = await executeInsertAsset(
    { path: '/视频/开场.mp4', trackId: 'track_video', start: '00:00:01+00' },
    context(),
  )
  expect(inserted.success).toBe(true)
  expect(payload(inserted)).toMatchObject({
    path: '/视频/开场.mp4',
    trackId: 'track_video',
    start: '00:00:01+00',
    end: '00:00:06+00',
  })
  expect(payload(inserted).clipId).toEqual(expect.any(String))
  expect(fixture.timelineItems[0]).toMatchObject({ mediaItemId: media.id })

  const wrongTrack = await executeInsertAsset(
    { path: '/视频/开场.mp4', trackId: 'track_audio', start: '00:00:00+00' },
    context(),
  )
  expect(wrongTrack.success).toBe(false)
  expect(payload(wrongTrack).code).toBe('invalid_track_type')

  const badRange = await executeInsertAsset(
    {
      path: '/视频/开场.mp4',
      trackId: 'track_video',
      start: '00:00:00+00',
      clipStart: '00:00:04+00',
      clipEnd: '00:00:02+00',
    },
    context(),
  )
  expect(badRange.success).toBe(false)
  expect(payload(badRange).code).toBe('invalid_source_range')

  const text = fixture.addTextAsset('说明.md', fixture.root.id, '# 说明')
  const unsupported = await executeInsertAsset(
    { path: '/说明.md', trackId: 'track_video', start: '00:00:00+00' },
    context(),
  )
  expect(unsupported.success).toBe(false)
  expect(payload(unsupported).code).toBe('unsupported_asset_type')
  expect(fixture.getAsset(text.id)).toBeDefined()

  const directory = await executeInsertAsset(
    { path: '/视频', trackId: 'track_video', start: '00:00:00+00' },
    context(),
  )
  expect(directory.success).toBe(false)
  expect(payload(directory).code).toBe('is_directory')
})

it.each([
  {
    omitted: 'clipEnd',
    sourceRange: { clipStart: '00:00:02+00' },
    clipStartTime: 60,
    clipEndTime: 150,
    timelineEndTime: 120,
    end: '00:00:04+00',
  },
  {
    omitted: 'clipStart',
    sourceRange: { clipEnd: '00:00:01+15' },
    clipStartTime: 0,
    clipEndTime: 45,
    timelineEndTime: 75,
    end: '00:00:02+15',
  },
])('uses the source boundary when insert_asset omits $omitted', async (expected) => {
  const media = fixture.addMediaAsset('开场.mp4', fixture.root.id, 'video', { duration: 150 })
  const trackId = 'track_video'
  fixture.addTrack({ id: trackId, name: '视频 1', type: 'video' })

  const result = await executeInsertAsset(
    { path: '/开场.mp4', trackId, start: '00:00:01+00', ...expected.sourceRange },
    context(),
  )

  expect(result.success).toBe(true)
  expect(payload(result)).toMatchObject({ start: '00:00:01+00', end: expected.end })
  expect(fixture.timelineItems).toMatchObject([
    {
      id: payload(result).clipId,
      mediaItemId: media.id,
      trackId,
      timeRange: {
        timelineStartTime: 30,
        timelineEndTime: expected.timelineEndTime,
        clipStartTime: expected.clipStartTime,
        clipEndTime: expected.clipEndTime,
      },
    },
  ])
})

it('creates an effect track and inserts a package with the default 90-frame duration', async () => {
  const effect = fixture.addDirectory('城市霓虹', fixture.root.id, 'custom-effect')
  fixture.addTrack({ id: 'track_video', name: '视频 1', type: 'video' })
  hoisted.store = {
    ...fixture,
    get tracks() {
      return Array.from(fixture.tracks.values())
    },
    async removeTrack(id: string) {
      fixture.tracks.delete(id)
    },
  }

  const created = await executeAddTrack({ trackType: 'effect' })
  expect(created.success).toBe(true)
  const { trackId, index } = payload(created)
  expect(trackId).toEqual(expect.any(String))
  expect(index).toBe(1)
  expect(Array.from(fixture.tracks.values())[1]).toMatchObject({ id: trackId, type: 'effect' })

  const inserted = await executeInsertAsset(
    { path: '/城市霓虹', trackId, start: '00:00:02+00' },
    context(),
  )
  expect(inserted.success).toBe(true)
  expect(payload(inserted)).toMatchObject({
    path: '/城市霓虹',
    trackId,
    start: '00:00:02+00',
    end: '00:00:05+00',
  })
  expect(fixture.customEffectItems[0]).toMatchObject({
    effectDirectoryId: effect.id,
    trackId,
    timeRange: { timelineStartTime: 60, timelineEndTime: 150 },
  })

  const wrongTrack = await executeInsertAsset(
    { path: '/城市霓虹', trackId: 'track_video', start: '00:00:00+00' },
    context(),
  )
  expect(wrongTrack.success).toBe(false)
  expect(payload(wrongTrack).code).toBe('invalid_track_type')
})
