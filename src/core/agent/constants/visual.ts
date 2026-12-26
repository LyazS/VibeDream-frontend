/** 单次用户提交最多携带的图片数。 */
export const AGENT_MAX_IMAGE_COUNT = 9
/** 用户上传原图允许的最大字节数。 */
export const AGENT_MAX_IMAGE_ORIGINAL_BYTES = 10 * 1024 * 1024
/** 原图允许的最大像素总数。 */
export const AGENT_MAX_IMAGE_PIXELS = 40_000_000
/** 处理后图片允许的最大边长，单位为像素。 */
export const AGENT_MAX_IMAGE_EDGE = 2048
/** 处理后图片允许的最大编码字节数。 */
export const AGENT_MAX_IMAGE_ENCODED_BYTES = 1024 * 1024

/** 涂鸦窗口、画幅留白和定稿图片共用的底色。 */
export const DOODLE_BACKGROUND = '#141416'
