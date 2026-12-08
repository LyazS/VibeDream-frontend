import type { CustomEffectPackage, CustomEffectRenderRequest } from './types'
import { CUSTOM_EFFECT_MAIN_INPUT } from './types'
import type { CustomEffectInstanceStatus } from './types'
import type { HostTextureBinding, ResourceId } from './runtime/render-graph/types'
import { LuaRenderRuntime } from './runtime/lua/LuaRenderRuntime'
import { WebGLExecutor } from './runtime/render-graph/webgl-executor'
import { getCustomEffectSlotParamKeys } from './textureSlots'

/**
 * 单个时间轴效果项的运行时。
 * 每个实例拥有独立的 Lua state、Shader Program 和 Graph target。
 */
export class CustomEffectInstance {
  status: CustomEffectInstanceStatus = 'idle'
  error: string | undefined

  private readonly lua = new LuaRenderRuntime()
  private readonly executor: WebGLExecutor
  private compilePromise?: Promise<void>

  constructor(
    gl: WebGL2RenderingContext,
    readonly effectPackage: CustomEffectPackage,
  ) {
    this.executor = new WebGLExecutor(gl)
  }

  async render(request: CustomEffectRenderRequest): Promise<void> {
    await this.ensureCompiled()
    const graph = await this.lua.buildGraph({
      progress: request.progress,
      width: request.width,
      height: request.height,
      frame: request.frame,
      fps: request.fps,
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

    await this.executor.execute(graph, {
      width: request.width,
      height: request.height,
      outputFramebuffer: request.outputFramebuffer,
      hostTextures,
      frame: request.frame,
      fps: request.fps,
    })
  }

  async ensureCompiled(): Promise<void> {
    if (this.status === 'ready') return
    if (this.compilePromise) return this.compilePromise

    this.status = 'compiling'
    this.error = undefined
    this.compilePromise = (async () => {
      try {
        const entry = this.effectPackage.files[this.effectPackage.config.entry]
        if (typeof entry !== 'string') {
          throw new Error(`Lua 入口不是文本文件: ${this.effectPackage.config.entry}`)
        }
        await this.lua.compile(entry, this.effectPackage.files, {
          declaredFiles: this.effectPackage.config.files,
          entryPath: this.effectPackage.config.entry,
          externalTextures: getCustomEffectSlotParamKeys(this.effectPackage.config.params),
        })
        this.executor.preparePrograms(this.lua.materialDefinitions)
        this.status = 'ready'
      } catch (error) {
        this.status = 'error'
        this.error = error instanceof Error ? error.message : String(error)
        throw error
      } finally {
        this.compilePromise = undefined
      }
    })()

    return this.compilePromise
  }

  async dispose(): Promise<void> {
    this.executor.destroy()
    await this.lua.close()
    this.status = 'idle'
    this.error = undefined
  }
}
