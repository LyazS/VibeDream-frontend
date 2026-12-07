import { describe, expect, it } from 'vitest'
import {
  PROJECT_FORMAT_VERSION,
  SUPPORTED_PROJECT_FORMAT_VERSIONS,
  isSupportedProjectFormatVersion,
} from '@/core/project'

describe('project format 4.0.0', () => {
  it('accepts only the current format without migration', () => {
    expect(PROJECT_FORMAT_VERSION).toBe('4.0.0')
    expect(SUPPORTED_PROJECT_FORMAT_VERSIONS).toEqual(['4.0.0'])
    expect(isSupportedProjectFormatVersion(PROJECT_FORMAT_VERSION)).toBe(true)
  })

  it.each(['3.1.0', '3.0.0', '2.9.0', undefined, null] as const)(
    'rejects unsupported project version %j',
    (version) => {
      expect(isSupportedProjectFormatVersion(version)).toBe(false)
    },
  )
})
