/**
 * 旧模式的工具注册表，保留原执行器供兼容和回归使用。
 * 新能力通过 PTC SDK 调用领域服务。
 */

import { addTrackTool } from './addTrack'
import { patchClipKeyframeTool } from './patchClipKeyframe'
import { listTracksTool } from './listTracks'
import { modifyProjectInfoTool } from './modifyProjectInfo'
import { viewZoomTool, markPointTool } from './viewDetail'
import { viewMediaTool } from './viewMedia'
import { viewTimelineTool } from './viewTimeline'
import { moveClipTool } from './moveClip'
import { moveTrackTool } from './moveTrack'
import { updateTrackPropertiesTool } from './updateTrackProperties'
import { readClipKeyframeTool } from './readClipKeyframe'
import { readProjectInfoTool } from './readProjectInfo'
import { readTracksTool } from './readTracks'
import { readItemTool } from './readItem'
import { updateItemTool } from './updateItem'
import { removeItemTool } from './removeItem'
import { removeTrackTool } from './removeTrack'
import { detectScenesTool } from './detectScenes'
import { splitClipTool } from './splitClip'
import { trimClipTool } from './trimClip'
import { resizeEffectTool } from './resizeEffect'
import { writeClipKeyframeTool } from './writeClipKeyframe'
import { readFileTool } from './readFile'
import { writeFileTool } from './writeFile'
import { editFileTool } from './editFile'
import { globFilesTool } from './globFiles'
import { grepFilesTool } from './grepFiles'
import { deleteTool, mkdirTool, moveTool, renameTool } from './libraryStructure'
import { createCustomEffectTool } from './createCustomEffect'
import { compileEffectTool } from './compileEffect'
import { insertAssetTool } from './insertAsset'
import { importAssetTool } from './importAsset'
import type { ToolDefinition, ToolExecutionContext, ToolResult } from './types'

// 工具存储
const tools = new Map<string, ToolDefinition>()

function logToolExecution(params: {
  name: string
  args: Record<string, unknown>
  context: ToolExecutionContext
  success: boolean
  result?: string
  error?: string
}): void {
  const { name, args, context, success, result, error } = params
  const lines = [
    `[AgentTool] ${success ? 'execution result' : 'execution failed'}`,
    `tool: ${name}`,
    `toolCallId: ${context.toolCallId}`,
    `success: ${success}`,
    `args: ${JSON.stringify(args, null, 2)}`,
  ]

  if (result !== undefined) {
    lines.push(`result:\n${result}`)
  }

  if (error !== undefined) {
    lines.push(`error: ${error}`)
  }

  const message = lines.join('\n')

  if (success) {
    console.log(message)
    return
  }

  console.error(message)
}

/**
 * 注册工具（内部使用）
 */
function registerTool(tool: ToolDefinition): void {
  tools.set(tool.name, tool)
}

// 注册内置工具
registerTool(addTrackTool)
registerTool(patchClipKeyframeTool)
registerTool(listTracksTool)
registerTool(readProjectInfoTool)
registerTool(modifyProjectInfoTool)
registerTool(viewMediaTool)
registerTool(viewTimelineTool)
registerTool(viewZoomTool)
registerTool(markPointTool)
registerTool(moveClipTool)
registerTool(moveTrackTool)
registerTool(updateTrackPropertiesTool)
registerTool(readClipKeyframeTool)
registerTool(readTracksTool)
registerTool(readItemTool)
registerTool(updateItemTool)
registerTool(removeItemTool)
registerTool(removeTrackTool)
registerTool(detectScenesTool)
registerTool(splitClipTool)
registerTool(trimClipTool)
registerTool(resizeEffectTool)
registerTool(writeClipKeyframeTool)
registerTool(readFileTool)
registerTool(writeFileTool)
registerTool(editFileTool)
registerTool(globFilesTool)
registerTool(grepFilesTool)
registerTool(mkdirTool)
registerTool(renameTool)
registerTool(moveTool)
registerTool(deleteTool)
registerTool(createCustomEffectTool)
registerTool(compileEffectTool)
registerTool(insertAssetTool)
registerTool(importAssetTool)

/** @deprecated 仅供旧 ToolRuntime 执行已废弃的工具。 */
export function executeTool(
  name: string,
  args: Record<string, unknown>,
  context: ToolExecutionContext,
): Promise<ToolResult> {
  const tool = tools.get(name)
  if (!tool) {
    logToolExecution({
      name,
      args,
      context,
      success: false,
      error: `未找到工具: ${name}`,
    })
    return Promise.resolve({
      success: false,
      output: '',
      error: `未找到工具: ${name}`,
    })
  }

  return tool.execute(args, context).then(
    (result) => {
      logToolExecution({
        name,
        args,
        context,
        success: result.success,
        result: result.output,
        error: result.success ? undefined : result.error,
      })
      return result
    },
    (error) => {
      logToolExecution({
        name,
        args,
        context,
        success: false,
        error: error.message,
      })
      return {
        success: false,
        output: '',
        error: error.message,
      }
    },
  )
}
