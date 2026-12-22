import { BASE_DIRECTORY_TYPE, type UnifiedDirectoryConfig } from '@/core/directory/types'
import { generateDirectoryId, generateTabId } from '@/core/utils/idGenerator'
import { validateCustomEffectRanges } from '@/core/custom-effects/timing'
import { clearLinkedHandles } from '@/core/datasource/providers/linked-file/LinkedMediaBindings'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import {
  PROJECT_FORMAT_VERSION,
  isSupportedProjectFormatVersion,
  type UnifiedProjectConfig,
  type UnifiedProjectTimeline,
} from '@/core/project'
import { createUnifiedTrackData } from '@/core/track'
import type { UnifiedTrackData } from '@/core/track'
import { i18n } from '@/locales'

/**
 * 统一项目管理器
 * 专注于多项目管理：项目列表、创建、删除等操作
 * 不涉及单个项目的编辑操作（由UnifiedProjectModule处理）
 */
export class UnifiedProjectManager {
  private static instance: UnifiedProjectManager
  private readonly PROJECTS_FOLDER = 'projects'

  private constructor() {}

  static getInstance(): UnifiedProjectManager {
    if (!UnifiedProjectManager.instance) {
      UnifiedProjectManager.instance = new UnifiedProjectManager()
    }
    return UnifiedProjectManager.instance
  }

