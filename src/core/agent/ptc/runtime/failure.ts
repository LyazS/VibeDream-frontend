import { AssetFileError } from '@/core/asset/files/errors'
import { PtcError } from '../shared/protocol'
import type { RunFailure } from '../shared/sdk.generated'

const codes: Record<string, RunFailure['code']> = {
  invalid_arguments: 'invalid_arguments',
  writer_closed: 'invalid_handle',
  invalid_path: 'path_invalid',
  invalid_name: 'path_invalid',
  invalid_target: 'path_invalid',
  duplicate_item: 'path_invalid',
  invalid_move: 'path_invalid',
  state_mismatch: 'match_failed',
  directory_not_empty: 'directory_not_empty',
  root_protected: 'root_protected',
  not_ready: 'asset_not_ready',
  time_out_of_range: 'time_out_of_range',
  encoder_unavailable: 'unavailable',
  invalid_pattern: 'invalid_pattern',
  invalid_extension: 'unsupported_extension',
  name_conflict: 'path_exists',
  duplicate_name: 'path_exists',
  nested_effect: 'effect_package_invalid',
  invalid_parent: 'effect_package_invalid',
  effect_package_invalid: 'effect_package_invalid',
  internal_read_only: 'read_only',
  read_only_view: 'read_only',
  permission_denied: 'unavailable',
  input_mismatch: 'invalid_content_type',
  invalid_data: 'invalid_value',
  content_too_large: 'text_too_large',
  resource_limit: 'invalid_range',
  unsupported_format: 'unsupported_asset_type',
  is_directory: 'unsupported_asset_type',
  path_invalid: 'path_invalid',
  path_not_found: 'path_not_found',
  path_exists: 'path_exists',
  directory_not_found: 'directory_not_found',
  unsupported_extension: 'unsupported_extension',
  content_missing: 'content_missing',
  workspace_changed: 'workspace_changed',
  cancelled: 'cancelled',
  read_failed: 'read_failed',
  persistence_failed: 'persistence_failed',
}

export function asFailure(error: unknown): RunFailure {
  if (error instanceof PtcError)
    return {
      code: error.code,
      message: error.message,
      ...error.issue,
      ...(error.details && { details: error.details }),
    }
  if (error instanceof Error && 'toolCode' in error && typeof error.toolCode === 'string') {
    const serviceCodes: Record<string, RunFailure['code']> = {
      invalid_group: 'group_not_supported',
      group_not_supported: 'group_not_supported',
      item_type_unsupported: 'unsupported_clip_type',
      match_failed: 'match_failed',
      clip_not_found: 'clip_not_found',
      clip_changed: 'clip_changed',
      invalid_patch_path: 'invalid_property',
      effect_param_not_found: 'invalid_property',
      effect_slot_source_invalid: 'invalid_binding',
      time_out_of_range: 'time_out_of_range',
      invalid_arguments: 'invalid_arguments',
    }
    return { code: serviceCodes[error.toolCode] ?? 'invalid_value', message: error.message }
  }
  if (error instanceof AssetFileError)
    return { code: codes[error.code] ?? 'internal_error', message: error.message }
  return { code: 'internal_error', message: '编辑器操作失败，请重新读取工程状态' }
}
