import type { ModelTool } from '../../transport/AgentClient'
import { askUserDefinition } from './askUser'
import { readProjectInfoDefinition } from './readProjectInfo'
import { modifyProjectInfoDefinition } from './modifyProjectInfo'
import { addTrackDefinition } from './addTrack'
import { listTracksDefinition } from './listTracks'
import { readTracksDefinition } from './readTracks'
import { moveTrackDefinition } from './moveTrack'
import { updateTrackPropertiesDefinition } from './updateTrackProperties'
import { removeTrackDefinition } from './removeTrack'
import { viewMediaDefinition } from './viewMedia'
import { viewTimelineDefinition } from './viewTimeline'
import { viewZoomDefinition } from './viewZoom'
import { markPointDefinition } from './markPoint'
import { moveClipDefinition } from './moveClip'
import { detectScenesDefinition } from './detectScenes'
import { splitClipDefinition } from './splitClip'
import { trimClipDefinition } from './trimClip'
import { resizeEffectDefinition } from './resizeEffect'
import { removeItemDefinition } from './removeItem'
import { readItemDefinition } from './readItem'
import { updateItemDefinition } from './updateItem'
import { readClipKeyframeDefinition } from './readClipKeyframe'
import { writeClipKeyframeDefinition } from './writeClipKeyframe'
import { patchClipKeyframeDefinition } from './patchClipKeyframe'
import { readFileDefinition } from './readFile'
import { writeFileDefinition } from './writeFile'
import { editFileDefinition } from './editFile'
import { globFilesDefinition } from './globFiles'
import { grepFilesDefinition } from './grepFiles'
import { mkdirDefinition } from './mkdir'
import { renameDefinition } from './rename'
import { moveDefinition } from './move'
import { deleteDefinition } from './delete'
import { createCustomEffectDefinition } from './createCustomEffect'
import { compileEffectDefinition } from './compileEffect'
import { insertAssetDefinition } from './insertAsset'
import { importAssetDefinition } from './importAsset'
import { listMediaDefinition } from './listMedia'
import { readMediaDefinition } from './readMedia'
import { searchMediaDefinition } from './searchMedia'
import { createFolderDefinition } from './createFolder'
import { renameLibraryItemDefinition } from './renameLibraryItem'
import { moveLibraryItemsDefinition } from './moveLibraryItems'
import { deleteEmptyFolderDefinition } from './deleteEmptyFolder'
import { insertClipDefinition } from './insertClip'
import { importAttachmentDefinition } from './importAttachment'

/**
 * 引用新图片需要等待前一步提交。同批中某个观察工具失败（含参数非法）时只记录本次结果，
 * 不跳过其余调用。其他工具失败仍会跳过同批后续调用，避免在未知状态上继续编辑。
 */
export const independentToolNames: ReadonlySet<string> = new Set([
  'view_media',
  'view_timeline',
  'view_zoom',
  'mark_point',
])

/**
 * @deprecated 仅供未启用 agent.ptc 的旧模式和历史回归使用。
 * ask_user 由两种模式共用。其他 36 个工具已废弃，新能力请接入 PTC SDK。
 */
export const agentTools: ModelTool[] = [
  askUserDefinition,
  readProjectInfoDefinition,
  modifyProjectInfoDefinition,
  readFileDefinition,
  writeFileDefinition,
  editFileDefinition,
  globFilesDefinition,
  grepFilesDefinition,
  mkdirDefinition,
  renameDefinition,
  moveDefinition,
  deleteDefinition,
  createCustomEffectDefinition,
  compileEffectDefinition,
  insertAssetDefinition,
  importAssetDefinition,
  viewMediaDefinition,
  addTrackDefinition,
  listTracksDefinition,
  readTracksDefinition,
  moveTrackDefinition,
  updateTrackPropertiesDefinition,
  removeTrackDefinition,
  viewTimelineDefinition,
  viewZoomDefinition,
  markPointDefinition,
  moveClipDefinition,
  detectScenesDefinition,
  splitClipDefinition,
  trimClipDefinition,
  resizeEffectDefinition,
  removeItemDefinition,
  readItemDefinition,
  updateItemDefinition,
  readClipKeyframeDefinition,
  writeClipKeyframeDefinition,
  patchClipKeyframeDefinition,
]

/**
 * 已从模型工具表移除的旧 ID 工具。仅保留其 schema 供历史单测回归，
 * 不会出现在 `agentTools`，也不会注册执行器。
 */
export const deprecatedAgentTools: ModelTool[] = [
  listMediaDefinition,
  readMediaDefinition,
  searchMediaDefinition,
  createFolderDefinition,
  renameLibraryItemDefinition,
  moveLibraryItemsDefinition,
  deleteEmptyFolderDefinition,
  insertClipDefinition,
  importAttachmentDefinition,
]