  /**
   * 扫描并获取所有项目列表
   */
  async listProjects(): Promise<UnifiedProjectConfig[]> {
    // 检查工作空间权限
    const permissionResult = await fileSystemService.checkPermission()
    if (!permissionResult.hasAccess) {
      throw new Error('未设置工作目录')
    }

    try {
      // 确保projects文件夹存在
      await this.ensureProjectsFolder()

      const projects: UnifiedProjectConfig[] = []

      // 列出projects文件夹中的所有条目
      const entries = await fileSystemService.listDirectory(this.PROJECTS_FOLDER)

      // 遍历所有子文件夹
      for (const entry of entries) {
        if (entry.kind === 'directory') {
          try {
            const projectConfig = await this.loadProjectJson(entry.name)
            if (projectConfig) {
              projects.push(projectConfig)
            }
          } catch (error) {
            console.warn(`加载项目 ${entry.name} 失败:`, error)
          }
        }
      }

      // 按更新时间排序
      projects.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())

      return projects
    } catch (error) {
      console.error('扫描项目列表失败:', error)
      throw error
    }
  }

  /**
   * 创建默认轨道
   */
  private createDefaultTracks(): UnifiedTrackData[] {
    // 使用i18n获取当前语言的轨道名称
    const trackNames = {
      video: i18n.global.t('timeline.videoTrack'),
      audio: i18n.global.t('timeline.audioTrack'),
    }

    const videoTrack = createUnifiedTrackData('video', { name: trackNames.video })
    const audioTrack = createUnifiedTrackData('audio', { name: trackNames.audio })
    // 轨道按底层到顶层保存。
    return [audioTrack, videoTrack]
  }

  /**
   * 创建新项目
   */
  async createProject(
    name: string,
    template?: Partial<UnifiedProjectConfig>,
  ): Promise<UnifiedProjectConfig> {
    // 检查工作空间权限
    const permissionResult = await fileSystemService.checkPermission()
    if (!permissionResult.hasAccess) {
      throw new Error('未设置工作目录')
    }

    const projectId = 'project_' + Date.now()
    const now = new Date().toISOString()

    // 创建默认轨道
    const defaultTracks = this.createDefaultTracks()

    const projectConfig: UnifiedProjectConfig = {
      id: projectId,
      name: name,
      description: template?.description || '',
      createdAt: now,
      updatedAt: now,
      version: PROJECT_FORMAT_VERSION,
      thumbnail: template?.thumbnail,
      duration: template?.duration || 0,

      settings: template?.settings || {
        videoResolution: {
          name: '1080p',
          width: 1920,
          height: 1080,
          aspectRatio: '16:9',
        },
        timelineDurationFrames: 1800,
      },
    }

    // 创建项目内容数据（拆分出来的timeline数据）
    // 🌟 阶段二彻底重构：移除 mediaItems 字段
    const projectTimeline: UnifiedProjectTimeline = {
      tracks: defaultTracks,
      timelineItems: [],
      customEffectItems: [],
    }

    try {
      // 确保projects文件夹存在
      await this.ensureProjectsFolder()

      // 创建项目文件夹
      const projectPath = fileSystemService.paths.getProjectPath(projectId)
      await fileSystemService.createDirectory(projectPath)

      // 创建子文件夹结构
      // 统一资产目录：内容与 Meta 都保存在 assets/ 下。
      const assetsPath = fileSystemService.paths.getAssetsDirPath(projectId)
      await fileSystemService.createDirectory(assetsPath)

      // 资产 Meta 引用根目录 ID。即使第一次自动保存前重开工程也必须恢复同一个根目录。
      const rootId = generateDirectoryId()
      const tabId = generateTabId()
      const directories: UnifiedDirectoryConfig = {
        directories: [
          {
            id: rootId,
            type: BASE_DIRECTORY_TYPE,
            name: 'root',
            parentId: null,
            createdAt: now,
            childDirIds: [],
          },
        ],
        openTabs: [{ id: tabId, dirId: rootId }],
        activeTabId: tabId,
        viewMode: 'medium-icon',
        sortBy: 'date',
        sortOrder: 'desc',
      }
      await fileSystemService.writeFile(
        fileSystemService.paths.getProjectDirectoriesPath(projectId),
        JSON.stringify(directories, null, 2),
      )

      // 分别保存项目配置文件和内容文件
      await this.saveProjectConfigFile(projectId, projectConfig)
      await this.saveProjectTimelineFile(projectId, projectTimeline)

      console.log('统一项目创建成功:', projectConfig.name)
      return projectConfig
    } catch (error) {
      console.error('创建统一项目失败:', error)
      throw error
    }
  }

  /**
   * 删除项目
   */
  async deleteProject(projectId: string): Promise<void> {
    const workspaceKey = fileSystemService.workspaceKey
    if (!workspaceKey) throw new Error('未设置工作目录')
    try {
      const projectPath = fileSystemService.paths.getProjectPath(projectId)
      await fileSystemService.deleteDirectory(projectPath, true, { workspaceKey })
      await clearLinkedHandles({ projectId, workspaceKey })
      console.log('统一项目删除成功:', projectId)
    } catch (error) {
      console.error('删除统一项目失败:', error)
      throw error
    }
  }

  /**
   * 保存项目配置（只保存project.json）
   */
  async saveProjectConfig(projectConfig: UnifiedProjectConfig, updatedAt?: string): Promise<void> {
    // 检查工作空间权限
    const permissionResult = await fileSystemService.checkPermission()
    if (!permissionResult.hasAccess) {
      throw new Error('未设置工作目录')
    }

    try {
      // 使用外部传入的时间戳，或者生成新的时间戳
      projectConfig.updatedAt = updatedAt || new Date().toISOString()

      await this.saveProjectConfigFile(projectConfig.id, projectConfig)
      console.log('统一项目配置保存成功:', projectConfig.name)
    } catch (error) {
      console.error('保存统一项目配置失败:', error)
      throw error
    }
  }

  /**
   * 保存项目内容（只保存 timeline.json）
   */
  async saveProjectTimeline(
    projectId: string,
    projectTimeline: UnifiedProjectTimeline,
  ): Promise<void> {
    // 检查工作空间权限
    const permissionResult = await fileSystemService.checkPermission()
    if (!permissionResult.hasAccess) {
      throw new Error('未设置工作目录')
    }

    try {
      await this.saveProjectTimelineFile(projectId, projectTimeline)
      console.log('统一项目内容保存成功:', projectId)
    } catch (error) {
      console.error('保存统一项目内容失败:', error)
      throw error
    }
  }

  /**
   * 保存完整项目（配置+内容）
   */
  async saveProject(
    projectConfig: UnifiedProjectConfig,
    projectTimeline: UnifiedProjectTimeline,
  ): Promise<void> {
    try {
      // 更新时间戳
      projectConfig.updatedAt = new Date().toISOString()

      // 并行保存配置和内容
      await Promise.all([
        this.saveProjectConfig(projectConfig),
        this.saveProjectTimeline(projectConfig.id, projectTimeline),
      ])

      console.log('统一项目保存成功:', projectConfig.name)
    } catch (error) {
      console.error('保存统一项目失败:', error)
      throw error
    }
  }

  /**
   * 确保projects文件夹存在
   */
  private async ensureProjectsFolder(): Promise<void> {
    const exists = await fileSystemService.directoryExists(this.PROJECTS_FOLDER)
    if (!exists) {
      await fileSystemService.createDirectory(this.PROJECTS_FOLDER)
    }
  }

  /**
   * 从项目文件夹加载配置
   */
  private async loadProjectJson(projectId: string): Promise<UnifiedProjectConfig | null> {
    try {
      const configPath = fileSystemService.paths.getProjectConfigPath(projectId)
      const configText = await fileSystemService.readFile(configPath)
      const config = JSON.parse(configText) as UnifiedProjectConfig
      if (!isSupportedProjectFormatVersion(config.version)) {
        console.warn(`项目 ${projectId} 使用不支持的格式版本: ${String(config.version)}`)
        return null
      }
      return config
    } catch (error) {
      console.warn('加载统一项目配置失败:', error)
      return null
    }
  }

  /**
   * 保存项目配置到文件
   */
  private async saveProjectConfigFile(
    projectId: string,
    config: UnifiedProjectConfig,
  ): Promise<void> {
    const configPath = fileSystemService.paths.getProjectConfigPath(projectId)
    await fileSystemService.writeFile(configPath, JSON.stringify(config, null, 2))
  }

  /**
   * 保存项目内容到文件
   */
  private async saveProjectTimelineFile(
    projectId: string,
    content: UnifiedProjectTimeline,
  ): Promise<void> {
    validateCustomEffectRanges(content.customEffectItems)
    const contentPath = fileSystemService.paths.getProjectTimelinePath(projectId)
    await fileSystemService.writeFile(contentPath, JSON.stringify(content, null, 2))
  }
}

// 导出单例实例
export const unifiedProjectManager = UnifiedProjectManager.getInstance()
