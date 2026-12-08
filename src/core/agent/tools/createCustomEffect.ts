/** create_custom_effect：按预设创建自定义效果包（默认空白包），并写一条撤销历史。 */

import { isValidLibraryDirectoryName, normalizeLibraryName } from '@/core/directory/libraryName'
import { historyLabels, type HistoryLabel } from '@/core/modules/historyLabel'
import { generateCommandId } from '@/core/utils/idGenerator'
import {
  createCustomEffectPresetBinaryAssets,
  createCustomEffectPresetFiles,
  createCustomEffectPresetImageAssets,
  getCustomEffectPreset,
} from '@/core/custom-effects/templates'
import type { SimpleCommand } from '@/core/modules/commands/types'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure, LibraryToolError } from './libraryEditShared'
import { getDirectoryOwner, isCustomEffectDirectory, resolveLibraryEntry } from './libraryFileView'
import { executeSingleCommand } from './timelineEditShared'
import { assertWritableLibraryPath } from '../skills/internalLibrary'

/**
 * Agent 建包默认预设：空白模板。
 * 新包只写入渲染骨架与直通着色器，参数和效果内容交给后续 write_file / edit_file。
 */
const DEFAULT_AGENT_PRESET_ID = 'blank'

function getLatestHistoryDescription(): string | null {
  const commands = useUnifiedStore().getHistorySummary().commands
  return commands[commands.length - 1]?.description ?? null
}

interface CustomEffectStore {
  createCustomEffect(
    name: string,
    parentDirectoryId: string,
    presetId?: string,
  ): Promise<
    { success: true; directoryId: string } | { success: false; error: string; code?: string }
  >
  deleteDirectory(dirId: string): Promise<{ success: boolean; error?: string }>
}

/** 一次创建整包，撤销时递归删除；重做重新按预设建包。 */
class CreateCustomEffectCommand implements SimpleCommand {
  readonly id = generateCommandId()
  private directoryId: string | null = null

  constructor(
    private readonly name: string,
    private readonly parentDirectoryId: string,
    private readonly presetId: string,
    private readonly store: CustomEffectStore,
    readonly historyLabel: HistoryLabel,
  ) {}

  async execute(): Promise<void> {
    this.directoryId = null
    const result = await this.store.createCustomEffect(
      this.name,
      this.parentDirectoryId,
      this.presetId,
    )
    if (!result.success) {
      throw Object.assign(new Error(result.error), {
        toolCode: result.code ?? 'persistence_failed',
      })
    }
    this.directoryId = result.directoryId
  }

  async undo(): Promise<void> {
    if (!this.directoryId) throw new Error('效果包创建历史不存在')
    const result = await this.store.deleteDirectory(this.directoryId)
    if (!result.success) {
      throw Object.assign(new Error(result.error || '撤销创建效果包失败'), {
        toolCode: 'persistence_failed',
      })
    }
  }

  get createdDirectoryId(): string | null {
    return this.directoryId
  }

  get isDisposed(): boolean {
    return false
  }

  dispose(): void {
    this.directoryId = null
  }
}

export async function executeCreateCustomEffect(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    context.signal.throwIfAborted()
    if (!context.isCurrent()) {
      throw new LibraryToolError('workspace_changed', '工具执行归属已失效。')
    }

    const parentPath = args.parentPath
    const nameInput = args.name
    if (typeof parentPath !== 'string' || !parentPath.trim()) {
      throw new LibraryToolError('invalid_arguments', 'parentPath 必须是非空字符串。')
    }
    if (typeof nameInput !== 'string' || !nameInput.trim()) {
      throw new LibraryToolError('invalid_arguments', 'name 必须是非空字符串。')
    }
    assertWritableLibraryPath(parentPath)
    const presetId =
      typeof args.presetId === 'string' && args.presetId ? args.presetId : DEFAULT_AGENT_PRESET_ID
    const preset = getCustomEffectPreset(presetId)
    if (!preset) {
      throw new LibraryToolError('invalid_preset', `未知效果预设：${presetId}`, { presetId })
    }

    const name = normalizeLibraryName(nameInput)
    if (!isValidLibraryDirectoryName(name)) {
      throw new LibraryToolError('invalid_name', '效果包名称不合法。')
    }

    let parent
    try {
      parent = resolveLibraryEntry(parentPath)
    } catch (error) {
      if (error instanceof LibraryToolError && error.code === 'path_not_found') {
        throw new LibraryToolError('directory_not_found', '父目录不存在。', { path: parentPath })
      }
      throw error
    }
    if (parent.kind !== 'directory') {
      throw new LibraryToolError('directory_not_found', '父路径不是文件夹。', { path: parent.path })
    }
    if (
      isCustomEffectDirectory(parent.directory) ||
      getDirectoryOwner(parent.directory.id) === 'custom-effect'
    ) {
      throw new LibraryToolError('invalid_parent', '不能在自定义效果包内部再创建效果包。')
    }

    const store = useUnifiedStore()
    if (
      store
        .getSiblingItemNames(parent.directory.id)
        .some((existing) => existing.toLowerCase() === name.toLowerCase())
    ) {
      throw new LibraryToolError('duplicate_name', '同级已存在同名项目。')
    }

    const command = new CreateCustomEffectCommand(
      name,
      parent.directory.id,
      presetId,
      store,
      historyLabels.createCustomEffect(name),
    )
    try {
      await executeSingleCommand(command)
    } catch (error) {
      if (error instanceof LibraryToolError) throw error
      const code =
        error && typeof error === 'object' && 'toolCode' in error
          ? String((error as { toolCode?: unknown }).toolCode)
          : 'persistence_failed'
      throw new LibraryToolError(code, error instanceof Error ? error.message : String(error))
    }
    context.signal.throwIfAborted()
    if (!context.isCurrent()) {
      throw new LibraryToolError('workspace_changed', '工具执行归属已失效。')
    }

    const directoryId = command.createdDirectoryId
    if (!directoryId) {
      throw new LibraryToolError('persistence_failed', '效果包创建后未找到目录。')
    }
    const path = parent.path === '/' ? `/${name}` : `${parent.path}/${name}`
    const createdFiles = [
      ...Object.keys(createCustomEffectPresetFiles(preset)),
      ...createCustomEffectPresetImageAssets(preset).map((asset) => asset.path),
      ...createCustomEffectPresetBinaryAssets(preset).map((asset) => asset.path),
    ]

    return buildToolSuccess('create_custom_effect', {
      path,
      presetId,
      createdFiles,
      historyDescription: getLatestHistoryDescription(),
    })
  } catch (error) {
    return buildLibraryToolFailure('create_custom_effect', error)
  }
}

export const createCustomEffectTool: ToolDefinition = {
  name: 'create_custom_effect',
  execute: executeCreateCustomEffect,
} as ToolDefinition
