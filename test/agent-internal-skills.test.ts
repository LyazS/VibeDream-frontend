/** Agent 内部目录：`/__internal__/` 只读技能文档。 */

import { expect, it, vi } from 'vitest'
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: vi.fn() }))
vi.mock('@/core/asset/storage', () => ({ assetStorageService: {} }))
vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))

import {
  isInternalPath,
  listInternalDescendants,
  resolveInternalEntry,
} from '@/core/agent/skills/internalLibrary'
const README = '/__internal__/README.md'
const CUSTOM_EFFECT_JS_SKILL = '/__internal__/skills/custom-effect-js/SKILL.md'
const CLIP_PROPERTIES_SKILL = '/__internal__/skills/clip-properties/SKILL.md'

const SEGMENTATION = '/__internal__/skills/segmentation'
const SEGMENTATION_FILES = [
  SEGMENTATION + '/SKILL.md',
  SEGMENTATION + '/multi-subject.md',
  SEGMENTATION + '/troubleshooting.md',
]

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
