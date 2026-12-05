/**
 * 统一项目配置模块
 * 导出项目配置相关的类型定义
 */

// 导出项目配置类型
export {
  PROJECT_FORMAT_VERSION,
  SUPPORTED_PROJECT_FORMAT_VERSIONS,
  isSupportedProjectFormatVersion,
  type UnifiedProjectConfig,
  type UnifiedProjectTimeline,
} from './types'
export type {
  BaseLibraryAssetMetaFile,
  LibraryAssetMetaFile,
  MediaLibraryAssetMetaFile,
  MediaMetaFile,
  TextAssetMetaFile,
} from './metaTypes'
export {
  isMediaLibraryAssetMetaFile,
  isMediaLibraryAssetMetaFileValue,
  isTextLibraryAssetMetaFile,
  isTextLibraryAssetMetaFileValue,
  parseLibraryAssetMetaFile,
  MEDIA_META_VERSION,
  TEXT_META_VERSION,
} from './metaTypes'
