import { watch } from 'vue'
import type { SnapshotStore } from './snapshotStore'
import { isEqual } from 'lodash'
import type { useUnifiedStore } from '@/core/unifiedStore'
import { framesToTimecode, timecodeToFrames } from '@/core/utils/timeUtils'
import {
  getProjectResolutionPresetKey,
  resolveProjectResolutionFromCanvas,
  validateProjectCanvasDimensions,
} from '@/core/utils/projectResolutionPresets'
import { check, record, PtcError, type Request, type Response } from './protocol'
import type { Change, Project } from './sdk.generated'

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

export function frame(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
}
export function convertTime(name: string, v: unknown) {
  let n: number
  if (name.startsWith('time.code')) {
    check(
      typeof v === 'string' && /^\d{2}:[0-5]\d:[0-5]\d\+[0-2]\d$/.test(v),
      '需要 HH:MM:SS+FF',
      'invalid_time',
    )
    n = timecodeToFrames(v)
  } else if (name.startsWith('time.second')) {
    check(typeof v === 'number' && v >= 0, '秒数应非负', 'invalid_time')
    n = Math.round(v * 30)
  } else {
    check(frame(v), '帧号应为非负整数', 'invalid_time')
    n = v
  }
  check(frame(n), '帧号超出范围', 'invalid_time')
  if (name.endsWith('2code')) {
    check(n < 100 * 3600 * 30, '小时必须在 00–99 之间', 'invalid_time')
    return framesToTimecode(n)
  }
  return name.endsWith('2second') ? n / 30 : n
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
export function createProjectSnapshots(snapshots: SnapshotStore) {
  const saved = snapshots.table<Project>()
  function get(store: ReturnType<typeof useUnifiedStore>) {
    const value = getCurrentProjectInfo(store),
      ref = snapshots.allocate()
    saved.set(ref, value)
    return { value, ref }
  }
  return async function project(
    store: ReturnType<typeof useUnifiedStore>,
    req: Request,
    changes: Change[],
    verify: () => void,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (req.name === 'project.get') return get(store)
    const base = saved.get(req.refs[0] ?? 0)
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
    const scope = store.captureLibraryContext()
    verify()
    scope.assertActive()
    if (name !== undefined) store.projectName = name.trim()
    if (description !== undefined) store.projectDescription = description
    if (v.canvas !== undefined) store.setVideoResolution(size)
    if (isEqual(getCurrentProjectInfo(store), before)) return get(store)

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
        throw new PtcError('workspace_changed', '工程已切换')
      }
      verify()
      throw new PtcError('persistence_failed', '工程配置保存失败')
    } finally {
      stops.forEach((stop) => stop())
    }
    verify()
    changes.push({ tool: req.name, summary: '修改工程信息', undoable: false })
    return get(store)
  }
}
