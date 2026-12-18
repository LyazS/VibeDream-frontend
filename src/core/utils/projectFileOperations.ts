import { normalizeBinding } from '@/core/segmentation/binding'
import { normalizeSubjectTrackBinding } from '@/core/custom-effects/config'
import { validateCustomEffectRanges } from '@/core/custom-effects/timing'
import { orderedMotionBindings, validMotionFollow } from '@/core/tracking/motionFollow'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import {
  SUPPORTED_PROJECT_FORMAT_VERSIONS,
  isSupportedProjectFormatVersion,
  type UnifiedProjectConfig,
  type UnifiedProjectTimeline,
} from '@/core/project'
import type { UnifiedDirectoryConfig } from '@/core/directory/types'

/**
 * 轻量级设置预加载 - 只读取 project.json 中的配置
 * @param projectId 项目ID
 * @returns 项目配置或null（仅当项目不存在时）
 * @throws 当项目存在但读取失败时抛出错误
 */
export async function loadProjectConfig(projectId: string): Promise<UnifiedProjectConfig | null> {
  // 检查工作空间权限
  const permissionResult = await fileSystemService.checkPermission()
  if (!permissionResult.hasAccess) {
    throw new Error('未设置工作目录')
  }

  try {
    console.log(`🔧 [Project Config Load] 开始加载项目配置: ${projectId}`)

    const configPath = fileSystemService.paths.getProjectConfigPath(projectId)
    const configText = await fileSystemService.readFile(configPath)
    const projectConfig = JSON.parse(configText) as UnifiedProjectConfig

    if (!projectConfig) {
      throw new Error(`项目配置文件读取失败或格式错误`)
    }

    if (!isSupportedProjectFormatVersion(projectConfig.version)) {
      throw new Error(
        `项目格式不兼容：当前版本支持 ${SUPPORTED_PROJECT_FORMAT_VERSIONS.join(', ')}，此项目为 ${String(projectConfig.version ?? '未知版本')}`,
      )
    }

    if (!projectConfig.settings) {
      throw new Error(`项目配置文件缺少settings字段`)
    }

    // 验证关键设置字段
    if (!projectConfig.settings.videoResolution) {
      throw new Error(`项目配置缺少videoResolution设置`)
    }

    console.log(`✅ [Project Config Load] 项目配置加载成功:`, {
      videoResolution: projectConfig.settings.videoResolution,
      version: projectConfig.version,
    })

    return projectConfig
  } catch (error) {
    // 如果是项目不存在的错误，返回null（用于新项目）
    if (error instanceof Error && error.name === 'NotFoundError') {
      console.error(`📝 [Project Config Load] 项目不存在，返回null: ${projectId}`)
      return null
    }

    // 其他错误（格式不兼容、文件损坏等）交给调用方显示明确错误。
    console.error(`❌ [Project Config Load] 加载项目配置失败: ${projectId}`, error)
    throw error
  }
}

/**
 * 加载项目内容数据
 * @param projectId 项目ID
 * @returns 项目内容数据或null（仅当文件不存在时）
 * @throws 当文件存在但读取失败时抛出错误
 */
export async function loadProjectTimeline(
  projectId: string,
): Promise<UnifiedProjectTimeline | null> {
  // 检查工作空间权限
  const permissionResult = await fileSystemService.checkPermission()
  if (!permissionResult.hasAccess) {
    throw new Error('未设置工作目录')
  }

  try {
    console.log(`📂 [Project Content Load] 开始加载项目内容: ${projectId}`)

    const contentPath = fileSystemService.paths.getProjectTimelinePath(projectId)
    const contentText = await fileSystemService.readFile(contentPath)
    const projectTimeline = JSON.parse(contentText) as UnifiedProjectTimeline

    if (
      !projectTimeline ||
      !Array.isArray(projectTimeline.tracks) ||
      !Array.isArray(projectTimeline.timelineItems) ||
      !Array.isArray(projectTimeline.customEffectItems) ||
      projectTimeline.timelineItems.some((item) => item.itemKind !== 'media') ||
      projectTimeline.customEffectItems.some((item) => item?.itemKind !== 'custom-effect')
    ) {
      throw new Error('项目内容格式不兼容：需要 tracks、timelineItems 和 customEffectItems')
    }

    validateTimeline(projectTimeline)

    console.log(`✅ [Project Content Load] 项目内容加载成功:`, {
      轨道数量: projectTimeline.tracks.length,
      时间轴项目数量: projectTimeline.timelineItems.length,
      效果项数量: projectTimeline.customEffectItems.length,
    })

    return projectTimeline
  } catch (error) {
    // 如果是文件不存在的错误，返回null（用于新项目）
    if (error instanceof Error && error.name === 'NotFoundError') {
      console.error(`📝 [Project Content Load] 内容文件不存在，返回null: ${projectId}`)
      return null
    }

    // 格式不兼容或文件损坏必须明确失败，不能当作空工程继续加载。
    console.error(`❌ [Project Content Load] 加载项目内容失败: ${projectId}`, error)
    throw error
  }
}
/**
 * 加载目录配置数据
 * @param projectId 项目ID
 * @returns 目录配置数据或null（仅当文件不存在时）
 * @throws 当文件存在但读取失败时抛出错误
 */
