export interface MaskPrior {
  kind: 'anchor'
  alpha: Uint8Array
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
