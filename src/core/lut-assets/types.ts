export type LutType = '1d' | '3d'

export type LutDomain = [number, number, number]

export interface LutMetadata {
  format: 'cube'
  lutType: LutType
  size: number
  title?: string
  domainMin: LutDomain
  domainMax: LutDomain
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function parseDomain(value: unknown): LutDomain | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined
  if (!value.every(isFiniteNumber)) return undefined
  return [value[0], value[1], value[2]]
}

export function parseLutMetadata(value: unknown): LutMetadata | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (record.format !== 'cube') return undefined
  if (record.lutType !== '1d' && record.lutType !== '3d') return undefined
  if (typeof record.size !== 'number' || !Number.isSafeInteger(record.size) || record.size < 2) {
    return undefined
  }
  const domainMin = parseDomain(record.domainMin)
  const domainMax = parseDomain(record.domainMax)
  if (!domainMin || !domainMax) return undefined
  return {
    format: 'cube',
    lutType: record.lutType,
    size: record.size,
    ...(typeof record.title === 'string' && record.title ? { title: record.title } : {}),
    domainMin,
    domainMax,
  }
}