export async function loadDirectoryConfig(
  projectId: string,
): Promise<UnifiedDirectoryConfig | null> {
  // 检查工作空间权限
  const permissionResult = await fileSystemService.checkPermission()
  if (!permissionResult.hasAccess) {
    throw new Error('未设置工作目录')
  }

  try {
    console.log(`📂 [Directory Config Load] 开始加载目录配置: ${projectId}`)

    const filePath = `projects/${projectId}/directories.json`

    // 检查文件是否存在
    const fileExists = await fileSystemService.fileExists(filePath)
    if (!fileExists) {
      console.log(`📄 [Directory Config Load] 目录配置文件不存在: ${projectId}`)
      return null
    }

    // 从文件系统读取
    const jsonString = await fileSystemService.readFile(filePath)
    const directoryConfig: UnifiedDirectoryConfig = JSON.parse(jsonString)

    if (!directoryConfig) {
      throw new Error(`目录配置文件读取失败或格式错误`)
    }

    console.log(`✅ [Directory Config Load] 目录配置加载成功:`, {
      目录数量: directoryConfig.directories?.length || 0,
      打开标签数: directoryConfig.openTabs?.length || 0,
      活动标签: directoryConfig.activeTabId || 'none',
    })

    return directoryConfig
  } catch (error) {
    // 如果是文件不存在的错误，返回null
    if (error instanceof Error && error.name === 'NotFoundError') {
      console.log(`📝 [Directory Config Load] 目录配置文件不存在，返回null: ${projectId}`)
      return null
    }

    // 其他错误（文件损坏、格式错误等）抛出异常
    console.error(`❌ [Directory Config Load] 加载目录配置失败: ${projectId}`, error)
    throw error
  }
}

/**
 * 🔄 更新：保存项目（支持目录配置）
 * @param projectId 项目ID
 * @param projectConfig 项目配置（可选）
 * @param projectTimeline 项目内容（可选）
 * @param directoryConfig 目录配置（可选）
 * @param options 保存选项
 */
export async function saveProject(
  projectId: string,
  projectConfig?: UnifiedProjectConfig,
  projectTimeline?: UnifiedProjectTimeline,
  directoryConfig?: UnifiedDirectoryConfig,
  options?: {
    configChanged?: boolean
    contentChanged?: boolean
    directoryChanged?: boolean
  },
): Promise<void> {
  const { configChanged = false, contentChanged = false, directoryChanged = false } = options || {}

  try {
    console.log(`💾 保存项目: ${projectId}`)

    if (contentChanged && projectTimeline) validateTimeline(projectTimeline)

    // Queue each snapshot at the same point, so a delayed full save cannot overwrite a
    // directory snapshot committed by an import started later.
    const writes: Promise<void>[] = []
    const writeOptions = { workspaceKey: fileSystemService.workspaceKey }
    if (configChanged && projectConfig) {
      const path = fileSystemService.paths.getProjectConfigPath(projectId)
      writes.push(
        fileSystemService.writeFile(path, JSON.stringify(projectConfig, null, 2), writeOptions),
      )
    }
    if (contentChanged && projectTimeline) {
      const path = fileSystemService.paths.getProjectTimelinePath(projectId)
      writes.push(
        fileSystemService.writeFile(path, JSON.stringify(projectTimeline, null, 2), writeOptions),
      )
    }
    if (directoryChanged && directoryConfig) {
      const path = fileSystemService.paths.getProjectDirectoriesPath(projectId)
      writes.push(
        fileSystemService.writeFile(path, JSON.stringify(directoryConfig, null, 2), writeOptions),
      )
    }
    await Promise.all(writes)

    console.log(`✅ 项目保存成功: ${projectId}`)
  } catch (error) {
    console.error(`❌ 保存项目失败: ${projectId}`, error)
    throw error
  }
}

function validateTimeline(timeline: UnifiedProjectTimeline) {
  validateCustomEffectRanges(timeline.customEffectItems)
  for (const item of timeline.timelineItems) {
    if (item.subjectMask !== undefined) {
      if (item.mediaType !== 'video' && item.mediaType !== 'image') throw Error('此片段不支持蒙版')
      item.subjectMask = normalizeBinding(item.subjectMask)
    }
    if (!validMotionFollow(item.motionFollow, item.id)) {
      throw new Error('项目内容格式不兼容：无效的片段跟踪轨迹引用 ' + item.id)
    }
  }
  orderedMotionBindings(timeline.timelineItems)
  for (const item of timeline.customEffectItems) {
    for (const [key, value] of Object.entries(item.effectParams ?? {})) {
      if (typeof value === 'object' && !normalizeSubjectTrackBinding(value)) {
        throw new Error('项目内容格式不兼容：无效的效果主体轨迹引用 ' + item.id + ' / ' + key)
      }
    }
  }
}
