export class AssetFileError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

export function checkBudget(bytes: number, available: number) {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || !(bytes <= available))
    throw new AssetFileError('resource_limit', '可用资源不足')
}

/** 浏览器存储错误可能由文件系统适配器包装，沿 cause 保留原始失败类型。 */
export function storageErrorCode(error: unknown) {
  for (let depth = 0; error instanceof Error && depth < 6; depth++, error = error.cause) {
    if (error instanceof AssetFileError) return error.code
    if (error.name === 'QuotaExceededError') return 'resource_limit'
    if (error.name === 'AbortError') return 'cancelled'
    if (
      error.name === 'NotAllowedError' ||
      error.name === 'SecurityError' ||
      ('code' in error && error.code === 'PERMISSION_DENIED')
    )
      return 'permission_denied'
  }
  return 'persistence_failed'
}
