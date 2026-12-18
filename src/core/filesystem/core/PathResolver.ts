import type { ParsedPath } from './types'

/**
 * 统一的路径解析和管理
 * 这个类不依赖具体的存储实现
 */
export class PathResolver {
  private readonly PROJECTS_DIR = 'projects'
  private readonly ASSETS_DIR = 'assets'

  /** 项目内统一资产目录。内容文件与 Meta 文件都位于 assets/ 下。 */
  getAssetsDirPath(projectId: string): string {
    return this.join(this.getProjectPath(projectId), this.ASSETS_DIR)
  }

  getAssetContentPath(
    projectId: string,
    asset: { id: string; content: { extension: string } },
  ): string {
    const extension = asset.content.extension
    if (extension && !/^\.[a-z0-9]+$/.test(extension)) {
      throw new Error(`资产内容扩展名无效: ${extension}`)
    }
    return this.join(this.getAssetsDirPath(projectId), `${asset.id}${extension}`)
  }

  getAssetMetaPath(projectId: string, assetId: string): string {
    return this.join(this.getAssetsDirPath(projectId), `${assetId}.meta`)
  }
  private readonly THUMBNAILS_DIR = 'thumbnails'

  // ==================== 路径构建 ====================

  /**
   * 连接路径片段
   */
  join(...parts: string[]): string {
    return parts
      .filter((part) => part && part !== '.')
      .join('/')
      .replace(/\/+/g, '/')
  }

  /**
   * 解析路径
   */
  resolve(path: string): string {
    // 移除开头的 /
    return path.replace(/^\/+/, '')
  }

  // ==================== 路径解析 ====================

  /**
   * 解析路径为各个部分
   */
  parse(path: string): ParsedPath {
    const normalized = this.resolve(path)
    const parts = normalized.split('/')
    const basename = parts[parts.length - 1]
    const extIndex = basename.lastIndexOf('.')

    return {
      dir: parts.slice(0, -1).join('/'),
      base: basename,
      ext: extIndex > 0 ? basename.slice(extIndex) : '',
      name: extIndex > 0 ? basename.slice(0, extIndex) : basename,
    }
  }

  dirname(path: string): string {
    return this.parse(path).dir
  }

  basename(path: string): string {
    return this.parse(path).base
  }

  extname(path: string): string {
    return this.parse(path).ext
  }

  // ==================== 预定义路径 ====================

  /**
   * 获取项目目录路径
   */
  getProjectPath(projectId: string): string {
    return this.join(this.PROJECTS_DIR, projectId)
  }

  getAgentAttachmentsDirPath(projectId: string): string {
    this.assertPathSegment(projectId)
    return this.join(this.getProjectPath(projectId), 'agent', 'attachments')
  }

  getAgentAttachmentPath(projectId: string, attachmentId: string, mimeType: string): string {
    this.assertPathSegment(attachmentId)
    const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mimeType]
    if (!extension) throw new Error('INVALID_AGENT_ATTACHMENT_MIME_TYPE')
    return this.join(this.getAgentAttachmentsDirPath(projectId), `${attachmentId}.${extension}`)
  }

  assertAgentAttachmentPath(projectId: string, attachmentId: string, path: string): void {
    const allowed = ['image/png', 'image/jpeg', 'image/webp'].map((mimeType) =>
      this.getAgentAttachmentPath(projectId, attachmentId, mimeType),
    )
    if (!allowed.includes(path)) throw new Error('INVALID_AGENT_ATTACHMENT_PATH')
  }

  private assertPathSegment(segment: string) {
    if (!/^[a-zA-Z0-9_-]+$/.test(segment)) throw new Error('INVALID_AGENT_ATTACHMENT_PATH')
  }

  /**
   * 获取项目配置文件路径
   */
  getProjectConfigPath(projectId: string): string {
    return this.join(this.getProjectPath(projectId), 'project.json')
  }

  /**
   * 获取项目时间轴文件路径
   */
  getProjectTimelinePath(projectId: string): string {
    return this.join(this.getProjectPath(projectId), 'timeline.json')
  }

  getSegmentationDirPath(projectId: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(projectId)) throw new Error('Invalid segmentation project ID')
    return this.join(this.getProjectPath(projectId), 'segmentation')
  }

  getSubjectMaskPath(projectId: string, mediaItemId: string, hash: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(mediaItemId)) throw new Error('Invalid mask media ID')
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid mask hash')
    return this.join(this.getSegmentationDirPath(projectId), `${mediaItemId}-${hash}.webm`)
  }

  newMaskDraftPath(projectId: string): string {
    return this.join(this.getSegmentationDirPath(projectId), `draft-${crypto.randomUUID()}.tmp`)
  }

  isSubjectMaskFileName(name: string): boolean {
    return (
      /^[a-zA-Z0-9_-]+-[a-f0-9]{64}\.webm$/.test(name) ||
      /^draft-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.tmp$/.test(name)
    )
  }

  getTrackingDirPath(projectId: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(projectId)) throw new Error('Invalid tracking project ID')
    return this.join(this.getProjectPath(projectId), 'tracking')
  }

  /** 以素材 ID 隔离轨迹文件，同一素材内按逐帧数据的 SHA-256 复用。 */
  getTrackingDataPath(projectId: string, mediaItemId: string, hash: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(mediaItemId)) throw new Error('Invalid tracking media ID')
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid tracking data hash')
    return this.join(this.getTrackingDirPath(projectId), `${mediaItemId}-${hash}.bin`)
  }

  isTrackingDataFileName(name: string): boolean {
    return /^[a-zA-Z0-9_-]+-[a-f0-9]{64}\.bin$/.test(name)
  }

  /**
   * 获取项目目录配置文件路径
   */
  getProjectDirectoriesPath(projectId: string): string {
    return this.join(this.getProjectPath(projectId), 'directories.json')
  }
  /**
   * 获取缩略图目录路径
   */
  getThumbnailDirPath(projectId: string): string {
    return this.join(this.getProjectPath(projectId), this.THUMBNAILS_DIR)
  }

  /**
   * 获取项目缩略图路径
   */
  getThumbnailPath(projectId: string): string {
    return this.join(this.getThumbnailDirPath(projectId), 'projectThumbnail.webp')
  }
}
