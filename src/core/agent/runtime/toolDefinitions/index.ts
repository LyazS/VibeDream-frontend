import type { ModelTool } from '../../transport/AgentClient'
import { readProjectInfoDefinition } from './readProjectInfo'
import { modifyProjectInfoDefinition } from './modifyProjectInfo'
import { addTrackDefinition } from './addTrack'
import { listTracksDefinition } from './listTracks'
import { readTracksDefinition } from './readTracks'
import { moveTrackDefinition } from './moveTrack'
import { updateTrackPropertiesDefinition } from './updateTrackProperties'
import { removeTrackDefinition } from './removeTrack'
import { moveClipDefinition } from './moveClip'
import { splitClipDefinition } from './splitClip'
import { trimClipDefinition } from './trimClip'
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

/** 模型调用和本地参数校验共享的公开工具契约。 */
export const agentTools: ModelTool[] = [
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
  addTrackDefinition,
  listTracksDefinition,
  readTracksDefinition,
  moveTrackDefinition,
  updateTrackPropertiesDefinition,
  removeTrackDefinition,
  moveClipDefinition,
  splitClipDefinition,
  trimClipDefinition,
  removeItemDefinition,
  readItemDefinition,
  updateItemDefinition,
  readClipKeyframeDefinition,
  writeClipKeyframeDefinition,
  patchClipKeyframeDefinition,
]
