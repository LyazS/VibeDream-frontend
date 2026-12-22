import type { ClipPropertyGroupId } from './catalog'

export interface PropertySchema {
  target: ClipPropertyGroupId
  valueFields: readonly string[]
  normalize: (value: unknown) => Record<string, number>
}

function assertFiniteNumber(value: unknown, propertyId: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${propertyId} requires a finite numeric value`)
  }
  return value
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function assertFiniteNumberRecord(
  value: unknown,
  allowedFields: readonly string[],
  propertyId: string,
): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${propertyId} requires finite numeric patch values`)
  }

  const entries = Object.entries(value)
  if (
    entries.length === 0 ||
    !entries.every(
      ([key, entryValue]) => allowedFields.includes(key) && Number.isFinite(entryValue),
    )
  ) {
    throw new Error(`${propertyId} requires finite numeric patch values`)
  }

  return value as Record<string, number>
}

export const visualRotationSchema: PropertySchema = {
  target: 'visual',
  valueFields: ['rotation'],
  normalize: (value) => ({
    rotation: assertFiniteNumber(value, 'visual.rotation'),
  }),
}

export const visualPositionSchema: PropertySchema = {
  target: 'visual',
  valueFields: ['x', 'y'],
  normalize: (value) => assertFiniteNumberRecord(value, ['x', 'y'], 'visual.position'),
}

export const visualSizeSchema: PropertySchema = {
  target: 'visual',
  valueFields: ['width', 'height'],
  normalize: (value) => assertFiniteNumberRecord(value, ['width', 'height'], 'visual.size'),
}

export const visualBlendIntensitySchema: PropertySchema = {
  target: 'visual',
  valueFields: ['blendIntensity'],
  normalize: (value) => ({
    blendIntensity: clamp(assertFiniteNumber(value, 'visual.blendIntensity'), 0, 1),
  }),
}

export const audioVolumeSchema: PropertySchema = {
  target: 'audio',
  valueFields: ['volume'],
  normalize: (value) => ({
    volume: clamp(assertFiniteNumber(value, 'audio.volume'), 0, 1),
  }),
}
