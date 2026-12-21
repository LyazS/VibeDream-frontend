/** 路径文件工具：read_file / write_file / edit_file / glob_files / grep_files。 */

import { beforeEach, expect, it, vi } from 'vitest'
import { executeReadFile } from '@/core/agent/tools/readFile'
import { executeWriteFile } from '@/core/agent/tools/writeFile'
import { executeEditFile } from '@/core/agent/tools/editFile'
import { executeGlobFiles } from '@/core/agent/tools/globFiles'
import { executeGrepFiles } from '@/core/agent/tools/grepFiles'
import type { ToolExecutionContext } from '@/core/agent/tools/types'
import { createLibraryFixture, type LibraryFixture } from './helpers/library-fixture'

const hoisted = vi.hoisted(() => ({ store: null as unknown }))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => hoisted.store }))

vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))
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

beforeEach(() => {
  fixture = createLibraryFixture()
  hoisted.store = fixture
})

it('reads text windows with a revision and handles out-of-range offsets', async () => {
  const notes = fixture.addDirectory('notes')
  fixture.addTextAsset('分镜.md', notes.id, '# 分镜\n\n开场\n结尾')

  const full = payload(await executeReadFile({ path: '/notes/分镜.md' }, context()))
  expect(full).toMatchObject({
    path: '/notes/分镜.md',
    family: 'text',
    document: 'content',
    totalLines: 4,
    offset: 1,
    returnedLines: 4,
    truncated: false,
    lines: [
      { n: 1, text: '# 分镜' },
      { n: 2, text: '' },
      { n: 3, text: '开场' },
      { n: 4, text: '结尾' },
    ],
  })
  expect(full.revision).toEqual(expect.any(String))

  const windowed = payload(
    await executeReadFile({ path: '/notes/分镜.md', offset: 3, limit: 1 }, context()),
  )
  expect(windowed).toMatchObject({
    offset: 3,
    returnedLines: 1,
    truncated: true,
    lines: [{ n: 3, text: '开场' }],
  })

  const beyond = payload(await executeReadFile({ path: '/notes/分镜.md', offset: 99 }, context()))
  expect(beyond).toMatchObject({ totalLines: 4, offset: 99, returnedLines: 0, lines: [] })
})

it('rejects directories and missing paths by contract code', async () => {
  fixture.addDirectory('notes')
  const directory = await executeReadFile({ path: '/notes' }, context())
  expect(directory.success).toBe(false)
  expect(payload(directory)).toMatchObject({
    code: 'is_directory',
    details: { suggestion: 'glob_files' },
  })

  const missing = await executeReadFile({ path: '/notes/缺失.md' }, context())
  expect(missing.success).toBe(false)
  expect(payload(missing).code).toBe('path_not_found')
})

it('generates media, font and binary documents without index artifacts', async () => {
  fixture.addMediaAsset('开场.mp4', fixture.root.id, 'video', {
    duration: 375,
    width: 3840,
    height: 2160,
  })
  const media = payload(await executeReadFile({ path: '/开场.mp4' }, context()))
  const mediaText = media.lines.map((line: { text: string }) => line.text).join('\n')
  expect(media).toMatchObject({ family: 'media', document: 'generated', revision: null })
  expect(mediaText).toContain('docKind: media')
  expect(mediaText).toContain('duration: 00:00:12+15')
  expect(mediaText).toContain('durationSeconds: 12.5')
  expect(mediaText).toContain('width: 3840')
  expect(mediaText).not.toContain('indexStatus')
  expect(mediaText).not.toContain('summary')

  fixture.addFontAsset('思源黑体.ttf', fixture.root.id, {
    fontFamily: 'Source Han Sans',
    subfamily: 'Regular',
    weight: 400,
    style: 'normal',
    unitsPerEm: 1000,
    glyphCount: 65535,
  })
  const font = payload(await executeReadFile({ path: '/思源黑体.ttf' }, context()))
  const fontText = font.lines.map((line: { text: string }) => line.text).join('\n')
  expect(fontText).toContain('docKind: font')
  expect(fontText).toContain('fontFamily: Source Han Sans')
  expect(fontText).toContain('- 字形数：65535')

  fixture.addBinaryAsset('电影感.cube', fixture.root.id, {
    size: 33,
    lutType: '3D',
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    title: 'Film Look',
  })
  const binary = payload(await executeReadFile({ path: '/电影感.cube' }, context()))
  const binaryText = binary.lines.map((line: { text: string }) => line.text).join('\n')
  expect(binaryText).toContain('docKind: binary')
  expect(binaryText).toContain('domainMin: [0, 0, 0]')
  expect(binaryText).toContain('- 尺寸：33³')
})

it('returns only the asset envelope for view=meta', async () => {
  fixture.addMediaAsset('开场.mp4', fixture.root.id, 'video', { duration: 30 })
  const meta = payload(await executeReadFile({ path: '/开场.mp4', view: 'meta' }, context()))
  expect(meta).toMatchObject({
    document: 'meta',
    docKind: 'media',
    totalLines: null,
    returnedLines: 0,
    revision: null,
    lines: [],
  })
})

