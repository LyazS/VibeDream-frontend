import { describe, expect, it } from 'vitest'
import {
  allocateCopyName,
  allocateDirectoryCopyName,
  getLibraryNameKey,
  normalizeLibraryName,
} from '../src/core/directory/libraryName'

describe('library name rules', () => {
  it('normalizes whitespace and Unicode composition before comparing names', () => {
    expect(normalizeLibraryName('  e\u0301  ')).toBe('é')
    expect(getLibraryNameKey('  Clip.MP4 ')).toBe(getLibraryNameKey('clip.mp4'))
  })

  it('allocates copy names with the extension before the copy suffix', () => {
    expect(allocateCopyName('clip.mp4', new Set(['clip.mp4']))).toBe('clip (2).mp4')
    expect(
      allocateCopyName('clip.mp4', new Set(['clip.mp4', 'clip (2).mp4', 'clip (4).mp4'])),
    ).toBe('clip (5).mp4')
  })

  it('uses the full folder name when the name contains dots', () => {
    expect(allocateDirectoryCopyName('素材.v2', new Set(['素材.v2']))).toBe('素材.v2 (2)')
    expect(
      allocateDirectoryCopyName('素材.v2', new Set(['素材.v2', '素材.v2 (2)'])),
    ).toBe('素材.v2 (3)')
  })

  it('keeps different file extensions distinct and compares folders with the same rule', () => {
    expect(allocateCopyName('clip.mov', new Set(['clip.mp4']))).toBe('clip.mov')
    expect(allocateDirectoryCopyName('Shots', new Set(['shots']))).toBe('Shots (2)')
  })
})
