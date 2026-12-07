/**
 * MSDF 文字图集的公共契约。
 *
 * 构建期（`RenderGraphBuilder.font`）和运行期（`TextRenderer`）必须使用同一组常量：
 * 构建期只按自己的规则校验、运行期再按 GPU 上限重新解释 `pageSize`，会出现
 * 「包能通过校验，但一绘制文字就抛错」的契约裂缝。
 */

/** 单个字形在 MSDF 图集里的方格边长（像素）。 */
export const MSDF_GLYPH_CELL_SIZE = 64

/** MSDF 距离场像素范围，写入着色器。 */
export const MSDF_PIXEL_RANGE = 8

export const MSDF_DEFAULT_ATLAS_PAGE_SIZE = 2048

export const MSDF_DEFAULT_ATLAS_PADDING = 2

/** 所有图集页合计的 RGBA8 显存上限；没有它，长文本可以把显存吃到 OOM。 */
export const MSDF_MAX_ATLAS_BYTES = 64 * 1024 * 1024

/** 图集最小边长；再小就放不下一个字形方格。 */
export const MSDF_MIN_ATLAS_PAGE_SIZE = 32

/** 一段文字/字形串允许的最大字符数，与上面的显存预算配套。 */
export const MSDF_MAX_TEXT_CHARACTERS = 2048

export interface MsdfAtlasLayout {
  pageSize: number
  padding: number
}

/**
 * 校验并补全图集参数。构建期与运行期共用，保证两边接受和拒绝的参数一致。
 */
export function resolveMsdfAtlasLayout(
  id: string,
  atlas?: { pageSize?: number; padding?: number },
): MsdfAtlasLayout {
  const pageSize = atlas?.pageSize ?? MSDF_DEFAULT_ATLAS_PAGE_SIZE
  const padding = atlas?.padding ?? MSDF_DEFAULT_ATLAS_PADDING

  if (!Number.isInteger(pageSize) || pageSize < MSDF_MIN_ATLAS_PAGE_SIZE) {
    throw new Error(`Font ${id} atlas.pageSize 必须是 >= ${MSDF_MIN_ATLAS_PAGE_SIZE} 的整数`)
  }
  if (!Number.isInteger(padding) || padding < 1) {
    throw new Error(`Font ${id} atlas.padding 必须是正整数`)
  }
  if (MSDF_GLYPH_CELL_SIZE + padding * 2 > pageSize) {
    throw new Error(
      `Font ${id} atlas.pageSize 至少要容纳 ${MSDF_GLYPH_CELL_SIZE}px 字形与 padding，当前 ${pageSize}`,
    )
  }

  return { pageSize, padding }
}
