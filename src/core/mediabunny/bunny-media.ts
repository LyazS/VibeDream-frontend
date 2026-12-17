import {
  Input,
  BlobSource,
  EncodedPacketSink,
  VideoSampleSink,
  AudioBufferSink,
  AudioSampleSink,
  ALL_FORMATS,
  InputVideoTrack,
  InputAudioTrack,
  type MetadataTags,
  VideoSample,
  type AnyIterable,
  type WrappedAudioBuffer,
  type AudioSample,
} from 'mediabunny'
import { RENDERER_FPS } from './constant'
/**
 * 媒体播放器核心类 - 统一管理视频和音频播放状态
 */
export class BunnyMedia {
  private input: Input | null = null
  private videoTrack: InputVideoTrack | null = null
  private audioTrack: InputAudioTrack | null = null
  private videoSink: VideoSampleSink | null = null
  private audioSink: AudioBufferSink | null = null
  private audioSampleSink: AudioSampleSink | null = null
  private audioTrackInfo: { sampleRate: number; channels: number } | null = null
  private oriFile: File | null

  // 公开属性
  public readonly ready: Promise<void>
  // 原始时长（秒）
  public duration: number = 0
  // 时长帧数（帧）
  public durationN: bigint = 0n
  public width: number = 0
  public height: number = 0
  public clockwiseRotation: number = 0

  constructor(file: File) {
    this.oriFile = file
    this.ready = this.loadFile(file)
  }

  /**
   * 加载媒体文件
   * @param file 要加载的文件
   */
  private async loadFile(file: File): Promise<void> {
    console.log('📁 开始加载文件:', file.name)
    try {
      // 创建 Input 实例
      this.input = new Input({
        source: new BlobSource(file),
        formats: ALL_FORMATS,
      })

      // 获取视频和音频轨道
      this.videoTrack = await this.input.getPrimaryVideoTrack()
      this.audioTrack = await this.input.getPrimaryAudioTrack()

      console.log(
        `📊 找到视频轨道: ${this.videoTrack ? '是' : '否'}, 音频轨道: ${this.audioTrack ? '是' : '否'}`,
      )

      // 初始化视频轨道
      let videoDuration: number | null = null
      if (this.videoTrack) {
        const [codec, width, height, rotation] = await Promise.all([
          this.videoTrack.getCodec(),
          this.videoTrack.getDisplayWidth(),
          this.videoTrack.getDisplayHeight(),
          this.videoTrack.getRotation(),
        ])

        console.log(`🎬 视频轨道信息:`, {
          codec,
          width,
          height,
          rotation,
        })

        this.width = width
        this.height = height
        this.clockwiseRotation = rotation
        videoDuration = await this.videoTrack.computeDuration()
        this.videoSink = new VideoSampleSink(this.videoTrack)
      }

      // 初始化音频轨道
      if (this.audioTrack) {
        const [codec, channels, sampleRate] = await Promise.all([
          this.audioTrack.getCodec(),
          this.audioTrack.getNumberOfChannels(),
          this.audioTrack.getSampleRate(),
        ])

        console.log(`🎵 音频轨道信息:`, {
          codec,
          channels,
          sampleRate,
        })
        this.audioTrackInfo = { sampleRate, channels }
        this.audioSink = new AudioBufferSink(this.audioTrack)
        this.audioSampleSink = new AudioSampleSink(this.audioTrack)
      }
      if (!this.videoSink && !this.audioSink) {
        throw new Error('该文件没有视频和音频轨道')
      }

      this.duration = videoDuration || (await this.input.computeDuration())
      this.durationN = BigInt(Math.ceil(this.duration * RENDERER_FPS))

      console.log(`✅ 文件加载完成，总时长: ${this.duration.toFixed(2)}s`)
    } catch (error) {
      console.error('❌ 文件加载失败:', error)
      throw error
    }
  }

  // ==================== 公共接口 ====================
  async getMetadataTags(): Promise<MetadataTags | null> {
    // 获取元数据
    await this.ready
    return (await this.input?.getMetadataTags()) ?? null
  }

  /** 返回视频可显示的时间范围；素材观察的相对时间从首个可显示时间戳起算。 */
  async getVideoDisplayRange(): Promise<{ start: number; end: number }> {
    await this.ready
    if (!this.videoTrack) throw new Error('frame_unavailable：素材没有视频轨道。')
    const [first, end] = await Promise.all([
      this.videoTrack.getFirstTimestamp(),
      this.videoTrack.computeDuration(),
    ])
    return { start: Math.max(0, first), end }
  }

  async videoPacketMetadata() {
    await this.ready
    if (!this.videoTrack) throw new Error('素材没有视频轨道')
    return new EncodedPacketSink(this.videoTrack).packets(undefined, undefined, {
      metadataOnly: true,
    })
  }

  videoSamplesAtTimestamps():
    | ((timestamps: AnyIterable<number>) => AsyncGenerator<VideoSample | null, void, unknown>)
    | null {
    if (!this.videoSink) return null
    return this.videoSink.samplesAtTimestamps.bind(this.videoSink)
  }

  videoGetSample(): ((timestamps: number) => Promise<VideoSample | null>) | null {
    if (!this.videoSink) return null
    return this.videoSink.getSample.bind(this.videoSink)
  }

  videoSamplesFunc():
    | ((
        startTimestamp?: number | undefined,
        endTimestamp?: number | undefined,
      ) => AsyncGenerator<VideoSample | null, void, unknown>)
    | null {
    if (!this.videoSink) return null
    return this.videoSink.samples.bind(this.videoSink)
  }

  audioBuffersFunc():
    | ((
        startTimestamp?: number | undefined,
        endTimestamp?: number | undefined,
      ) => AsyncGenerator<WrappedAudioBuffer, void, unknown>)
    | null {
    if (!this.audioSink) return null
    return this.audioSink.buffers.bind(this.audioSink)
  }

  audioSamplesFunc():
    | ((
        startTimestamp?: number | undefined,
        endTimestamp?: number | undefined,
      ) => AsyncGenerator<AudioSample, void, unknown>)
    | null {
    if (!this.audioSampleSink) return null
    return this.audioSampleSink.samples.bind(this.audioSampleSink)
  }

  /**
   * 获取音频轨道信息
   * @returns 音频轨道信息对象，如果没有音频轨道则返回null
   */
  getAudioTrackInfo(): { sampleRate: number; channels: number } | null {
    return this.audioTrackInfo ? { ...this.audioTrackInfo } : null
  }

  /**
   * 获取原始文件
   * @returns 原始文件对象
   */
  getOriFile(): File {
    if (!this.oriFile) {
      throw new Error('原始文件已释放')
    }
    return this.oriFile
  }

  /**
   * 释放所有资源
   */
  async dispose(): Promise<void> {
    console.log('🧹 清理 BunnyMedia 资源')

    // 清理 Input
    this.input?.dispose()
    this.input = null

    // 清理原始文件引用
    this.oriFile = null
    this.audioTrackInfo = null

    console.log('✅ BunnyMedia 资源清理完成')
  }
}
