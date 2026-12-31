import type { CustomEffectPackage, CustomEffectRenderRequest } from './types'
import { CUSTOM_EFFECT_MAIN_INPUT } from './types'
import type { CustomEffectInstanceStatus } from './types'
import type { HostTextureBinding, ResourceId } from './runtime/render-graph/types'
import { JsRenderRuntime } from './runtime/js/JsRenderRuntime'
import { WebGLExecutor } from './runtime/render-graph/webgl-executor'
import { getCustomEffectSlotParamKeys } from './textureSlots'

/**
 * 单个时间轴效果项的运行时。
 * 每个实例拥有独立的 JavaScript state、Shader Program 和 Graph target。
 */
export class CustomEffectInstance {
  status: CustomEffectInstanceStatus = 'idle'
  error: string | undefined

  private disposed = false
  private readonly runtime = new JsRenderRuntime()
  private readonly executor: WebGLExecutor
  private compilePromise?: Promise<void>

  constructor(
    gl: WebGL2RenderingContext,
    readonly effectPackage: CustomEffectPackage,
  ) {
    this.executor = new WebGLExecutor(gl)
  }

  async render(request: CustomEffectRenderRequest): Promise<void> {
    const { signal } = request
    signal?.throwIfAborted()
    await this.ensureCompiled(signal)
    signal?.throwIfAborted()
    this.assertActive()
    const graph = await this.runtime.buildGraph({
      timing: request.timing,
      width: request.width,
      height: request.height,
      params: request.params,
      slots: request.slots.states,
    })

    // 执行器按资源名取宿主张量，因此主屏与槽位共用同一张表。
    const hostTextures = new Map<ResourceId, HostTextureBinding>([
      [
        CUSTOM_EFFECT_MAIN_INPUT,
        {
          texture: request.inputTexture,
          width: request.width,
          height: request.height,
        },
      ],
      ...request.slots.hostTextures,
    ])

    signal?.throwIfAborted()
    this.assertActive()
    await this.executor.execute(graph, {
      signal,
      width: request.width,
      height: request.height,
      outputFramebuffer: request.outputFramebuffer,
      hostTextures,
      time: request.timing.time,
    })
  }

  async ensureCompiled(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    this.assertActive()
    if (this.status === 'ready') return
    if (this.compilePromise) return this.compilePromise

    this.status = 'compiling'
    this.error = undefined
    this.compilePromise = (async () => {
      try {
        const entry = this.effectPackage.files[this.effectPackage.config.entry]
        if (typeof entry !== 'string') {
          throw new Error(`JavaScript 入口不是文本文件: ${this.effectPackage.config.entry}`)
        }
        await this.runtime.compile(entry, this.effectPackage.files, {
          signal,
          declaredFiles: this.effectPackage.config.files,
          entryPath: this.effectPackage.config.entry,
          externalTextures: getCustomEffectSlotParamKeys(this.effectPackage.config.params),
        })
        signal?.throwIfAborted()
        this.assertActive()
        this.executor.preparePrograms(this.runtime.materialDefinitions)
        this.status = 'ready'
      } catch (error) {
        if (this.disposed) throw error
        this.status = 'error'
        const path = this.effectPackage.directoryPath ?? this.effectPackage.directoryId
        this.error = `${path} · 编译 · ${error instanceof Error ? error.message : String(error)}`
        throw new Error(this.error)
      } finally {
        this.compilePromise = undefined
      }
    })()

    return this.compilePromise
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('效果实例已释放')
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.status = 'idle'
    this.error = undefined
    try {
      this.runtime.close()
    } finally {
      this.executor.destroy()
    }
  }
}
