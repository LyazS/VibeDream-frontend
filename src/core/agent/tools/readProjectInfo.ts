import type { ToolDefinition } from './types'
import { buildToolError, buildToolSuccess } from './utils/result'
import { getCurrentProjectInfo } from './projectInfoShared'

export async function executeReadProjectInfo(args: Record<string, unknown>) {
  try {
    void args
    const projectInfo = getCurrentProjectInfo()
    return buildToolSuccess('read_project_info', projectInfo)
  } catch (error) {
    return buildToolError(
      'read_project_info',
      'internal_error',
      error instanceof Error ? error.message : String(error),
    )
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 project.get。 */
export const readProjectInfoTool: ToolDefinition = {
  name: 'read_project_info',
  execute: executeReadProjectInfo,
} as ToolDefinition
