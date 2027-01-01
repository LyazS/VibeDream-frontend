import type { CallContext } from '../../runtime/execution'
import { check, PtcError, type Request, type Response } from '../../shared/protocol'

type Range = { start: number; stop: number; step?: number; width: number; height: number }
export type FrameStream = { iterator: AsyncGenerator<Response, void>; remaining: number }

/** 注册时不启动解码。每次 next 只读一个样本，最后一帧交付前先完成关闭。 */
export async function openStream(
  { execution, method, assertActive }: CallContext,
  range: Range,
  iterator: FrameStream['iterator'],
) {
  const remaining = Math.ceil((range.stop - range.start) / (range.step ?? 1))
  const streamId = await execution.resources.register(
    'stream',
    method,
    { iterator, remaining },
    () => iterator.return(),
    assertActive,
  )
  return { streamId, value: range }
}

export async function readStream(
  { execution: { resources }, method, assertActive }: CallContext,
  { id, action }: NonNullable<Request['stream']>,
): Promise<Response> {
  const stream = resources.get('stream', method, id)
  const release = () => resources.release('stream', method, id)
  if (action === 'return') {
    await release()
    return { value: undefined }
  }
  check(action === 'next', '分析流已失效', 'invalid_handle')
  try {
    assertActive()
    const row = await stream.iterator.next()
    check(!row.done, '分析缺帧', 'decode_failed')
    const last = --stream.remaining === 0
    if (last) await release()
    assertActive()
    return last ? { ...row.value, closed: true } : row.value
  } catch (error) {
    await release()
    assertActive()
    if (error instanceof PtcError) throw error
    throw new PtcError('analysis_failed', '推理或视频解码失败')
  }
}
