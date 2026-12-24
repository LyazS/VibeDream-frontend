/** 片段按完整宽度绘制，标题从两端扣除视口外的部分。 */
export function getClipHorizontalStyle(left: number, right: number, viewportWidth: number) {
  const width = Math.max(right - left, 20)
  return {
    left: `${left}px`,
    width: `${width}px`,
    '--clip-hidden-left': `${Math.max(0, -left)}px`,
    '--clip-hidden-right': `${Math.max(0, left + width - viewportWidth)}px`,
  }
}
