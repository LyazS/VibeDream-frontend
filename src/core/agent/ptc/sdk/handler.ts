import { abortable } from '@/core/utils/abortable'
import type { CallContext } from '../runtime/execution'
import type { Request, Response, HostMethod } from '../shared/protocol'

export type ValidatedInput<M extends HostMethod = HostMethod> = Readonly<Request & { name: M }>
export type Handler<M extends HostMethod = HostMethod> = (
  ctx: CallContext,
  input: ValidatedInput<M>,
) => Promise<Response> | Response
export type Route = Readonly<{ handler: Handler; isolated: boolean }>

/** 仅隔离后的读取可在取消时解除等待。编辑、解码、推理和资源操作都要等实际收尾。 */
export const read = (handler: Handler): Route => Object.freeze({ handler, isolated: true })
export const owned = (handler: Handler): Route => Object.freeze({ handler, isolated: false })

/** 注册时只保存加载器。加载成功后复用模块，等待期间取消不会进入业务函数。 */
export function lazyModule<M>(load: () => Promise<M>) {
  let loaded: M | undefined
  return (select: (module: M) => Handler): Handler =>
    async (ctx, input) => {
      loaded ??= await abortable(load(), ctx.execution.signal)
      ctx.assertActive()
      return select(loaded)(ctx, input)
    }
}
