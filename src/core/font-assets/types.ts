export type FontAssetFormatId = 'font.ttf' | 'font.otf'
export type FontAssetExtension = '.ttf' | '.otf'

export interface FontAssetMetadata {
  fontFamily?: string
  subfamily?: string
  weight?: number
  style?: 'normal' | 'italic'
}

export interface SfntMetadata extends FontAssetMetadata {
  unitsPerEm: number
  glyphCount: number
}

export interface SfntTableRecord {
  tag: string
  offset: number
  length: number
}

export interface SfntValidationResult {
  ok: true
  flavor: 'ttf' | 'otf'
  tables: Map<string, SfntTableRecord>
  metadata: SfntMetadata
}

export class SfntValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SfntValidationError'
  }
}