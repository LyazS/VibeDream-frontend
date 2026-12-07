import type { LutDomain, LutMetadata, LutType } from './types'

export const CUBE_LUT_MAX_BYTES = 32 * 1024 * 1024

const MAX_3D_SIZE = 256
const MAX_1D_SIZE = 65536

interface ParsedCube {
  metadata: LutMetadata
  values?: Float32Array
}

function parseDomainLine(value: string, lineNumber: number, label: string): LutDomain {
  const parts = value.trim().split(/\s+/)
  if (parts.length !== 3) throw new Error(`LUT ${label} 需要 3 个数值（第 ${lineNumber} 行）`)
  const numbers = parts.map(Number)
  if (numbers.some((number) => !Number.isFinite(number))) {
    throw new Error(`LUT ${label} 包含无效数值（第 ${lineNumber} 行）`)
  }
  return [numbers[0]!, numbers[1]!, numbers[2]!]
}

function parseTitle(value: string): string | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const quoted = /^"(.*)"$/.exec(trimmed)
  const title = (quoted ? quoted[1]! : trimmed).trim()
  return title || undefined
}

function parseCubeLutFile(bytes: Uint8Array, collectValues: boolean): ParsedCube {
  if (bytes.byteLength === 0) throw new Error('LUT 文件为空')
  if (bytes.byteLength > CUBE_LUT_MAX_BYTES) {
    throw new Error('LUT 文件超过 32 MB 限制')
  }

  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('LUT 文件不是有效的 UTF-8 文本')
  }
  if (text.includes('\u0000')) throw new Error('LUT 文件包含二进制 NUL 字节')
  text = text.replace(/^\uFEFF/, '')

  let size3d: number | undefined
  let size1d: number | undefined
  let title: string | undefined
  let domainMin: LutDomain = [0, 0, 0]
  let domainMax: LutDomain = [1, 1, 1]
  let dataLineCount = 0
  const values: number[] | undefined = collectValues ? [] : undefined

  text.split(/\r?\n/).forEach((rawLine, index) => {
    const lineNumber = index + 1
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) return

    const size3dMatch = /^LUT_3D_SIZE\s+(\d+)$/i.exec(line)
    if (size3dMatch) {
      if (size3d !== undefined) throw new Error(`LUT_3D_SIZE 重复（第 ${lineNumber} 行）`)
      size3d = Number(size3dMatch[1])
      return
    }

    const size1dMatch = /^LUT_1D_SIZE\s+(\d+)$/i.exec(line)
    if (size1dMatch) {
      if (size1d !== undefined) throw new Error(`LUT_1D_SIZE 重复（第 ${lineNumber} 行）`)
      size1d = Number(size1dMatch[1])
      return
    }

    if (/^TITLE\b/i.test(line)) {
      title = parseTitle(line.replace(/^TITLE\b/i, ''))
      return
    }

    const domainMinMatch = /^DOMAIN_MIN\b/i.exec(line)
    if (domainMinMatch) {
      domainMin = parseDomainLine(line.slice(domainMinMatch[0].length), lineNumber, 'DOMAIN_MIN')
      return
    }

    const domainMaxMatch = /^DOMAIN_MAX\b/i.exec(line)
    if (domainMaxMatch) {
      domainMax = parseDomainLine(line.slice(domainMaxMatch[0].length), lineNumber, 'DOMAIN_MAX')
      return
    }

    if (/^[A-Za-z_]/.test(line)) {
      // 容忍扩展头字段；真正决定格式的是尺寸和数据行数。
      return
    }

    const numbers = line.split(/\s+/).map(Number)
    if (numbers.length !== 3 || numbers.some((value) => !Number.isFinite(value))) {
      throw new Error(`LUT 数据行无效（第 ${lineNumber} 行）`)
    }
    values?.push(numbers[0]!, numbers[1]!, numbers[2]!)
    dataLineCount += 1
  })

  if (size3d !== undefined && size1d !== undefined) {
    throw new Error('LUT 不能同时声明 1D 和 3D 尺寸')
  }
  let lutType: LutType
  let size: number
  if (size3d !== undefined) {
    if (size3d < 2 || size3d > MAX_3D_SIZE) {
      throw new Error(`LUT_3D_SIZE 超出范围（2–${MAX_3D_SIZE}）`)
    }
    lutType = '3d'
    size = size3d
  } else if (size1d !== undefined) {
    if (size1d < 2 || size1d > MAX_1D_SIZE) {
      throw new Error(`LUT_1D_SIZE 超出范围（2–${MAX_1D_SIZE}）`)
    }
    lutType = '1d'
    size = size1d
  } else {
    throw new Error('LUT 缺少 LUT_3D_SIZE 或 LUT_1D_SIZE')
  }

  const expectedLines = lutType === '3d' ? size ** 3 : size
  if (dataLineCount !== expectedLines) {
    throw new Error(`LUT 数据行数不匹配: 期望 ${expectedLines}，实际 ${dataLineCount}`)
  }
  if (domainMin.some((value, index) => value > domainMax[index]!)) {
    throw new Error('LUT DOMAIN_MIN 不能大于 DOMAIN_MAX')
  }

  return {
    metadata: {
      format: 'cube',
      lutType,
      size,
      ...(title ? { title } : {}),
      domainMin,
      domainMax,
    },
    ...(values ? { values: new Float32Array(values) } : {}),
  }
}

/**
 * Parses an Adobe Cube LUT header and validates its data structure without
 * retaining the LUT samples.
 */
export function parseCubeLut(bytes: Uint8Array): LutMetadata {
  return parseCubeLutFile(bytes, false).metadata
}

/** Parses a Cube LUT and returns the RGB samples in red-fastest order. */
export function parseCubeLutValues(bytes: Uint8Array): {
  metadata: LutMetadata
  values: Float32Array
} {
  const parsed = parseCubeLutFile(bytes, true)
  return { metadata: parsed.metadata, values: parsed.values! }
}
