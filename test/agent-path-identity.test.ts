/** 身份测试：路径工具的结果、错误文本与生成文档不泄漏素材库内部 ID。 */

import { beforeEach, expect, it, vi } from 'vitest'
import { executeReadFile } from '@/core/agent/tools/readFile'
import { executeGlobFiles } from '@/core/agent/tools/globFiles'
import { executeGrepFiles } from '@/core/agent/tools/grepFiles'
import { executeWriteFile } from '@/core/agent/tools/writeFile'
import { executeLibraryStructure } from '@/core/agent/tools/libraryStructure'
import { executeInsertAsset } from '@/core/agent/tools/insertAsset'
import type { ToolExecutionContext } from '@/core/agent/tools/types'
import { createLibraryFixture, type LibraryFixture } from './helpers/library-fixture'

const hoisted = vi.hoisted(() => ({ store: null as unknown }))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => hoisted.store }))
vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))
vi.mock('@/core/asset/storage', () => ({ assetStorageService: {} }))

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

/** 递归检查键名与文本片段，确保素材侧身份只有路径。 */
function expectNoLibraryIdentity(value: unknown, path = '$'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => expectNoLibraryIdentity(item, `${path}[${index}]`))
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      expect(['mediaId', 'textAssetId', 'dirId', 'itemId'], `${path}.${key}`).not.toContain(key)
      expectNoLibraryIdentity(child, `${path}.${key}`)
    }
    return
  }
  if (typeof value === 'string') {
    expect(value, `${path} 不应包含素材 ID`).not.toMatch(/\b(?:media|text|dir)_[\w-]+/)
  }
}

function inspect(result: { output: string; error?: string }): void {
  expectNoLibraryIdentity(JSON.parse(result.output))
  if (result.error) expect(result.error).not.toMatch(/\b(?:media|text|dir)_[\w-]+/)
}

beforeEach(() => {
  fixture = createLibraryFixture()
  hoisted.store = fixture
})

it('keeps paths as the only library identity across read, glob, grep and write', async () => {
  const notes = fixture.addDirectory('notes')
  fixture.addTextAsset('分镜.md', notes.id, '# 分镜\n开场')
  fixture.addMediaAsset('开场.mp4', fixture.root.id, 'video', { duration: 30 })

  const read = await executeReadFile({ path: '/notes/分镜.md' }, context())
  inspect(read)

  const mediaRead = await executeReadFile({ path: '/开场.mp4' }, context())
  inspect(mediaRead)
  const mediaDocText = JSON.parse(mediaRead.output)
    .lines.map((line: { text: string }) => line.text)
    .join('\n')
  expect(mediaDocText).not.toMatch(/\b(?:media|text|dir)_[\w-]+/)

  const glob = await executeGlobFiles({ pattern: '**/*', include: 'all' }, context())
  inspect(glob)

  const grep = await executeGrepFiles({ pattern: '开场' }, context())
  inspect(grep)

  const write = await executeWriteFile({ path: '/notes/新.md', content: '# 新' }, context())
  inspect(write)
})

it('keeps timeline IDs out of structure and insert results while returning clipId only', async () => {
  const videos = fixture.addDirectory('视频')
  fixture.addMediaAsset('开场.mp4', videos.id, 'video', { duration: 150 })
  fixture.addTrack({ id: 'track_video', name: '视频 1', type: 'video' })

  const preview = await executeLibraryStructure('delete', { path: '/视频/开场.mp4' }, context())
  inspect(preview)

  const move = await executeLibraryStructure(
    'move',
    { paths: ['/视频/开场.mp4'], targetDir: '/' },
    context(),
  )
  inspect(move)
  expect(JSON.parse(move.output).moved[0]).toEqual({
    from: '/视频/开场.mp4',
    to: '/开场.mp4',
  })

  const insert = await executeInsertAsset(
    { path: '/开场.mp4', trackId: 'track_video', start: '00:00:00+00' },
    context(),
  )
  inspect(insert)
  const inserted = JSON.parse(insert.output)
  expect(inserted.clipId).toEqual(expect.any(String))
  expect(inserted).not.toHaveProperty('mediaId')
  expect(inserted).not.toHaveProperty('itemId')
})
