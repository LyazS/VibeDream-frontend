import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure } from './libraryEditShared'
import { createEffectDirectory } from '@/core/asset/files/createCustomEffect'
export async function executeCreateCustomEffect(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    return buildToolSuccess('create_custom_effect', await createEffectDirectory(args, context))
  } catch (error) {
    return buildLibraryToolFailure('create_custom_effect', error)
  }
}

export const createCustomEffectTool: ToolDefinition = {
  name: 'create_custom_effect',
  execute: executeCreateCustomEffect,
} as ToolDefinition