it('creates, overwrites without revision, and rejects the removed argument', async () => {
  fixture.addDirectory('notes')
  const created = await executeWriteFile({ path: '/notes/新.md', content: '# 新文件\n' }, context())
  expect(created.success).toBe(true)
  expect(payload(created)).toMatchObject({
    path: '/notes/新.md',
    action: 'created',
    lineCount: 1,
  })
  const revision = payload(created).revision as string

  const updated = await executeWriteFile({ path: '/notes/新.md', content: '# 改\n' }, context())
  expect(updated.success).toBe(true)
  expect(payload(updated)).toMatchObject({ action: 'updated', lineCount: 1 })
  expect(payload(updated).revision).not.toBe(revision)

  const conflict = await executeWriteFile(
    { path: '/notes/新.md', content: '# 旧版本写回', expectedRevision: revision },
    context(),
  )
  expect(conflict.success).toBe(false)
  expect(payload(conflict)).toMatchObject({
    code: 'invalid_arguments',
  })
  expect(fixture.textContents.get(fixture.getAllAssets()[0]!.id)).toBe('# 改\n')
})

it('rejects writes to media, unsupported extensions and oversized content', async () => {
  fixture.addDirectory('notes')
  fixture.addMediaAsset('开场.mp4', fixture.root.id, 'video')
  const media = await executeWriteFile({ path: '/开场.mp4', content: 'x' }, context())
  expect(media.success).toBe(false)
  expect(payload(media).code).toBe('read_only_view')

  const unsupported = await executeWriteFile({ path: '/notes/a.pdf', content: 'x' }, context())
  expect(unsupported.success).toBe(false)
  expect(payload(unsupported).code).toBe('unsupported_extension')

  const tooLarge = await executeWriteFile(
    { path: '/notes/a.md', content: 'a'.repeat(1024 * 1024 + 1) },
    context(),
  )
  expect(tooLarge.success).toBe(false)
  expect(payload(tooLarge).code).toBe('content_too_large')
})

it('applies line-anchored edits, guards expect, keeps CRLF and reports no_change', async () => {
  const notes = fixture.addDirectory('notes')
  const asset = fixture.addTextAsset('分镜.md', notes.id, 'a\r\nb\r\nc\r\n')

  const edited = await executeEditFile(
    {
      path: '/notes/分镜.md',
      edits: [
        { op: 'replace', startLine: 2, endLine: 2, text: 'B', expect: 'b' },
        { op: 'append', text: 'd' },
      ],
    },
    context(),
  )
  expect(edited.success).toBe(true)
  expect(payload(edited)).toMatchObject({
    changed: true,
    appliedEdits: 2,
    beforeLines: 3,
    afterLines: 4,
  })
  expect(payload(edited).diff).toContain('+B')
  expect(fixture.textContents.get(asset.id)).toBe('a\r\nB\r\nc\r\nd\r\n')

  const mismatch = await executeEditFile(
    {
      path: '/notes/分镜.md',
      edits: [{ op: 'replace', startLine: 1, endLine: 1, text: 'A', expect: 'b' }],
    },
    context(),
  )
  expect(mismatch.success).toBe(false)
  expect(payload(mismatch).code).toBe('edit_expect_mismatch')

  const overlap = await executeEditFile(
    {
      path: '/notes/分镜.md',
      edits: [
        { op: 'delete', startLine: 2, endLine: 3 },
        { op: 'replace', startLine: 3, endLine: 4, text: 'x' },
      ],
    },
    context(),
  )
  expect(overlap.success).toBe(false)
  expect(payload(overlap).code).toBe('edit_overlap')

  const noChange = await executeEditFile(
    {
      path: '/notes/分镜.md',
      edits: [{ op: 'append', text: '' }],
    },
    context(),
  )
  expect(noChange.success).toBe(true)
  expect(payload(noChange)).toMatchObject({ changed: false, noChange: true })
})

