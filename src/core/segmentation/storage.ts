import type { AssetPersistenceContext } from '@/core/asset/persistence'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { MediaBunnyTimelineClipRuntime } from '@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime'
import { hashBlob } from '@/core/utils/hashBlob'
import {
  encodeMaskWebM,
  checkMaskWebM,
  type MaskDimensions,
  type AlphaFrames,
  type ReportMaskWrite,
} from './codec'
import { readMaskPlane } from './frames'
import { validateMaskDescriptor, type SubjectMask } from './mask'

export interface MaskDraft extends Omit<SubjectMask, 'dataHash'> {
  width: number
  height: number
  frames: AlphaFrames
}

function describeDraft({ id, name, type, startFrame, endFrame, prompts }: MaskDraft) {
  const record = {
    id,
    name,
    type,
    startFrame,
    endFrame,
    ...(prompts ? { prompts: prompts.map((p) => ({ ...p })) } : {}),
  }
  validateMaskDescriptor(record, 'video')
  return record
}

/** 先校验草稿，再按内容寻址。仅返回可安全提交到 .meta 的描述符。 */
export async function writeSubjectMask(
  context: AssetPersistenceContext,
  mediaItemId: string,
  draft: MaskDraft,
  signal?: AbortSignal,
  fs = fileSystemService,
  report?: ReportMaskWrite,
): Promise<SubjectMask> {
  const assertActive = () => {
    signal?.throwIfAborted()
    context.assertActive()
  }
  assertActive()
  const { projectId, workspaceKey } = context
  const options = { workspaceKey, assertActive }
  const record = describeDraft(draft)
  const { width, height, frames } = draft
  const dimensions = { width, height, count: record.endFrame - record.startFrame }
  const temp = fs.paths.newMaskDraftPath(projectId)
  await fs.createDirectory(fs.paths.getSegmentationDirPath(projectId), options)
  try {
    await fs.writeStream(
      temp,
      async (write) => {
        await encodeMaskWebM(write, dimensions, frames, signal, false, report)
      },
      options,
    )
    assertActive()
    const blob = await fs.readFileAsBlob(temp)
    const dataHash = await publishMask(context, mediaItemId, blob, dimensions, signal, report, fs)
    return { ...record, dataHash }
  } finally {
    if (fs.workspaceKey === workspaceKey) {
      await fs.deleteFile(temp, { workspaceKey }).catch(() => {
        /* 下次独占打开工程时回收 */
      })
    }
  }
}

/** 正序草稿和合并结果共用保存前检查与文件级 SHA-256 校验。 */
export async function publishMask(
  context: AssetPersistenceContext,
  mediaItemId: string,
  blob: Blob,
  dimensions: MaskDimensions,
  signal?: AbortSignal,
  report?: ReportMaskWrite,
  fs = fileSystemService,
) {
  const { projectId, workspaceKey } = context
  const assertActive = () => {
    signal?.throwIfAborted()
    context.assertActive()
  }
  const options = { workspaceKey, assertActive }
  assertActive()
  report?.({ stage: 'check' })
  await checkMaskWebM(blob, dimensions, signal)
  assertActive()
  report?.({ stage: 'publish' })
  const dataHash = await hashBlob(blob, signal)
  assertActive()
  const path = fs.paths.getSubjectMaskPath(projectId, mediaItemId, dataHash)
  const matches = async () => {
    const file = await fs.readFileAsBlob(path)
    return file.size === blob.size && (await hashBlob(file, signal)) === dataHash
  }
  if (!(await fs.fileExists(path)) || !(await matches())) {
    await fs.writeFile(path, blob, options)
    if (!(await matches())) throw new Error('蒙版写入校验失败')
  }
  assertActive()
  return dataHash
}

