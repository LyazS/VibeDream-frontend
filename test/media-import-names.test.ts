import { expect, it } from 'vitest'
import {
  isLibraryNameReserved,
  withLibraryNameReservation,
} from '../src/core/directory/libraryLock'

it('keeps a pending library name reserved until the async commit finishes', async () => {
  const commit = withLibraryNameReservation('p1', 'root', 'clip.mp4', async () => {
    expect(isLibraryNameReserved('p1', 'root', 'CLIP.MP4')).toBe(true)
    await Promise.resolve()
    expect(isLibraryNameReserved('p1', 'root', 'clip.mp4')).toBe(true)
  })

  expect(isLibraryNameReserved('p1', 'root', 'clip.mp4')).toBe(true)
  await commit
  expect(isLibraryNameReserved('p1', 'root', 'clip.mp4')).toBe(false)
})
