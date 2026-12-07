import {
  SfntValidationError,
  type SfntMetadata,
  type SfntTableRecord,
  type SfntValidationResult,
} from './types'

const REQUIRED_TABLES = ['head', 'hhea', 'maxp', 'cmap', 'name'] as const
const REQUIRED_TTF_TABLES = ['glyf', 'loca'] as const
const REQUIRED_OTF_TABLES = ['CFF ', 'CFF2'] as const
const HEAD_MAGIC = 0x5f0f3cf5
const MAX_TABLE_COUNT = 4096

function readTag(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  )
}

function decodeName(
  bytes: Uint8Array,
  view: DataView,
  recordOffset: number,
  stringOffset: number,
): string {
  const platformId = view.getUint16(recordOffset)
  const length = view.getUint16(recordOffset + 8)
  const offset = view.getUint16(recordOffset + 10)
  const start = stringOffset + offset
  const end = start + length
  if (end > bytes.length) return ''

  if (platformId === 0 || platformId === 3) {
    const codes: number[] = []
    for (let index = start; index + 1 < end; index += 2) {
      codes.push(view.getUint16(index))
    }
    return String.fromCharCode(...codes).replace(/\u0000/g, '').trim()
  }

  return new TextDecoder('latin1').decode(bytes.subarray(start, end)).replace(/\u0000/g, '').trim()
}

function readNameTable(
  bytes: Uint8Array,
  view: DataView,
  table: SfntTableRecord,
): Map<number, string> {
  const tableEnd = table.offset + table.length
  if (table.length < 6) throw new SfntValidationError('字体 name 表长度不足')
  const count = view.getUint16(table.offset + 2)
  const stringOffset = table.offset + view.getUint16(table.offset + 4)
  if (table.offset + 6 + count * 12 > tableEnd || stringOffset > tableEnd) {
    throw new SfntValidationError('字体 name 表越界')
  }

  const names = new Map<number, string>()
  for (let index = 0; index < count; index += 1) {
    const recordOffset = table.offset + 6 + index * 12
    const nameId = view.getUint16(recordOffset + 6)
    if (names.has(nameId)) continue
    const value = decodeName(bytes, view, recordOffset, stringOffset)
    if (value) names.set(nameId, value)
  }
  return names
}

/**
 * Validates a standalone SFNT container and reads the metadata needed for
 * library presentation. The same parser will back runtime font decoding.
 */
export function validateStandaloneSfnt(bytes: Uint8Array, expected: 'ttf' | 'otf'): SfntValidationResult {
  if (bytes.byteLength < 12) throw new SfntValidationError('字体文件过短')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const flavorWord = view.getUint32(0)
  const flavor =
    flavorWord === 0x4f54544f
      ? 'otf'
      : flavorWord === 0x00010000 || flavorWord === 0x74727565
        ? 'ttf'
        : null
  if (!flavor) throw new SfntValidationError('字体文件头不是 TTF 或 OTF')
  if (flavor !== expected) throw new SfntValidationError(`字体文件头与格式不一致: ${expected}`)

  const tableCount = view.getUint16(4)
  if (tableCount === 0 || tableCount > MAX_TABLE_COUNT) {
    throw new SfntValidationError('字体表数量无效')
  }
  const directoryEnd = 12 + tableCount * 16
  if (directoryEnd > bytes.byteLength) throw new SfntValidationError('字体表目录被截断')

  const tables = new Map<string, SfntTableRecord>()
  for (let index = 0; index < tableCount; index += 1) {
    const recordOffset = 12 + index * 16
    const tag = readTag(view, recordOffset)
    const offset = view.getUint32(recordOffset + 8)
    const length = view.getUint32(recordOffset + 12)
    if (tables.has(tag)) throw new SfntValidationError(`字体表重复: ${tag}`)
    if (offset < 12 || offset + length > bytes.byteLength) {
      throw new SfntValidationError(`字体表越界: ${tag}`)
    }
    if (length === 0) throw new SfntValidationError(`字体表为空: ${tag}`)
    tables.set(tag, { tag, offset, length })
  }

  for (const tag of REQUIRED_TABLES) {
    if (!tables.has(tag)) throw new SfntValidationError(`字体缺少必要表: ${tag}`)
  }

  const shapeTables = expected === 'ttf' ? REQUIRED_TTF_TABLES : REQUIRED_OTF_TABLES
  if (!shapeTables.some((tag) => tables.has(tag))) {
    throw new SfntValidationError(`字体缺少字形表: ${shapeTables.join(' / ')}`)
  }

  const head = tables.get('head')!
  if (head.length < 54) throw new SfntValidationError('字体 head 表长度不足')
  if (view.getUint32(head.offset + 12) !== HEAD_MAGIC) {
    throw new SfntValidationError('字体 head 表 magic 无效')
  }
  const unitsPerEm = view.getUint16(head.offset + 18)
  if (unitsPerEm < 16 || unitsPerEm > 16384) {
    throw new SfntValidationError('字体 unitsPerEm 超出范围')
  }

  const hhea = tables.get('hhea')!
  if (hhea.length < 36) throw new SfntValidationError('字体 hhea 表长度不足')

  const maxp = tables.get('maxp')!
  if (maxp.length < 6) throw new SfntValidationError('字体 maxp 表长度不足')
  const glyphCount = view.getUint16(maxp.offset + 4)
  if (glyphCount === 0) throw new SfntValidationError('字体不包含 glyph')

  const cmap = tables.get('cmap')!
  if (cmap.length < 4 || view.getUint16(cmap.offset + 2) === 0) {
    throw new SfntValidationError('字体 cmap 表无效')
  }

  const name = tables.get('name')!
  const names = readNameTable(bytes, view, name)
  const weightTable = tables.get('OS/2')
  const weight =
    weightTable && weightTable.length >= 6 ? view.getUint16(weightTable.offset + 4) : undefined
  const macStyle = view.getUint16(head.offset + 44)
  const metadata: SfntMetadata = {
    fontFamily: names.get(16) ?? names.get(1),
    subfamily: names.get(17) ?? names.get(2),
    weight: weight && weight > 0 ? weight : undefined,
    style: (macStyle & 0x0002) !== 0 ? 'italic' : 'normal',
    unitsPerEm,
    glyphCount,
  }

  return { ok: true, flavor, tables, metadata }
}