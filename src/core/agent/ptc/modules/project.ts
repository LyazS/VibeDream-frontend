import { watch } from 'vue'
import type { SnapshotStore } from './snapshots/snapshotStore'
import { isEqual } from 'lodash'
import type { useUnifiedStore } from '@/core/unifiedStore'
import { frame } from '../shared/frames'
import { read, owned } from '../sdk/handler'
import type { CallContext } from '../runtime/execution'
import {
  getProjectResolutionPresetKey,
  resolveProjectResolutionFromCanvas,
  validateProjectCanvasDimensions,
} from '@/core/utils/projectResolutionPresets'
import { check, record, PtcError, type Request, type Response } from '../shared/protocol'
import type { Project } from '../shared/sdk.generated'

function getCurrentProjectInfo(store: ReturnType<typeof useUnifiedStore>): Project {
  const resolution = store.videoResolution

  return {
    name: store.projectName,
    description: store.projectDescription,
    canvas: {
      width: resolution.width,
      height: resolution.height,
      presetKey: getProjectResolutionPresetKey(resolution),
    },
  }
}

function canvas(v: unknown) {
  record(v, ['width', 'height', 'presetKey'])
  const { width, height, presetKey } = v
  if (typeof presetKey === 'string') {
    check(Object.keys(v).length === 1)
    return resolveProjectResolutionFromCanvas({ presetKey })
  }
  check(
    !('presetKey' in v) &&
      frame(width) &&
      frame(height) &&
      !validateProjectCanvasDimensions(width, height),
  )
  return resolveProjectResolutionFromCanvas({ width, height })
}
function get(snapshots: SnapshotStore, store: ReturnType<typeof useUnifiedStore>) {
  const value = getCurrentProjectInfo(store),
    ref = snapshots.allocate()
  snapshots.projects.set(ref, value)
  return { value, ref }
}
async function project(
  { execution, assertActive: verify }: CallContext,
  req: Request,
): Promise<Response> {
  const {
    store,
    signal,
    workspace: scope,
    session: { snapshots },
  } = execution
  if (req.name === 'project.get') return get(snapshots, store)
  const base = snapshots.projects.get(req.refs[0] ?? 0)
  check(base, '需要工程快照', 'invalid_snapshot')
  const v = req.args[1]
  record(v, ['name', 'description', 'canvas'])
  const keys = Object.keys(v) as (keyof Project)[]
  check(keys.length)
  const before = getCurrentProjectInfo(store),
    oldSize = store.videoResolution
  for (const key of keys) check(isEqual(base[key], before[key]), '工程信息已变化', 'match_failed')
  const { name, description } = v
  check(name === undefined || (typeof name === 'string' && name.trim()))
  check(description === undefined || typeof description === 'string')
  const size = v.canvas === undefined ? oldSize : canvas(v.canvas)
  check(size, '画布参数无效')
  verify()
  scope.assertActive()
  if (name !== undefined) store.projectName = name.trim()
  if (description !== undefined) store.projectDescription = description
  if (v.canvas !== undefined) store.setVideoResolution(size)
  if (isEqual(getCurrentProjectInfo(store), before)) return get(snapshots, store)

  // 同值也可能经过后续编辑。同步记录被再次修改的字段，回滚不受原脚本信号影响。
  const edited = new Set<keyof Project>()
  const stops = keys.map((key) =>
    watch(
      () =>
        key === 'canvas'
          ? store.videoResolution
          : key === 'name'
            ? store.projectName
            : store.projectDescription,
      () => edited.add(key),
      { flush: 'sync', deep: true },
    ),
  )
  try {
    await store.saveCurrentProject({
      configChanged: true,
      signal,
      assertActive: () => {
        scope.assertActive()
        verify()
        check(!edited.size, '工程信息已变化', 'match_failed')
      },
    })
  } catch {
    try {
      scope.assertActive()
      if (name !== undefined && !edited.has('name')) store.projectName = before.name
      if (description !== undefined && !edited.has('description'))
        store.projectDescription = before.description
      if (v.canvas !== undefined && !edited.has('canvas')) store.setVideoResolution(oldSize)
    } catch {
      throw new PtcError('workspace_changed', '工程保存上下文已失效')
    }
    verify()
    throw new PtcError('persistence_failed', '工程配置保存失败')
  } finally {
    stops.forEach((stop) => stop())
  }
  verify()
  return get(snapshots, store)
}
export const projectMethods = Object.freeze({
  'project.get': read(project),
  'project.update': owned(project),
})
