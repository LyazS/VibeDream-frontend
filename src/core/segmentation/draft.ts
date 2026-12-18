import type { AssetPersistenceContext } from '@/core/asset/persistence'
import { fileSystemService as fs } from '@/core/managers/filesystem/fileSystemService'
import { encodeMaskWebM, type AlphaFrames, type ReportMaskWrite } from './codec'
import { openMaskBlob, readRange, type MaskReader } from './storage'
import { reverseBatches } from './direction'
import type { MaskPrompt } from './mask'

export interface Layer {
  start: number
  end: number
  reader: MaskReader
  reverse?: boolean
  forwardBlob?: Blob
  dispose(): Promise<void>
}

export interface DraftState {
  layers: Layer[]
  prompts: MaskPrompt[]
  name: string
}

export function layerAt(layers: Layer[], frame: number) {
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i]
    if (frame >= layer.start && frame < layer.end) return layer
  }
}

/** A stopped run is a valid prefix. Aborted or failed runs never enter history. */
export async function stageRange(
  context: AssetPersistenceContext,
  start: number,
  end: number,
  width: number,
  height: number,
  frames: AlphaFrames,
  signal: AbortSignal,
  reverse = false,
  report?: ReportMaskWrite,
): Promise<Layer> {
  const { projectId, workspaceKey } = context
  const path = fs.paths.newMaskDraftPath(projectId)
  const remove = () => fs.deleteFile(path, { workspaceKey }).catch(() => {})
  const options = {
    workspaceKey,
    assertActive() {
      signal.throwIfAborted()
      context.assertActive()
    },
  }
  await fs.createDirectory(fs.paths.getSegmentationDirPath(projectId), options)
  try {
    let count = 0
    await fs.writeStream(
      path,
      async (write) => {
        count = await encodeMaskWebM(
          write,
          { width, height, count: end - start },
          frames,
          signal,
          true,
          report,
        )
      },
      options,
    )
    options.assertActive()
    report?.({ stage: 'draft' })
    const blob = await fs.readFileAsBlob(path)
    const reader = await openMaskBlob(context, blob, count, path, signal)
    return {
      start: reverse ? end - count : start,
      end: reverse ? end : start + count,
      reader,
      reverse,
      // 倒序文件只用于草稿，保存前必须按素材顺序重新编码。
      forwardBlob: reverse ? undefined : blob,
      async dispose() {
        try {
          await reader.dispose()
        } finally {
          await remove()
        }
      },
    }
  } catch (e) {
    await remove()
    throw e
  }
}

/** 外部始终使用素材帧号，倒序草稿的文件第 0 帧对应 layer.end - 1。 */
export async function* readLayerRange(
  layer: Layer,
  start: number,
  end: number,
  signal: AbortSignal,
) {
  const { reader } = layer
  if (!layer.reverse) {
    yield* readRange(reader, start - layer.start, end - layer.start, signal)
    return
  }
  yield* reverseBatches(
    layer.end - end,
    layer.end - start,
    reader.width * reader.height * 2,
    (from, to) => readRange(reader, from, to, signal),
    signal,
  )
}

/** 逐次借用临时帧，避免每个历史图层都缓存一张全分辨率解码帧。 */
export async function readDraftFrame(layer: Layer, frame: number, signal: AbortSignal) {
  for await (const alpha of readLayerRange(layer, frame, frame + 1, signal)) return alpha
  throw Error('草稿蒙版缺帧')
}

/** Split only at edit boundaries. Later layers override earlier ones, never adjacent anchors. */
export function ranges(layers: Layer[]) {
  const cuts = [...new Set(layers.flatMap((l) => [l.start, l.end]))].sort((a, b) => a - b)
  return cuts.slice(1).map((end, i) => ({ start: cuts[i], end, layer: layerAt(layers, cuts[i]) }))
}

export async function* mergedFrames(layers: Layer[], signal: AbortSignal) {
  for (const { start, end, layer } of ranges(layers)) {
    if (!layer) throw Error('请先补齐蒙版空段')
    yield* readLayerRange(layer, start, end, signal)
  }
}