/** 每个读取器有独立游标。上层先打开旧文件再启动流式重写，避免嵌套工程写锁。 */
export async function openSubjectMask(
  context: AssetPersistenceContext,
  mediaItemId: string,
  mask: SubjectMask,
  signal?: AbortSignal,
  fs = fileSystemService,
) {
  context.assertActive()
  signal?.throwIfAborted()
  const path = fs.paths.getSubjectMaskPath(context.projectId, mediaItemId, mask.dataHash)
  const blob = await fs.readFileAsBlob(path)
  if ((await hashBlob(blob, signal)) !== mask.dataHash) throw new Error('蒙版文件校验失败')
  context.assertActive()
  return openMaskBlob(context, blob, mask.endFrame - mask.startFrame, mask.dataHash, signal)
}

export async function openMaskBlob(
  context: AssetPersistenceContext,
  blob: Blob,
  count: number,
  dataHash: string,
  signal?: AbortSignal,
) {
  const media = new BunnyMedia(blob instanceof File ? blob : new File([blob], 'mask.webm'))
  try {
    await media.ready
    context.assertActive()
    signal?.throwIfAborted()
    const runtime = new MediaBunnyTimelineClipRuntime(
      'video',
      media,
      {
        timelineStartTime: 0,
        timelineEndTime: count,
        clipStartTime: 0,
        clipEndTime: count,
      },
      true,
    )
    return {
      dataHash,
      runtime,
      width: media.width,
      height: media.height,
      async dispose() {
        try {
          await runtime.dispose()
        } finally {
          await media.dispose()
        }
      },
    }
  } catch (error) {
    await media.dispose()
    throw error
  }
}

export type MaskReader = Awaited<ReturnType<typeof openSubjectMask>>

export async function* readRange(
  reader: MaskReader,
  start: number,
  end: number,
  signal?: AbortSignal,
) {
  // runtime 会将一次批量请求转为数组，限制每批帧号的数量。
  for (let i = start; i < end; i += 256) {
    const indices = Array.from({ length: Math.min(256, end - i) }, (_, j) => i + j)
    for await (const { videoFrame } of reader.runtime.iterateVisualFrames(indices, { signal })) {
      if (!videoFrame) throw new Error('原蒙版缺帧')
      yield (await readMaskPlane(videoFrame)).alpha
    }
  }
}

/** 未修改的前后两段直接读取 Y 平面，不重新推理。 */
export function mergeMaskDraft(
  previous: SubjectMask,
  reader: MaskReader,
  patch: MaskDraft,
  signal?: AbortSignal,
): MaskDraft {
  const { startFrame: start, endFrame: end } = previous
  describeDraft(patch)
  if (
    reader.dataHash !== previous.dataHash ||
    patch.id !== previous.id ||
    patch.type !== previous.type ||
    patch.startFrame > end ||
    patch.endFrame < start ||
    patch.startFrame >= patch.endFrame ||
    patch.width !== reader.width ||
    patch.height !== reader.height
  ) {
    throw new Error('蒙版片段不连续或尺寸不匹配')
  }
  async function* frames() {
    yield* readRange(reader, 0, patch.startFrame - start, signal)
    let n = 0
    for await (const alpha of patch.frames) {
      signal?.throwIfAborted()
      if (++n > patch.endFrame - patch.startFrame) throw new Error('蒙版片段帧数错误')
      yield alpha
    }
    if (n !== patch.endFrame - patch.startFrame) throw new Error('蒙版片段帧数错误')
    yield* readRange(reader, patch.endFrame - start, end - start, signal)
  }
  const prompts =
    previous.prompts?.filter((p) => p.frame < patch.startFrame || p.frame >= patch.endFrame) ?? []
  return {
    ...patch,
    startFrame: Math.min(start, patch.startFrame),
    endFrame: Math.max(end, patch.endFrame),
    ...(previous.type === 'object'
      ? { prompts: [...prompts, ...(patch.prompts ?? [])].sort((a, b) => a.frame - b.frame) }
      : {}),
    frames: frames(),
  }
}
