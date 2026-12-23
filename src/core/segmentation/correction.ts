/** 当前帧像素只传给修正预览和每个方向的起始帧，普通传播帧复用模型记忆。 */
export interface MaskPrior {
  kind: 'add' | 'subtract' | 'anchor'
  alpha: Uint8Array
}

/** 区域由点选模型生成。只修改本次选中的像素，保留原图层供取消、撤销和重试。 */
export function applyCorrection(region: Uint8Array, prior: MaskPrior) {
  if (region.length !== prior.alpha.length || prior.kind === 'anchor')
    throw Error('蒙版修正区域无效')
  const value = prior.kind === 'add' ? 255 : 0
  for (let i = 0; i < region.length; i++) {
    region[i] = region[i] ? value : prior.alpha[i]
  }
  return region
}

/** 记忆编码器接受低分辨率 logits。按像素覆盖率缩小确认帧，避免直接采样遗漏细小区域。 */
export function anchorLogits(alpha: Uint8Array, width: number, height: number, side: number) {
  if (alpha.length !== width * height) throw Error('蒙版起点尺寸错误')
  const logits = new Float32Array(side * side)
  for (let y = 0; y < height; y++) {
    const row = Math.floor(((y + 0.5) * side) / height) * side
    for (let x = 0; x < width; x++) {
      logits[row + Math.floor(((x + 0.5) * side) / width)] += alpha[y * width + x] * 2 - 255
    }
  }
  // 小于模型网格的画面也要填满输入，空单元取对应的源像素。
  for (let i = 0; i < logits.length; i++) {
    if (logits[i] === 0) {
      const x = Math.floor((((i % side) + 0.5) * width) / side)
      const y = Math.floor(((Math.floor(i / side) + 0.5) * height) / side)
      logits[i] = alpha[y * width + x] * 2 - 255
    }
    logits[i] = logits[i] > 0 ? 1 : -1
  }
  // 细小主体可能在所有单元中都不足一半。此时至少保留一个确实含前景的单元。
  if (!logits.includes(1)) {
    const first = alpha.indexOf(255)
    if (first >= 0) {
      const x = Math.floor((((first % width) + 0.5) * side) / width)
      const y = Math.floor(((Math.floor(first / width) + 0.5) * side) / height)
      logits[y * side + x] = 1
    }
  }
  return logits
}

/**
 * 单个主体记忆在两块分离的选区之间容易只跟住一块。
 * 在记忆网格上按补选点分出八连通区域，没点过的原选区保留为同一组。
 */
export function splitAnchor(
  logits: Float32Array,
  side: number,
  prompts: { x: number; y: number; label: number }[],
) {
  const rest = logits.slice()
  const groups: Float32Array[] = []
  for (const [index, prompt] of prompts.entries()) {
    let { x, y } = prompt
    const corner = prompts[index + 1]
    if (prompt.label === 2 && corner?.label === 3) {
      x = (x + corner.x) / 2
      y = (y + corner.y) / 2
    } else if (prompt.label !== 1) continue
    const start =
      Math.min(side - 1, Math.floor(y * side)) * side + Math.min(side - 1, Math.floor(x * side))
    if (rest[start] <= 0) continue
    const queue = [start]
    rest[start] = -1
    for (const cell of queue) {
      const cx = cell % side
      const cy = Math.floor(cell / side)
      for (let row = Math.max(0, cy - 1); row <= Math.min(side - 1, cy + 1); row++) {
        for (let col = Math.max(0, cx - 1); col <= Math.min(side - 1, cx + 1); col++) {
          const i = row * side + col
          if (rest[i] > 0) {
            rest[i] = -1
            queue.push(i)
          }
        }
      }
    }
    const group = new Float32Array(logits.length).fill(-1)
    for (const i of queue) group[i] = 1
    groups.push(group)
  }
  if (!groups.length) return [logits]
  // 极少量孤立的网格点不额外启动一条跟踪。
  if (rest.reduce((n, v) => n + Number(v > 0), 0) >= 4) groups.push(rest)
  else for (let i = 0; i < rest.length; i++) if (rest[i] > 0) groups[0][i] = 1
  return groups
}

/** 从确认区域内部取一个前景点，用于还原相应的主体指针，不写入用户标注。 */
export function foregroundPoint(logits: Float32Array, side: number) {
  let longest = 0
  let point
  for (let y = 0; y < side; y++) {
    let length = 0
    for (let x = 0; x < side; x++) {
      length = logits[y * side + x] > 0 ? length + 1 : 0
      if (length > longest) {
        longest = length
        point = { x: (x + 1 - length / 2) / side, y: (y + 0.5) / side, label: 1 }
      }
    }
  }
  return point
}
