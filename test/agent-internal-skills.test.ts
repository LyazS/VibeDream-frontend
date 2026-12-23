/** Agent 内部目录：`/__internal__/` 只读技能文档与写入守卫。 */

import { beforeEach, expect, it, vi } from 'vitest'
import { executeReadFile } from '@/core/agent/tools/readFile'
import { executeGlobFiles } from '@/core/agent/tools/globFiles'
import { executeGrepFiles } from '@/core/agent/tools/grepFiles'
import { executeWriteFile } from '@/core/agent/tools/writeFile'
import { executeEditFile } from '@/core/agent/tools/editFile'
import { executeLibraryStructure } from '@/core/agent/tools/libraryStructure'
import { executeCreateCustomEffect } from '@/core/agent/tools/createCustomEffect'
import {
  isInternalPath,
  listInternalDescendants,
  resolveInternalEntry,
} from '@/core/agent/skills/internalLibrary'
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

const README = '/__internal__/README.md'
const CUSTOM_EFFECT_JS_SKILL = '/__internal__/skills/custom-effect-js/SKILL.md'
const CLIP_PROPERTIES_SKILL = '/__internal__/skills/clip-properties/SKILL.md'

const SEGMENTATION = '/__internal__/skills/segmentation'
const SEGMENTATION_FILES = [
  SEGMENTATION + '/SKILL.md',
  SEGMENTATION + '/multi-subject.md',
  SEGMENTATION + '/troubleshooting.md',
]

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

function readAllLines(result: { output: string }): string {
  const lines = payload(result).lines as Array<{ text: string }>
  return lines.map((line) => line.text).join('\n')
}

beforeEach(() => {
  fixture = createLibraryFixture()
  hoisted.store = fixture
})

it('detects internal paths and resolves the bundled document tree', () => {
  expect(isInternalPath('/__internal__')).toBe(true)
  expect(isInternalPath('/__Internal__/skills/')).toBe(true)
  expect(isInternalPath(README)).toBe(true)
  expect(isInternalPath('/notes/__internal__')).toBe(false)
  expect(isInternalPath('/__internals/x.md')).toBe(false)
  expect(isInternalPath('__internal__/x.md')).toBe(false)
  expect(isInternalPath(null)).toBe(false)

  const root = resolveInternalEntry('/__internal__/')
  expect(root).toMatchObject({ kind: 'directory', path: '/__internal__', relativePath: '' })

  const skill = resolveInternalEntry(CUSTOM_EFFECT_JS_SKILL)
  expect(skill).toMatchObject({
    kind: 'file',
    name: 'SKILL.md',
    parentPath: '/__internal__/skills/custom-effect-js',
  })
  expect(skill.content).toContain('QuickJS')
  expect(skill.content).toContain('export function setup()')
  expect(skill.content).toContain('export function render(ctx, { draw })')
  expect(skill.content).toContain('render(ctx, { draw, lut })')
  expect(skill.content).not.toContain('state.draw.')
  expect(skill.byteLength).toBeGreaterThan(4096)

  const listing = listInternalDescendants('/__internal__')
  expect(listing.entries.map((entry) => entry.path)).toEqual([
    README,
    '/__internal__/skills',
    '/__internal__/skills/clip-properties',
    CLIP_PROPERTIES_SKILL,
    '/__internal__/skills/custom-effect-js',
    CUSTOM_EFFECT_JS_SKILL,
    SEGMENTATION,
    ...SEGMENTATION_FILES,
  ])
  expect(listing.scannedDirectories).toBe(5)

  expect(() => resolveInternalEntry('/__internal__/missing.md')).toThrow(/路径不存在/)
  expect(() => resolveInternalEntry('/__internal__/README.md/nested.md')).toThrow(/中间段是文件/)
})

it('reads internal documents through read_file with pagination and no revision', async () => {
  const full = payload(await executeReadFile({ path: README }, context()))
  expect(full).toMatchObject({
    path: README,
    name: 'README.md',
    family: 'text',
    format: 'text.md',
    mimeType: 'text/markdown',
    document: 'content',
    internal: true,
    revision: null,
    createdAt: null,
    updatedAt: null,
    offset: 1,
  })
  expect(full.totalLines as number).toBeGreaterThan(10)
  expect(readAllLines(await executeReadFile({ path: README }, context()))).toContain(
    '/__internal__/skills/custom-effect-js/SKILL.md',
  )

  const window = payload(await executeReadFile({ path: README, offset: 2, limit: 2 }, context()))
  expect(window).toMatchObject({ offset: 2, returnedLines: 2, truncated: true, revision: null })
  expect((window.lines as Array<{ n: number }>).map((line) => line.n)).toEqual([2, 3])

  const meta = payload(
    await executeReadFile({ path: CUSTOM_EFFECT_JS_SKILL, view: 'meta' }, context()),
  )
  expect(meta).toMatchObject({
    document: 'meta',
    internal: true,
    totalLines: null,
    returnedLines: 0,
    lines: [],
    revision: null,
  })

  const skill = await executeReadFile({ path: CUSTOM_EFFECT_JS_SKILL, limit: 2000 }, context())
  const content = readAllLines(skill)
  expect(content).toContain('## 4. `rg` 资源 API')
  expect(content).toContain('effects.compile')
  expect(content).toContain('help("effect-js")')
  expect(content).not.toMatch(/compile_effect|create_custom_effect|insert_asset/)

  const clipSkill = await executeReadFile({ path: CLIP_PROPERTIES_SKILL }, context())
  expect(clipSkill.success).toBe(true)
  expect(payload(clipSkill)).toMatchObject({
    path: CLIP_PROPERTIES_SKILL,
    internal: true,
    revision: null,
  })
  expect(readAllLines(clipSkill)).toContain('`visual.position.x`')
  expect(readAllLines(clipSkill)).toContain('`visual.position.y`')
  expect(readAllLines(clipSkill)).toContain('`audio.volume`')
  expect(readAllLines(await executeReadFile({ path: README }, context()))).toContain(
    CLIP_PROPERTIES_SKILL,
  )

  const directory = await executeReadFile({ path: '/__internal__' }, context())
  expect(directory.success).toBe(false)
  expect(payload(directory).code).toBe('is_directory')

  const missing = await executeReadFile({ path: '/__internal__/nope.md' }, context())
  expect(missing.success).toBe(false)
  expect(payload(missing).code).toBe('path_not_found')
})

