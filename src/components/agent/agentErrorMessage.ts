const errorKeys: Readonly<Record<string, string>> = {
  CONNECTION_FAILED: 'connectionFailed',
  CONNECTION_LOST: 'connectionLost',
  CONNECTION_TIMEOUT: 'timeout',
  HEARTBEAT_TIMEOUT: 'connectionLost',
  MODEL_CALL_TIMEOUT: 'timeout',
  CANCEL_TIMEOUT: 'timeout',
  MODEL_CALL_BUSY: 'busy',
  MODEL_CALL_CANCELLED: 'cancelled',
  MODEL_CALL_INTERRUPTED: 'interrupted',
  MODEL_CALL_ALREADY_EXISTS: 'callConflict',
  MODEL_CALL_ID_CONFLICT: 'callConflict',
  MODEL_PROVIDER_FAILED: 'modelFailed',
  MODEL_RESPONSE_INVALID: 'modelFailed',
  AI_UNAVAILABLE: 'modelFailed',
  AI_REJECTED: 'modelFailed',
  AI_INVALID_RESPONSE: 'modelFailed',
  AI_INVALID_CHAT_RESPONSE: 'modelFailed',
  AI_USAGE_INVALID: 'modelFailed',
  AI_INVALID_REQUEST: 'requestInvalid',
  AI_API_KEY_MISSING: 'unavailable',
  AGENT_UPSTREAM_UNAUTHORIZED: 'providerKey',
  AGENT_IMAGE_REFERENCE_INVALID: 'imageExpired',
  AGENT_IMAGE_STORE_UNAVAILABLE: 'imageStore',
  AGENT_IMAGE_BUDGET_EXCEEDED: 'imageBudget',
  AGENT_UPSTREAM_PAYLOAD_TOO_LARGE: 'imageBudget',
  AGENT_UPSTREAM_FORBIDDEN: 'providerDenied',
  AGENT_UPSTREAM_RATE_LIMITED: 'rateLimit',
  AGENT_UPLOAD_RATE_LIMITED: 'rateLimit',
  AI_ENDPOINT_INVALID: 'unavailable',
  AI_MODEL_NOT_CONFIGURED: 'unavailable',
  AI_MODEL_CONFIG_INVALID: 'unavailable',
  AI_ROUTE_CONFIG_INVALID: 'unavailable',
  AI_PROVIDER_NOT_REGISTERED: 'unavailable',
  AI_UNSUPPORTED_OPERATION: 'unavailable',
  AI_UNSUPPORTED_CAPABILITY: 'unavailable',
  IDENTITY_INVALID: 'loginRequired',
  IDENTITY_CHANGED: 'loginRequired',
  UNAUTHENTICATED: 'loginRequired',
  INSUFFICIENT_BALANCE: 'insufficientBalance',
  ACCOUNT_DISABLED: 'accountDisabled',
  AGENT_PROVIDER_CHANGED: 'providerChanged',
  AGENT_IMAGES_UNSUPPORTED: 'imagesUnsupported',
  AGENT_IMAGE_URL_EXPIRED: 'imageExpired',
  AGENT_IMAGE_UPLOAD_FAILED: 'imageUploadFailed',
  AGENT_IMAGE_REQUIRED: 'imageRequired',
  AGENT_IMAGE_SOURCE_MISSING: 'imageSourceMissing',
  AGENT_IMAGE_RECORD_MISSING: 'imageRecordMissing',
  AGENT_NOT_CONFIGURED: 'unavailable',
  AGENT_BILLING_CONFIG_INVALID: 'unavailable',
  AGENT_BILLING_PRICE_MISSING: 'unavailable',
  PROTOCOL_INVALID: 'protocolInvalid',
  PROTOCOL_VERSION_UNSUPPORTED: 'protocolInvalid',
  REQUEST_INVALID: 'requestInvalid',
  PROJECT_ID_INVALID: 'projectNotReady',
  PROJECT_NOT_READY: 'projectNotReady',
  ORIGIN_NOT_ALLOWED: 'originNotAllowed',
  AGENT_SESSION_CONFLICT: 'sessionConflict',
  QuotaExceededError: 'storageQuotaExceeded',
}

/** 保留浏览器的存储配额错误名，不依赖各浏览器返回的错误文案。 */
export function getAgentErrorCode(error: unknown): string {
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')
    return error.code
  if (error instanceof Error)
    return error.name === 'QuotaExceededError' ? error.name : error.message
  return ''
}

/** 保留原始诊断信息，只翻译界面上展示的消息。 */
export function getAgentErrorKey(
  error: unknown,
  fallback = 'aiPanel.errors.requestFailed',
): string {
  const code = getAgentErrorCode(error)
  const key = Object.prototype.hasOwnProperty.call(errorKeys, code) ? errorKeys[code] : undefined
  return key ? `aiPanel.errors.${key}` : fallback
}