it('matches glob patterns across levels and filters by include and family', async () => {
  const notes = fixture.addDirectory('notes')
  fixture.addDirectory('视频')
  fixture.addTextAsset('分镜.md', notes.id, '# 分镜')
  fixture.addTextAsset('根.md', fixture.root.id, '# 根')
  fixture.addMediaAsset('开场.mp4', fixture.root.id, 'video')
  const effect = fixture.addDirectory('城市霓虹', fixture.root.id, 'custom-effect')
  fixture.addTextAsset('main.js', effect.id, 'export function setup() {}')

  const markdown = payload(await executeGlobFiles({ pattern: '**/*.md' }, context()))
  expect(markdown.entries.map((entry: { path: string }) => entry.path)).toEqual([
    '/notes/分镜.md',
    '/根.md',
  ])

  const direct = payload(await executeGlobFiles({ pattern: '*', include: 'all' }, context()))
  expect(direct.entries.map((entry: { path: string }) => entry.path).sort()).toEqual(
    ['/notes', '/城市霓虹', '/根.md', '/视频', '/开场.mp4'].sort(),
  )

  const textOnly = payload(
    await executeGlobFiles(
      { pattern: '**/*', include: 'all', family: 'text', limit: 500 },
      context(),
    ),
  )
  expect(textOnly.entries.every((entry: { family?: string }) => entry.family === 'text')).toBe(true)

  const effectFiles = payload(
    await executeGlobFiles({ pattern: '**/*.js', path: '/城市霓虹' }, context()),
  )
  expect(effectFiles.entries[0]).toMatchObject({
    path: '/城市霓虹/main.js',
    owner: 'custom-effect',
  })

  const truncated = payload(await executeGlobFiles({ pattern: '**/*', limit: 1 }, context()))
  expect(truncated.truncated).toBe(true)
  expect(truncated.hint).toEqual(expect.any(String))
})

it('greps text and generated documents with modes, context and case sensitivity', async () => {
  const notes = fixture.addDirectory('notes')
  fixture.addTextAsset('分镜.md', notes.id, '# 分镜\n开场航拍\n结尾')
  fixture.addMediaAsset('开场.mp4', fixture.root.id, 'video', { duration: 30 })

  const content = payload(await executeGrepFiles({ pattern: '分镜' }, context()))
  expect(content.matchCount).toBe(1)
  expect(content.matches[0]).toMatchObject({
    path: '/notes/分镜.md',
    source: 'text',
    line: 1,
    text: '# 分镜',
  })

  const media = payload(await executeGrepFiles({ pattern: 'docKind: media' }, context()))
  expect(media.matches[0]).toMatchObject({ path: '/开场.mp4', source: 'media-view' })

  const files = payload(
    await executeGrepFiles({ pattern: '开场', outputMode: 'files_with_matches' }, context()),
  )
  expect(files.files).toEqual([
    { path: '/notes/分镜.md', count: 1 },
    { path: '/开场.mp4', count: 3 },
  ])

  const counts = payload(
    await executeGrepFiles({ pattern: '开场', outputMode: 'count' }, context()),
  )
  expect(counts.counts).toEqual([
    { path: '/notes/分镜.md', count: 1 },
    { path: '/开场.mp4', count: 3 },
  ])

  const contextual = payload(
    await executeGrepFiles({ pattern: '航拍', contextLines: 1 }, context()),
  )
  expect(contextual.matches[0].context).toEqual({ before: ['# 分镜'], after: ['结尾'] })

  const insensitive = payload(await executeGrepFiles({ pattern: 'DOCkind' }, context()))
  expect(insensitive.matchCount).toBe(1)
  const sensitive = payload(
    await executeGrepFiles({ pattern: 'DOCkind', caseSensitive: true }, context()),
  )
  expect(sensitive.matchCount).toBe(0)

  const invalid = await executeGrepFiles({ pattern: '[' }, context())
  expect(invalid.success).toBe(false)
  expect(payload(invalid).code).toBe('invalid_pattern')
})

it('edits the latest body under one lock and never uses the history stack for saves', async () => {
  const asset = fixture.addTextAsset('a.md', fixture.root.id, 'start')
  const path = '/a.md'
  const read = payload(await executeReadFile({ path }, context()))
  fixture.saveTextContent(asset.id, 'manual')
  const before = fixture.getHistorySummary()
  const [one, two] = await Promise.all(
    ['one', 'two'].map((text) =>
      executeEditFile({ path, edits: [{ op: 'append', text }] }, context()),
    ),
  )
  expect(payload(one)).toMatchObject({ changed: true, historyDescription: null })
  expect(payload(two)).toMatchObject({ changed: true, historyDescription: null })
  const content = 'manual\none\ntwo'
  expect(fixture.textContents.get(asset.id)).toBe(content)
  expect(payload(await executeWriteFile({ path, content }, context()))).toMatchObject({
    changed: false,
    historyDescription: null,
  })
  expect(
    payload(
      await executeEditFile(
        { path, expectedRevision: read.revision, edits: [{ op: 'append', text: 'x' }] },
        context(),
      ),
    ).code,
  ).toBe('invalid_arguments')
  expect(
    (
      await executeEditFile(
        { path, edits: [{ op: 'delete', startLine: 4, endLine: 4 }] },
        context(),
      )
    ).success,
  ).toBe(false)
  expect(fixture.textContents.get(asset.id)).toBe(content)
  expect(fixture.getHistorySummary()).toEqual(before)
  fixture.removeAsset(asset.id)
  expect(
    payload(await executeEditFile({ path, edits: [{ op: 'append', text: 'x' }] }, context())).code,
  ).toBe('path_not_found')
  expect(payload(await executeWriteFile({ path, content }, context()))).toMatchObject({
    action: 'created',
    historyDescription: null,
  })
})