it('enumerates internal documents with glob_files but never surfaces them from the library root', async () => {
  const all = payload(
    await executeGlobFiles({ path: '/__internal__', pattern: '**', include: 'all' }, context()),
  )
  expect(all).toMatchObject({ root: '/__internal__', internal: true, truncated: false })
  expect((all.entries as Array<Record<string, unknown>>).map((entry) => entry.path)).toEqual([
    README,
    '/__internal__/skills',
    '/__internal__/skills/clip-properties',
    CLIP_PROPERTIES_SKILL,
    '/__internal__/skills/custom-effect-js',
    CUSTOM_EFFECT_JS_SKILL,
    SEGMENTATION,
    ...SEGMENTATION_FILES,
  ])
  const files = (all.entries as Array<Record<string, unknown>>).filter(
    (entry) => entry.kind === 'file',
  )
  expect(files.every((entry) => entry.internal === true && entry.family === 'text')).toBe(true)
  expect(files.every((entry) => (entry.bytes as number) > 0)).toBe(true)

  const skillsOnly = payload(
    await executeGlobFiles({ path: '/__internal__', pattern: 'skills/**' }, context()),
  )
  expect((skillsOnly.entries as Array<Record<string, unknown>>).map((entry) => entry.path)).toEqual(
    [CLIP_PROPERTIES_SKILL, CUSTOM_EFFECT_JS_SKILL, ...SEGMENTATION_FILES],
  )

  const nonText = payload(
    await executeGlobFiles({ path: '/__internal__', pattern: '**', family: 'media' }, context()),
  )
  expect(nonText.entries).toEqual([])

  fixture.addTextAsset('备注.txt', fixture.root.id, 'TODO')
  const libraryRoot = payload(await executeGlobFiles({ pattern: '**', include: 'all' }, context()))
  const paths = (libraryRoot.entries as Array<Record<string, unknown>>).map((entry) => entry.path)
  expect(paths).toEqual(['/备注.txt'])
  expect(paths.some((path) => String(path).startsWith('/__internal__'))).toBe(false)
})

it('greps internal documents and keeps the library root free of internal hits', async () => {
  const content = payload(
    await executeGrepFiles({ path: '/__internal__', pattern: 'QuickJS' }, context()),
  )
  expect(content).toMatchObject({ root: '/__internal__', internal: true, truncated: false })
  expect(content.matchCount as number).toBeGreaterThan(0)
  const matches = content.matches as Array<{ path: string; source: string; line: number }>
  // README 的技能清单也会提到 QuickJS，命中允许来自两个内部文档。
  expect(matches.every((match) => [README, CUSTOM_EFFECT_JS_SKILL].includes(match.path))).toBe(true)
  expect(matches.some((match) => match.path === CUSTOM_EFFECT_JS_SKILL)).toBe(true)
  expect(matches.every((match) => match.source === 'text')).toBe(true)
  expect(matches[0]?.line).toBeGreaterThan(0)

  const files = payload(
    await executeGrepFiles(
      { path: '/__internal__', pattern: 'QuickJS', outputMode: 'files_with_matches' },
      context(),
    ),
  )
  expect((files.files as Array<{ path: string }>).map((file) => file.path)).toEqual([
    README,
    CUSTOM_EFFECT_JS_SKILL,
  ])

  const media = payload(
    await executeGrepFiles(
      { path: '/__internal__', pattern: 'QuickJS', include: 'media' },
      context(),
    ),
  )
  expect(media).toMatchObject({ matchCount: 0, matches: [], internal: true })

  const empty = payload(await executeGrepFiles({ pattern: 'QuickJS' }, context()))
  expect(empty).toMatchObject({ matchCount: 0, root: '/' })
  expect(empty.internal).toBeUndefined()
})

it('rejects every write path under /__internal__ with internal_read_only', async () => {
  fixture.addDirectory('notes')
  fixture.addTextAsset('分镜.md', fixture.root.id, '# 分镜')

  const attempts = [
    executeWriteFile({ path: '/__internal__/note.md', content: 'x' }, context()),
    executeEditFile({ path: README, edits: [{ op: 'append', text: 'x' }] }, context()),
    executeLibraryStructure('mkdir', { path: '/__internal__/skill' }, context()),
    executeLibraryStructure('rename', { path: README, newName: 'x.md' }, context()),
    executeLibraryStructure('move', { paths: [README], targetDir: '/' }, context()),
    executeLibraryStructure('move', { paths: ['/分镜.md'], targetDir: '/__internal__' }, context()),
    executeLibraryStructure('delete', { path: README, confirm: true }, context()),
    executeCreateCustomEffect({ parentPath: '/__internal__', name: '新效果' }, context()),
  ]

  for (const result of await Promise.all(attempts)) {
    expect(result.success).toBe(false)
    expect(payload(result).code).toBe('internal_read_only')
  }
})
