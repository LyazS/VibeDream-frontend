// 由 npm run generate:ptc-sdk 从 docs/agent-js-sdk.d.ts 生成。
export const sdkVersion = 'c8fc1be8055480b3'
export declare const arrayTag: unique symbol
export declare const matTag: unique symbol
export declare const timelineSourceTag: unique symbol
export declare const frameTag: unique symbol
export type Int = number
export type Nat = Int
export type PositiveInt = Int
export type FrameNo = Nat
export type Seconds = number
export type Timecode = string
export type TimeBase = 'source' | 'timeline'
export type Path = string
export type TrackId = string
export type ClipId = string
export type AttachmentId = string
export type Revision = string
export type NonEmpty<T> = [T, ...T[]]
export type JsonObject = { [key: string]: JsonValue; [key: symbol]: never }
export type JsonValue = string | number | boolean | null | JsonObject | JsonValue[]
export type TrackType = 'video' | 'audio' | 'effect'
export type MediaType = 'video' | 'image' | 'audio'
export type ClipKind = 'clip' | 'custom-effect'
export type NDArrayRef = { readonly [arrayTag]: true }
export type ImageMat = {
  readonly [matTag]: true
  readonly width: PositiveInt
  readonly height: PositiveInt
}
export type DisplayImage = Frame | ImageMat
export type Canvas = { width: PositiveInt; height: PositiveInt; presetKey: PresetKey | null }
export type Project = { name: string; description: string; canvas: Canvas }
export type PresetKey =
  | 'landscape_4k'
  | 'landscape_1440p'
  | 'landscape_1080p'
  | 'landscape_720p'
  | 'landscape_480p'
  | 'portrait_4k'
  | 'portrait_1440p'
  | 'portrait_1080p'
  | 'portrait_720p'
  | 'portrait_480p'
  | 'square_1080'
  | 'square_720'
  | 'ultrawide_21_9'
  | 'ultrawide_32_9'
export type CanvasChange = { presetKey: PresetKey } | { width: PositiveInt; height: PositiveInt }
export type ProjectChanges = { name?: string; description?: string; canvas?: CanvasChange }
export type CutPosition = { sourceFrame: FrameNo; timelineFrame: FrameNo }
export type Family = 'text' | 'media' | 'font' | 'binary'
export type GlobOptions = {
  path?: Path
  include?: 'files' | 'directories' | 'all'
  family?: Family
  limit?: PositiveInt
}
export type Entry = { path: Path; owner?: 'custom-effect' } & (
  | { kind: 'file'; family: Family }
  | { kind: 'directory' }
)
export type GlobResult = { entries: Entry[]; truncated: boolean }
export type GrepOptions = {
  path?: Path
  caseSensitive?: boolean
  contextLines?: Nat
  maxMatches?: PositiveInt
  timeoutMs?: PositiveInt
  outputMode?: 'content' | 'files_with_matches' | 'count'
}
export type LineHit = {
  path: Path
  line: PositiveInt
  text: string
  context?: { before: string[]; after: string[] }
}
export type FileHit = { path: Path; count: PositiveInt }
export type Scan = {
  files: Nat
  bytes: Nat
  skipped: { path: Path; reason: string }[]
}
export type GrepResult<T> = {
  matches: T[]
  matchCount: Nat
  scanned: Scan
  truncated: boolean
  stopReason?: 'max_files' | 'max_bytes' | 'max_matches' | 'timeout'
}
export type TextFormat =
  | 'text.json'
  | 'text.md'
  | 'text.txt'
  | 'text.js'
  | 'text.glsl'
  | 'text.vert'
  | 'text.frag'
export type VideoFormat =
  | 'media.mp4'
  | 'media.m4v'
  | 'media.mov'
  | 'media.webm'
  | 'media.mkv'
  | 'media.avi'
  | 'media.wmv'
  | 'media.flv'
  | 'media.3gp'
export type AudioFormat =
  | 'media.ogg'
  | 'media.mp3'
  | 'media.wav'
  | 'media.aac'
  | 'media.flac'
  | 'media.m4a'
  | 'media.wma'
export type ImageFormat =
  | 'media.png'
  | 'media.jpg'
  | 'media.jpeg'
  | 'media.gif'
  | 'media.webp'
  | 'media.bmp'
  | 'media.svg'
  | 'media.tiff'
export type MediaInfo = {
  mediaType: MediaType
  width?: PositiveInt
  height?: PositiveInt
  duration?: Nat
}
export type ArrayInfo = {
  dtype: 'uint8' | 'int32' | 'float32' | 'float64' | 'bool'
  shape: NonEmpty<PositiveInt>
}
export type AssetCapability =
  | 'preview.text'
  | 'preview.font'
  | 'preview.media'
  | 'edit.text'
  | 'timeline.visual'
  | 'timeline.audio'
  | 'package.file'
export type FileStat = {
  path: Path
  byteLength: Nat
  updatedAt: string
  capabilities: AssetCapability[]
} & (
  | { family: 'text'; format: TextFormat }
  | { family: 'media'; format: VideoFormat | AudioFormat | ImageFormat; media: MediaInfo }
  | { family: 'font'; format: 'font.ttf' | 'font.otf' }
  | { family: 'binary'; format: 'binary.cube' }
  | { family: 'binary'; format: 'binary.npy'; array: ArrayInfo }
)
export type ReadTextOptions = { offset?: PositiveInt; limit?: PositiveInt }
export type TextRead = {
  path: Path
  content: string
  revision: Revision | null
  totalLines: Nat
  truncated: boolean
}
export type TextWrite = { path: Path; revision: Revision; changed: boolean }
export type TextWriteResult = TextWrite & { byteLength: Nat } & (
    | { family: 'text'; format: TextFormat }
    | { family: 'media'; format: 'media.svg' }
  )
export type EncodedWriteResult<F extends 'media' | 'binary', T extends string> = {
  path: Path
  family: F
  format: T
  byteLength: Nat
  revision: null
  changed: true
}
export type MkdirOptions = { parents?: boolean; type?: 'custom-effect' }
export type CreatedDirectory = { path: Path; createdDirectories: Path[] }
export type Moved = { from: Path; to: Path }
export type DeleteEntry = {
  path: Path
  kind: Family | 'directory' | 'effect-package' | 'unsupported' | 'invalid'
}
export type TimelineRef = { track: string; start: FrameNo; stop: FrameNo }
export type DeletePreview = {
  willDelete: DeleteEntry[]
  directories: Nat
  assets: Nat
  timelineRefs: { count: Nat; items: TimelineRef[] }
  remainingItems?: Nat
}
export type DeleteResult = {
  deleted: DeleteEntry
  undoable: boolean
  removedTimelineClips: Nat
  warning?: string
}
export type Track = {
  id: TrackId
  index: Nat
  name: string
  type: TrackType
  visible: boolean
  muted: boolean
  clipCount: Nat
  clips?: ClipRef[]
}
export type TrackWithClips = Track & { clips: ClipRef[] }
export type Overlap = { warning?: string; overlapClipIds?: ClipId[] }
export type ClipRange = { id: ClipId; trackId: TrackId; start: FrameNo; stop: FrameNo }
export type MediaRef = ClipRange & { kind: 'clip'; mediaType: MediaType }
export type EffectRef = ClipRange & { kind: 'custom-effect' }
export type ClipRef = (MediaRef | EffectRef) & Overlap
export type RangeFilter = {
  trackIds?: NonEmpty<TrackId>
  start?: FrameNo
  stop?: FrameNo
}
export type TrackQuery = RangeFilter & { type?: TrackType; includeClips?: boolean }
export type ClipQuery = RangeFilter & { mediaType?: MediaType; kind?: ClipKind }
export type TrackChanges = { name?: string; visible?: boolean; muted?: boolean }
export type RemovedTrack = { trackId: TrackId; removedClipCount: Nat }
export type InsertAt = { trackId: TrackId; start: FrameNo }
export type MediaInsert = InsertAt & {
  sourceStart?: FrameNo
  sourceStop?: FrameNo
  duration?: never
}
export type EffectInsert = InsertAt & {
  duration?: PositiveInt
  sourceStart?: never
  sourceStop?: never
}
export type ClipGroup = 'visual' | 'audio' | 'effect'
export type GetClipOptions = { groups?: ClipGroup[] }
export type ClipBase = ClipRange & Overlap & { duration: PositiveInt; path: Path | null }
export type TimedRange = { sourceStart: FrameNo; sourceStop: FrameNo }
export type VideoClip = ClipBase &
  TimedRange & {
    kind: 'clip'
    mediaType: 'video'
    visual?: Visual
    audio?: Audio
  }
export type AudioClip = ClipBase & TimedRange & { kind: 'clip'; mediaType: 'audio'; audio?: Audio }
export type ImageClip = ClipBase & { kind: 'clip'; mediaType: 'image'; visual?: Visual }
export type EffectClip = ClipBase & { kind: 'custom-effect'; effect?: EffectProperties }
export type TimedClip = VideoClip | AudioClip
export type Clip = TimedClip | ImageClip | EffectClip
export type FullClip =
  | (VideoClip & { visual: Visual; audio: Audio })
  | (AudioClip & { audio: Audio })
  | (ImageClip & { visual: Visual })
  | (EffectClip & { effect: EffectProperties })
export type Point = { x: number; y: number }
export type Size = { width: number; height: number }
export type BlendMode =
  | 'normal'
  | 'color-dodge'
  | 'linear-burn'
  | 'hard-light'
  | 'multiply'
  | 'color-burn'
  | 'overlay'
  | 'lighten'
  | 'darken'
  | 'soft-light'
  | 'screen'
export type Visual = {
  position: Point
  size: Size
  rotation: number
  blendIntensity: number
  blendMode: BlendMode
  proportionalScale: boolean
}
export type Audio = { volume: number; isMuted: boolean }
export type MediaChanges = {
  'visual.position.x'?: number
  'visual.position.y'?: number
  'visual.size.width'?: number
  'visual.size.height'?: number
  'visual.rotation'?: number
  'visual.blendIntensity'?: number
  'visual.blendMode'?: BlendMode
  'visual.proportionalScale'?: boolean
  'audio.volume'?: number
  'audio.isMuted'?: boolean
}
export type ParamOption = { value: string; label?: string }
export type ParamDefinition = { label?: string; description?: string } & (
  | {
      type: 'number' | 'angle'
      default: number
      min?: number
      max?: number
      step?: number
      precision?: Nat
      unit?: string
    }
  | { type: 'boolean'; default: boolean }
  | { type: 'enum'; default: string; options: NonEmpty<ParamOption> }
  | { type: 'text'; default: string }
  | { type: 'texture'; default?: '' }
)
export type ParamValue = number | boolean | string
export type EffectProperties = {
  params: Record<string, ParamValue>
  definitions: Record<string, ParamDefinition>
}
export type EffectChanges = { [path: `effect.${string}`]: ParamValue }
export type MoveClipOptions = { start: FrameNo; trackId?: TrackId }
export type OneBoundary = { start: FrameNo; stop?: never } | { stop: FrameNo; start?: never }
export type EffectBounds = OneBoundary | { start: FrameNo; stop: FrameNo }
export type Cuts = { timeBase: TimeBase; frames: NonEmpty<FrameNo> }
export type RemovedClips = { removedIds: ClipId[] }
export type CompileFailure = { message: string }
export type CompileResult = {
  compiledItemCount: Nat
  failures: CompileFailure[]
  compileSkipped: 'renderer_not_ready' | null
}
export type TimelineSource = typeof timelineSourceTag
export type ImageAttachment = { attachmentId: AttachmentId }
export type Frame = {
  readonly [frameTag]: true
  readonly width: PositiveInt
  readonly height: PositiveInt
}
export type SceneCuts = { timeBase: 'source'; frames: FrameNo[] }
export type BeatDetection = {
  timeBase: 'source'
  start: FrameNo
  stop: FrameNo
  beats: { sourceFrame: FrameNo; beat: 1 | 2 | 3 | 4 }[]
}
export type MusicAnalysis = {
  input: { durationSeconds: number; sampleRate: 44100 }
  bpm: number | null
  meter: number
  beats: number[]
  downbeats: number[]
  beatPositions: number[]
  segments: { start: number; end: number; label: string }[]
  editingAnchors: {
    id: string
    time: number
    eventLabel: string
    roles: string[]
    strength: number
  }[]
}
export type SubjectPoint = { x: number; y: number; label?: 0 | 1 }
export type SubjectBox = [number, number, number, number]
export type SubjectQuality = 'fast' | 'precise'
export type SubjectPrompt =
  | { points: NonEmpty<SubjectPoint>; box?: SubjectBox }
  | { box: SubjectBox; points?: NonEmpty<SubjectPoint> }
export type SubjectSelection = {
  mask: ImageMat
  box: SubjectBox | null
  score: number
}
export type MaskStream = Iterable<{ frame: FrameNo; mask: ImageMat }> & {
  readonly width: PositiveInt
  readonly height: PositiveInt
  readonly start: FrameNo
  readonly stop: FrameNo
}
export type SourceRange = { start?: FrameNo; stop?: FrameNo }
export type PortraitOptions = SourceRange & {
  model?: 'rvm-mobilenetv3' | 'rvm-resnet50'
}
export type SubjectOptions = SourceRange & {
  frame: FrameNo
  mask: ImageMat
  quality?: SubjectQuality
}
export type TrackingOptions = {
  frame: FrameNo
  box: SubjectBox
  start?: FrameNo
  stop?: FrameNo
  direction?: 'both' | 'forward' | 'backward'
  model?: 'tgtrack-s224' | 'tgtrack-b384'
  stopBelow?: number
}
export type SubjectSample = { frame: FrameNo; box: SubjectBox; score: number }
export type VisionRange = SourceRange & { step?: PositiveInt }
export type VisionStream<T> = Iterable<{ frame: FrameNo; items: T[] }> & {
  readonly width: PositiveInt
  readonly height: PositiveInt
  readonly start: FrameNo
  readonly stop: FrameNo
  readonly step: PositiveInt
}
export type VisionPoint = Point & { z: number; visibility?: number; presence?: number }
export type VisionWorldPoint = { x: number; y: number; z: number }
export type VisionShape = { name: string; score: number }
export type VisionMatrix = { rows: number; columns: number; data: number[] }
export type FaceHit = { box: SubjectBox; score: number; keypoints: Point[] }
export type ObjectHit = { box: SubjectBox; score: number; category: string; index: number }
export type FaceMesh = { points: VisionPoint[]; blendshapes?: VisionShape[]; matrix?: VisionMatrix }
export type BodyPart = { points: VisionPoint[]; world?: VisionWorldPoint[] }
export type HandMesh = BodyPart & { side: 'Left' | 'Right' | null; sideScore: number | null }
export type HolisticPerson = {
  face: Omit<FaceMesh, 'matrix'> | null
  pose: BodyPart | null
  leftHand: BodyPart | null
  rightHand: BodyPart | null
}
export type FaceDetectOptions = { minScore?: number }
export type ObjectDetectOptions = {
  minScore?: number
  maxResults?: PositiveInt
  categories?: NonEmpty<string>
}
export type FaceMeshOptions = {
  maxFaces?: PositiveInt
  blendshapes?: boolean
  transformationMatrix?: boolean
}
export type PoseMeshOptions = { maxPoses?: PositiveInt; world?: boolean }
export type HandMeshOptions = { maxHands?: PositiveInt; world?: boolean }
export type HolisticOptions = { blendshapes?: boolean; world?: boolean }
export type SdkErrorCode =
  | 'unavailable'
  | 'invalid_arguments'
  | 'invalid_value'
  | 'invalid_time'
  | 'invalid_range'
  | 'not_serializable'
  | 'invalid_handle'
  | 'invalid_snapshot'
  | 'match_failed'
  | 'path_invalid'
  | 'path_not_found'
  | 'path_exists'
  | 'directory_not_found'
  | 'directory_not_empty'
  | 'root_protected'
  | 'read_only'
  | 'invalid_pattern'
  | 'unsupported_asset_type'
  | 'unsupported_extension'
  | 'content_missing'
  | 'invalid_content_type'
  | 'unsupported_encoding'
  | 'text_too_large'
  | 'read_failed'
  | 'persistence_failed'
  | 'attachment_not_found'
  | 'asset_not_ready'
  | 'track_not_found'
  | 'invalid_track_type'
  | 'last_track'
  | 'clip_not_found'
  | 'clip_not_ready'
  | 'clip_changed'
  | 'unsupported_clip_type'
  | 'invalid_source_range'
  | 'invalid_split_time'
  | 'group_not_supported'
  | 'missing_group'
  | 'invalid_property'
  | 'time_out_of_range'
  | 'effect_package_invalid'
  | 'not_an_effect_package'
  | 'invalid_binding'
  | 'decode_failed'
  | 'render_failed'
  | 'analysis_failed'
  | 'internal_error'
export type ErrorDetails = {
  argument?: string
  path?: Path
  trackId?: TrackId
  clipId?: ClipId
  property?: string
  frame?: FrameNo
}
export type ArgumentIssue = {
  parameter?: string
  received?: string | number | boolean | null
  expected?: string
}
export type RunJsArgs = {
  description: string
  mode?: 'raw' | 'file'
  script: string
  options?: JsonObject
  timeoutMs?: PositiveInt
}
export type Shown = { type: 'text'; text: string } | { type: 'image'; attachmentIndex: Nat }
export type RunErrorCode =
  | SdkErrorCode
  | 'runtime_busy'
  | 'js_syntax'
  | 'js_error'
  | 'cancelled'
  | 'timeout'
  | 'workspace_changed'
  | 'memory_exceeded'
  | 'worker_lost'
export type ScriptFrame = {
  file: string
  line: PositiveInt
  column?: PositiveInt
  functionName: string
  snippet?: string
}
export type RunFailure = ArgumentIssue & {
  code: RunErrorCode
  message: string
  line?: PositiveInt
  frames?: ScriptFrame[]
  tool?: string
  subcallId?: string
  details?: ErrorDetails
}
export type RunOutput = {
  shown: Shown[]
  scriptPath?: Path
  revision?: Revision
  subcalls: { succeeded: Nat; failed: Nat }
  failure?: RunFailure
}
export interface VideoWriter {
  write(frame: DisplayImage): void
  close(): EncodedWriteResult<'media', 'media.webm'>
  abort(): void
}
export interface Sdk {
  'help'(name?: string): string
  'outputText'(...values: (JsonValue | NDArrayRef)[]): void
  'outputImage'(caption: string, frame: DisplayImage): void
  'project.get'(): Project
  'project.update'(base: Project, changes: ProjectChanges): Project
  'time.code2frame'(code: Timecode): FrameNo
  'time.code2second'(code: Timecode): Seconds
  'time.frame2code'(frame: FrameNo): Timecode
  'time.frame2second'(frame: FrameNo): Seconds
  'time.second2code'(second: Seconds): Timecode
  'time.second2frame'(second: Seconds): FrameNo
  'time.resolveCut'(clip: TimedClip, timeBase: TimeBase, frame: FrameNo): CutPosition
  'fs.glob'(pattern: string, opts?: GlobOptions): GlobResult
  'fs.grep'(pattern: string, opts?: GrepOptions & { outputMode?: 'content' }): GrepResult<LineHit>
  'fs.grep'(
    pattern: string,
    opts: GrepOptions & { outputMode: 'files_with_matches' },
  ): GrepResult<Path>
  'fs.grep'(pattern: string, opts: GrepOptions & { outputMode: 'count' }): GrepResult<FileHit>
  'fs.stat'(path: Path): FileStat
  'fs.readText'(path: Path, opts?: ReadTextOptions): TextRead
  'fs.write'(path: Path, value: string | JsonObject | JsonValue[]): TextWriteResult
  'fs.write'(
    path: Path,
    value: DisplayImage,
  ): EncodedWriteResult<'media', 'media.png' | 'media.jpg' | 'media.webp'>
  'fs.write'(path: Path, value: NDArrayRef): EncodedWriteResult<'binary', 'binary.npy'>
  'fs.writeText'(path: Path, content: string): TextWrite
  'fs.mkdir'(path: Path, opts?: MkdirOptions): CreatedDirectory
  'fs.move'(source: Path, target: Path): [Moved]
  'fs.move'(source: NonEmpty<Path>, target: Path): NonEmpty<Moved>
  'fs.importAttachment'(attachmentId: AttachmentId, targetDir?: Path): { path: Path }
  'fs.delete'(path: Path, opts: { dryRun: true; recursive?: boolean }): { preview: DeletePreview }
  'fs.delete'(path: Path, opts?: { dryRun?: false; recursive?: boolean }): DeleteResult
  'fs.createVideo'(
    path: Path,
    options: { width: PositiveInt; height: PositiveInt; fps: 30; pixelFormat?: 'rgba' | 'gray8' },
  ): VideoWriter
  'fs.readArray'(path: Path): NDArrayRef
  'timeline.tracks'(opts: TrackQuery & { includeClips: true }): TrackWithClips[]
  'timeline.tracks'(opts?: TrackQuery): Track[]
  'timeline.clips'(opts?: ClipQuery): ClipRef[]
  'timeline.addTrack'(type: TrackType, index?: Nat): Track
  'timeline.updateTrack'(track: Track, changes: TrackChanges): Track
  'timeline.moveTrack'(track: Track, toIndex: Nat): Track
  'timeline.removeTrack'(track: Track): RemovedTrack
  'timeline.insert'(path: Path, opts: MediaInsert | EffectInsert): ClipRef
  'clip.get'(id: ClipId): FullClip
  'clip.get'(id: ClipId, opts: GetClipOptions): Clip
  'clip.update'<C extends VideoClip | AudioClip | ImageClip>(base: C, changes: MediaChanges): C
  'clip.update'(base: EffectClip, changes: EffectChanges): EffectClip
  'clip.move'<C extends Clip>(base: C, opts: MoveClipOptions): C
  'clip.resize'<C extends VideoClip | AudioClip | ImageClip>(base: C, bounds: OneBoundary): C
  'clip.resize'(base: EffectClip, bounds: EffectBounds): EffectClip
  'clip.split'(base: TimedClip, cuts: Cuts | SceneCuts): NonEmpty<ClipRef>
  'clip.split'(
    base: ImageClip,
    cuts: { timeBase: 'timeline'; frames: NonEmpty<FrameNo> },
  ): NonEmpty<ClipRef>
  'clip.remove'(clips: NonEmpty<ClipRef>): RemovedClips
  'effects.compile'(path: Path): CompileResult
  'media.readVisual'(source: Path): Frame
  'media.readVisual'(source: Path, at: FrameNo): Frame
  'media.readVisual'(source: Path, at: FrameNo, options: { pixelFormat: 'gray8' }): ImageMat
  'media.readVisual'(source: ImageAttachment): Frame
  'media.readVisual'(source: TimelineSource, at: FrameNo): Frame
  'ai.detectScenes'(clip: VideoClip): SceneCuts
  'ai.detectBeats'(path: Path, options?: SourceRange): BeatDetection
  'ai.analyzeMusic'(path: Path): MusicAnalysis
  'ai.selectSubject'(
    image: DisplayImage,
    options: SubjectPrompt & { quality?: SubjectQuality },
  ): SubjectSelection
  'ai.segmentPortrait'(path: Path, options?: PortraitOptions): MaskStream
  'ai.segmentSubject'(path: Path, options: SubjectOptions): MaskStream
  'ai.trackSubject'(path: Path, options: TrackingOptions): SubjectSample[]
  'ai.detectFaces'(image: DisplayImage, options?: FaceDetectOptions): FaceHit[]
  'ai.detectFaces'(path: Path, options?: FaceDetectOptions & VisionRange): VisionStream<FaceHit>
  'ai.detectObjects'(image: DisplayImage, options?: ObjectDetectOptions): ObjectHit[]
  'ai.detectObjects'(
    path: Path,
    options?: ObjectDetectOptions & VisionRange,
  ): VisionStream<ObjectHit>
  'ai.faceLandmarks'(image: DisplayImage, options?: FaceMeshOptions): FaceMesh[]
  'ai.faceLandmarks'(path: Path, options?: FaceMeshOptions & VisionRange): VisionStream<FaceMesh>
  'ai.poseLandmarks'(image: DisplayImage, options?: PoseMeshOptions): BodyPart[]
  'ai.poseLandmarks'(path: Path, options?: PoseMeshOptions & VisionRange): VisionStream<BodyPart>
  'ai.handLandmarks'(image: DisplayImage, options?: HandMeshOptions): HandMesh[]
  'ai.handLandmarks'(path: Path, options?: HandMeshOptions & VisionRange): VisionStream<HandMesh>
  'ai.holisticLandmarks'(image: DisplayImage, options?: HolisticOptions): HolisticPerson[]
  'ai.holisticLandmarks'(
    path: Path,
    options?: HolisticOptions & VisionRange,
  ): VisionStream<HolisticPerson>
}
export const runErrorCodes: readonly string[] = [
  'unavailable',
  'invalid_arguments',
  'invalid_value',
  'invalid_time',
  'invalid_range',
  'not_serializable',
  'invalid_handle',
  'invalid_snapshot',
  'match_failed',
  'path_invalid',
  'path_not_found',
  'path_exists',
  'directory_not_found',
  'directory_not_empty',
  'root_protected',
  'read_only',
  'invalid_pattern',
  'unsupported_asset_type',
  'unsupported_extension',
  'content_missing',
  'invalid_content_type',
  'unsupported_encoding',
  'text_too_large',
  'read_failed',
  'persistence_failed',
  'attachment_not_found',
  'asset_not_ready',
  'track_not_found',
  'invalid_track_type',
  'last_track',
  'clip_not_found',
  'clip_not_ready',
  'clip_changed',
  'unsupported_clip_type',
  'invalid_source_range',
  'invalid_split_time',
  'group_not_supported',
  'missing_group',
  'invalid_property',
  'time_out_of_range',
  'effect_package_invalid',
  'not_an_effect_package',
  'invalid_binding',
  'decode_failed',
  'render_failed',
  'analysis_failed',
  'internal_error',
  'runtime_busy',
  'js_syntax',
  'js_error',
  'cancelled',
  'timeout',
  'workspace_changed',
  'memory_exceeded',
  'worker_lost',
]
export const shortForms = {
  help: 'name?',
  outputText: '...values',
  outputImage: 'caption, frame',
  'project.get': '',
  'project.update': 'base, changes',
  'time.code2frame': 'code',
  'time.code2second': 'code',
  'time.frame2code': 'frame',
  'time.frame2second': 'frame',
  'time.second2code': 'second',
  'time.second2frame': 'second',
  'time.resolveCut': 'clip, timeBase, frame',
  'fs.glob': 'pattern, opts?',
  'fs.grep': 'pattern, opts?',
  'fs.stat': 'path',
  'fs.readText': 'path, opts?',
  'fs.write': 'path, value',
  'fs.writeText': 'path, content',
  'fs.mkdir': 'path, opts?',
  'fs.move': 'source, target',
  'fs.importAttachment': 'attachmentId, targetDir?',
  'fs.delete': 'path, opts?',
  'fs.createVideo': 'path, options',
  'fs.readArray': 'path',
  'timeline.tracks': 'opts?',
  'timeline.clips': 'opts?',
  'timeline.addTrack': 'type, index?',
  'timeline.updateTrack': 'track, changes',
  'timeline.moveTrack': 'track, toIndex',
  'timeline.removeTrack': 'track',
  'timeline.insert': 'path, opts',
  'clip.get': 'id, opts?',
  'clip.update': 'base, changes',
  'clip.move': 'base, opts',
  'clip.resize': 'base, bounds',
  'clip.split': 'base, cuts',
  'clip.remove': 'clips',
  'effects.compile': 'path',
  'media.readVisual': 'source, at?, options?',
  'ai.detectScenes': 'clip',
  'ai.detectBeats': 'path, options?',
  'ai.analyzeMusic': 'path',
  'ai.selectSubject': 'image, options',
  'ai.segmentPortrait': 'path, options?',
  'ai.segmentSubject': 'path, options',
  'ai.trackSubject': 'path, options',
  'ai.detectFaces': 'image|path, options?',
  'ai.detectObjects': 'image|path, options?',
  'ai.faceLandmarks': 'image|path, options?',
  'ai.poseLandmarks': 'image|path, options?',
  'ai.handLandmarks': 'image|path, options?',
  'ai.holisticLandmarks': 'image|path, options?',
}
export const signatures = {
  help: { min: 0, max: 1, signatures: ['(name?: string): string'], types: [] },
  outputText: {
    min: 0,
    max: null,
    signatures: ['(...values: (JsonValue | NDArrayRef)[]): void'],
    types: ['JsonValue', 'JsonObject', 'NDArrayRef'],
  },
  outputImage: {
    min: 2,
    max: 2,
    signatures: ['(caption: string, frame: DisplayImage): void'],
    types: ['DisplayImage', 'Frame', 'PositiveInt', 'Int', 'ImageMat'],
  },
  'project.get': {
    min: 0,
    max: 0,
    signatures: ['(): Project'],
    types: ['Project', 'Canvas', 'PositiveInt', 'Int', 'PresetKey'],
  },
  'project.update': {
    min: 2,
    max: 2,
    signatures: ['(base: Project, changes: ProjectChanges): Project'],
    types: [
      'Project',
      'Canvas',
      'PositiveInt',
      'Int',
      'PresetKey',
      'ProjectChanges',
      'CanvasChange',
    ],
  },
  'time.code2frame': {
    min: 1,
    max: 1,
    signatures: ['(code: Timecode): FrameNo'],
    types: ['Timecode', 'FrameNo', 'Nat', 'Int'],
  },
  'time.code2second': {
    min: 1,
    max: 1,
    signatures: ['(code: Timecode): Seconds'],
    types: ['Timecode', 'Seconds'],
  },
  'time.frame2code': {
    min: 1,
    max: 1,
    signatures: ['(frame: FrameNo): Timecode'],
    types: ['FrameNo', 'Nat', 'Int', 'Timecode'],
  },
  'time.frame2second': {
    min: 1,
    max: 1,
    signatures: ['(frame: FrameNo): Seconds'],
    types: ['FrameNo', 'Nat', 'Int', 'Seconds'],
  },
  'time.second2code': {
    min: 1,
    max: 1,
    signatures: ['(second: Seconds): Timecode'],
    types: ['Seconds', 'Timecode'],
  },
  'time.second2frame': {
    min: 1,
    max: 1,
    signatures: ['(second: Seconds): FrameNo'],
    types: ['Seconds', 'FrameNo', 'Nat', 'Int'],
  },
  'time.resolveCut': {
    min: 3,
    max: 3,
    signatures: ['(clip: TimedClip, timeBase: TimeBase, frame: FrameNo): CutPosition'],
    types: [
      'TimedClip',
      'VideoClip',
      'ClipBase',
      'ClipRange',
      'ClipId',
      'TrackId',
      'FrameNo',
      'Nat',
      'Int',
      'Overlap',
      'PositiveInt',
      'Path',
      'TimedRange',
      'Visual',
      'Point',
      'Size',
      'BlendMode',
      'Audio',
      'AudioClip',
      'TimeBase',
      'CutPosition',
    ],
  },
  'fs.glob': {
    min: 1,
    max: 2,
    signatures: ['(pattern: string, opts?: GlobOptions): GlobResult'],
    types: ['GlobOptions', 'Path', 'Family', 'PositiveInt', 'Int', 'GlobResult', 'Entry'],
  },
  'fs.grep': {
    min: 1,
    max: 2,
    signatures: [
      "(pattern: string, opts?: GrepOptions & { outputMode?: 'content' }): GrepResult<LineHit>",
      "(pattern: string, opts: GrepOptions & { outputMode: 'files_with_matches' }): GrepResult<Path>",
      "(pattern: string, opts: GrepOptions & { outputMode: 'count' }): GrepResult<FileHit>",
    ],
    types: [
      'GrepOptions',
      'Path',
      'Nat',
      'Int',
      'PositiveInt',
      'GrepResult',
      'Scan',
      'LineHit',
      'FileHit',
    ],
  },
  'fs.stat': {
    min: 1,
    max: 1,
    signatures: ['(path: Path): FileStat'],
    types: [
      'Path',
      'FileStat',
      'Nat',
      'Int',
      'AssetCapability',
      'TextFormat',
      'VideoFormat',
      'AudioFormat',
      'ImageFormat',
      'MediaInfo',
      'MediaType',
      'PositiveInt',
      'ArrayInfo',
      'NonEmpty',
    ],
  },
  'fs.readText': {
    min: 1,
    max: 2,
    signatures: ['(path: Path, opts?: ReadTextOptions): TextRead'],
    types: ['Path', 'ReadTextOptions', 'PositiveInt', 'Int', 'TextRead', 'Revision', 'Nat'],
  },
  'fs.write': {
    min: 2,
    max: 2,
    signatures: [
      '(path: Path, value: string | JsonObject | JsonValue[]): TextWriteResult',
      "(path: Path, value: DisplayImage): EncodedWriteResult<\n    'media', 'media.png' | 'media.jpg' | 'media.webp'\n  >",
      "(path: Path, value: NDArrayRef): EncodedWriteResult<'binary', 'binary.npy'>",
    ],
    types: [
      'Path',
      'JsonObject',
      'JsonValue',
      'TextWriteResult',
      'TextWrite',
      'Revision',
      'Nat',
      'Int',
      'TextFormat',
      'DisplayImage',
      'Frame',
      'PositiveInt',
      'ImageMat',
      'EncodedWriteResult',
      'NDArrayRef',
    ],
  },
  'fs.writeText': {
    min: 2,
    max: 2,
    signatures: ['(path: Path, content: string): TextWrite'],
    types: ['Path', 'TextWrite', 'Revision'],
  },
  'fs.mkdir': {
    min: 1,
    max: 2,
    signatures: ['(path: Path, opts?: MkdirOptions): CreatedDirectory'],
    types: ['Path', 'MkdirOptions', 'CreatedDirectory'],
  },
  'fs.move': {
    min: 2,
    max: 2,
    signatures: [
      '(source: Path, target: Path): [Moved]',
      '(source: NonEmpty<Path>, target: Path): NonEmpty<Moved>',
    ],
    types: ['Path', 'Moved', 'NonEmpty'],
  },
  'fs.importAttachment': {
    min: 1,
    max: 2,
    signatures: ['(attachmentId: AttachmentId, targetDir?: Path): { path: Path }'],
    types: ['AttachmentId', 'Path'],
  },
  'fs.delete': {
    min: 1,
    max: 2,
    signatures: [
      '(path: Path, opts: { dryRun: true, recursive?: boolean }): { preview: DeletePreview }',
      '(path: Path, opts?: { dryRun?: false, recursive?: boolean }): DeleteResult',
    ],
    types: [
      'Path',
      'DeletePreview',
      'DeleteEntry',
      'Family',
      'Nat',
      'Int',
      'TimelineRef',
      'FrameNo',
      'DeleteResult',
    ],
  },
  'fs.createVideo': {
    min: 2,
    max: 2,
    signatures: [
      "(path: Path, options: { width: PositiveInt, height: PositiveInt, fps: 30, pixelFormat?: 'rgba' | 'gray8' }): VideoWriter",
    ],
    types: [
      'Path',
      'PositiveInt',
      'Int',
      'VideoWriter',
      'DisplayImage',
      'Frame',
      'ImageMat',
      'EncodedWriteResult',
      'Nat',
    ],
  },
  'fs.readArray': {
    min: 1,
    max: 1,
    signatures: ['(path: Path): NDArrayRef'],
    types: ['Path', 'NDArrayRef'],
  },
  'timeline.tracks': {
    min: 0,
    max: 1,
    signatures: [
      '(opts: TrackQuery & { includeClips: true }): TrackWithClips[]',
      '(opts?: TrackQuery): Track[]',
    ],
    types: [
      'TrackQuery',
      'RangeFilter',
      'NonEmpty',
      'TrackId',
      'FrameNo',
      'Nat',
      'Int',
      'TrackType',
      'TrackWithClips',
      'Track',
      'ClipRef',
      'MediaRef',
      'ClipRange',
      'ClipId',
      'MediaType',
      'EffectRef',
      'Overlap',
    ],
  },
  'timeline.clips': {
    min: 0,
    max: 1,
    signatures: ['(opts?: ClipQuery): ClipRef[]'],
    types: [
      'ClipQuery',
      'RangeFilter',
      'NonEmpty',
      'TrackId',
      'FrameNo',
      'Nat',
      'Int',
      'MediaType',
      'ClipKind',
      'ClipRef',
      'MediaRef',
      'ClipRange',
      'ClipId',
      'EffectRef',
      'Overlap',
    ],
  },
  'timeline.addTrack': {
    min: 1,
    max: 2,
    signatures: ['(type: TrackType, index?: Nat): Track'],
    types: [
      'TrackType',
      'Nat',
      'Int',
      'Track',
      'TrackId',
      'ClipRef',
      'MediaRef',
      'ClipRange',
      'ClipId',
      'FrameNo',
      'MediaType',
      'EffectRef',
      'Overlap',
    ],
  },
  'timeline.updateTrack': {
    min: 2,
    max: 2,
    signatures: ['(track: Track, changes: TrackChanges): Track'],
    types: [
      'Track',
      'TrackId',
      'Nat',
      'Int',
      'TrackType',
      'ClipRef',
      'MediaRef',
      'ClipRange',
      'ClipId',
      'FrameNo',
      'MediaType',
      'EffectRef',
      'Overlap',
      'TrackChanges',
    ],
  },
  'timeline.moveTrack': {
    min: 2,
    max: 2,
    signatures: ['(track: Track, toIndex: Nat): Track'],
    types: [
      'Track',
      'TrackId',
      'Nat',
      'Int',
      'TrackType',
      'ClipRef',
      'MediaRef',
      'ClipRange',
      'ClipId',
      'FrameNo',
      'MediaType',
      'EffectRef',
      'Overlap',
    ],
  },
  'timeline.removeTrack': {
    min: 1,
    max: 1,
    signatures: ['(track: Track): RemovedTrack'],
    types: [
      'Track',
      'TrackId',
      'Nat',
      'Int',
      'TrackType',
      'ClipRef',
      'MediaRef',
      'ClipRange',
      'ClipId',
      'FrameNo',
      'MediaType',
      'EffectRef',
      'Overlap',
      'RemovedTrack',
    ],
  },
  'timeline.insert': {
    min: 2,
    max: 2,
    signatures: ['(path: Path, opts: MediaInsert | EffectInsert): ClipRef'],
    types: [
      'Path',
      'MediaInsert',
      'InsertAt',
      'TrackId',
      'FrameNo',
      'Nat',
      'Int',
      'EffectInsert',
      'PositiveInt',
      'ClipRef',
      'MediaRef',
      'ClipRange',
      'ClipId',
      'MediaType',
      'EffectRef',
      'Overlap',
    ],
  },
  'clip.get': {
    min: 1,
    max: 2,
    signatures: ['(id: ClipId): FullClip', '(id: ClipId, opts: GetClipOptions): Clip'],
    types: [
      'ClipId',
      'FullClip',
      'VideoClip',
      'ClipBase',
      'ClipRange',
      'TrackId',
      'FrameNo',
      'Nat',
      'Int',
      'Overlap',
      'PositiveInt',
      'Path',
      'TimedRange',
      'Visual',
      'Point',
      'Size',
      'BlendMode',
      'Audio',
      'AudioClip',
      'ImageClip',
      'EffectClip',
      'EffectProperties',
      'ParamValue',
      'ParamDefinition',
      'NonEmpty',
      'ParamOption',
      'GetClipOptions',
      'ClipGroup',
      'Clip',
      'TimedClip',
    ],
  },
  'clip.update': {
    min: 2,
    max: 2,
    signatures: [
      '<C extends VideoClip | AudioClip | ImageClip>(base: C, changes: MediaChanges): C',
      '(base: EffectClip, changes: EffectChanges): EffectClip',
    ],
    types: [
      'VideoClip',
      'ClipBase',
      'ClipRange',
      'ClipId',
      'TrackId',
      'FrameNo',
      'Nat',
      'Int',
      'Overlap',
      'PositiveInt',
      'Path',
      'TimedRange',
      'Visual',
      'Point',
      'Size',
      'BlendMode',
      'Audio',
      'AudioClip',
      'ImageClip',
      'MediaChanges',
      'EffectClip',
      'EffectProperties',
      'ParamValue',
      'ParamDefinition',
      'NonEmpty',
      'ParamOption',
      'EffectChanges',
    ],
  },
  'clip.move': {
    min: 2,
    max: 2,
    signatures: ['<C extends Clip>(base: C, opts: MoveClipOptions): C'],
    types: [
      'Clip',
      'TimedClip',
      'VideoClip',
      'ClipBase',
      'ClipRange',
      'ClipId',
      'TrackId',
      'FrameNo',
      'Nat',
      'Int',
      'Overlap',
      'PositiveInt',
      'Path',
      'TimedRange',
      'Visual',
      'Point',
      'Size',
      'BlendMode',
      'Audio',
      'AudioClip',
      'ImageClip',
      'EffectClip',
      'EffectProperties',
      'ParamValue',
      'ParamDefinition',
      'NonEmpty',
      'ParamOption',
      'MoveClipOptions',
    ],
  },
  'clip.resize': {
    min: 2,
    max: 2,
    signatures: [
      '<C extends VideoClip | AudioClip | ImageClip>(base: C, bounds: OneBoundary): C',
      '(base: EffectClip, bounds: EffectBounds): EffectClip',
    ],
    types: [
      'VideoClip',
      'ClipBase',
      'ClipRange',
      'ClipId',
      'TrackId',
      'FrameNo',
      'Nat',
      'Int',
      'Overlap',
      'PositiveInt',
      'Path',
      'TimedRange',
      'Visual',
      'Point',
      'Size',
      'BlendMode',
      'Audio',
      'AudioClip',
      'ImageClip',
      'OneBoundary',
      'EffectClip',
      'EffectProperties',
      'ParamValue',
      'ParamDefinition',
      'NonEmpty',
      'ParamOption',
      'EffectBounds',
    ],
  },
  'clip.split': {
    min: 2,
    max: 2,
    signatures: [
      '(base: TimedClip, cuts: Cuts | SceneCuts): NonEmpty<ClipRef>',
      "(base: ImageClip, cuts: { timeBase: 'timeline', frames: NonEmpty<FrameNo> }): NonEmpty<ClipRef>",
    ],
    types: [
      'TimedClip',
      'VideoClip',
      'ClipBase',
      'ClipRange',
      'ClipId',
      'TrackId',
      'FrameNo',
      'Nat',
      'Int',
      'Overlap',
      'PositiveInt',
      'Path',
      'TimedRange',
      'Visual',
      'Point',
      'Size',
      'BlendMode',
      'Audio',
      'AudioClip',
      'Cuts',
      'TimeBase',
      'NonEmpty',
      'SceneCuts',
      'ClipRef',
      'MediaRef',
      'MediaType',
      'EffectRef',
      'ImageClip',
    ],
  },
  'clip.remove': {
    min: 1,
    max: 1,
    signatures: ['(clips: NonEmpty<ClipRef>): RemovedClips'],
    types: [
      'NonEmpty',
      'ClipRef',
      'MediaRef',
      'ClipRange',
      'ClipId',
      'TrackId',
      'FrameNo',
      'Nat',
      'Int',
      'MediaType',
      'EffectRef',
      'Overlap',
      'RemovedClips',
    ],
  },
  'effects.compile': {
    min: 1,
    max: 1,
    signatures: ['(path: Path): CompileResult'],
    types: ['Path', 'CompileResult', 'Nat', 'Int', 'CompileFailure'],
  },
  'media.readVisual': {
    min: 1,
    max: 3,
    signatures: [
      '(source: Path): Frame',
      '(source: Path, at: FrameNo): Frame',
      "(source: Path, at: FrameNo, options: { pixelFormat: 'gray8' }): ImageMat",
      '(source: ImageAttachment): Frame',
      '(source: TimelineSource, at: FrameNo): Frame',
    ],
    types: [
      'Path',
      'Frame',
      'PositiveInt',
      'Int',
      'FrameNo',
      'Nat',
      'ImageMat',
      'ImageAttachment',
      'AttachmentId',
      'TimelineSource',
    ],
  },
  'ai.detectScenes': {
    min: 1,
    max: 1,
    signatures: ['(clip: VideoClip): SceneCuts'],
    types: [
      'VideoClip',
      'ClipBase',
      'ClipRange',
      'ClipId',
      'TrackId',
      'FrameNo',
      'Nat',
      'Int',
      'Overlap',
      'PositiveInt',
      'Path',
      'TimedRange',
      'Visual',
      'Point',
      'Size',
      'BlendMode',
      'Audio',
      'SceneCuts',
    ],
  },
  'ai.detectBeats': {
    min: 1,
    max: 2,
    signatures: ['(path: Path, options?: SourceRange): BeatDetection'],
    types: ['Path', 'SourceRange', 'FrameNo', 'Nat', 'Int', 'BeatDetection'],
  },
  'ai.analyzeMusic': {
    min: 1,
    max: 1,
    signatures: ['(path: Path): MusicAnalysis'],
    types: ['Path', 'MusicAnalysis'],
  },
  'ai.selectSubject': {
    min: 2,
    max: 2,
    signatures: [
      '(image: DisplayImage, options: SubjectPrompt & { quality?: SubjectQuality }): SubjectSelection',
    ],
    types: [
      'DisplayImage',
      'Frame',
      'PositiveInt',
      'Int',
      'ImageMat',
      'SubjectPrompt',
      'NonEmpty',
      'SubjectPoint',
      'SubjectBox',
      'SubjectQuality',
      'SubjectSelection',
    ],
  },
  'ai.segmentPortrait': {
    min: 1,
    max: 2,
    signatures: ['(path: Path, options?: PortraitOptions): MaskStream'],
    types: [
      'Path',
      'PortraitOptions',
      'SourceRange',
      'FrameNo',
      'Nat',
      'Int',
      'MaskStream',
      'ImageMat',
      'PositiveInt',
    ],
  },
  'ai.segmentSubject': {
    min: 2,
    max: 2,
    signatures: ['(path: Path, options: SubjectOptions): MaskStream'],
    types: [
      'Path',
      'SubjectOptions',
      'SourceRange',
      'FrameNo',
      'Nat',
      'Int',
      'ImageMat',
      'PositiveInt',
      'SubjectQuality',
      'MaskStream',
    ],
  },
  'ai.trackSubject': {
    min: 2,
    max: 2,
    signatures: ['(path: Path, options: TrackingOptions): SubjectSample[]'],
    types: ['Path', 'TrackingOptions', 'FrameNo', 'Nat', 'Int', 'SubjectBox', 'SubjectSample'],
  },
  'ai.detectFaces': {
    min: 1,
    max: 2,
    signatures: [
      '(image: DisplayImage, options?: FaceDetectOptions): FaceHit[]',
      '(path: Path, options?: FaceDetectOptions & VisionRange): VisionStream<FaceHit>',
    ],
    types: [
      'DisplayImage',
      'Frame',
      'PositiveInt',
      'Int',
      'ImageMat',
      'FaceDetectOptions',
      'FaceHit',
      'SubjectBox',
      'Point',
      'Path',
      'VisionRange',
      'SourceRange',
      'FrameNo',
      'Nat',
      'VisionStream',
    ],
  },
  'ai.detectObjects': {
    min: 1,
    max: 2,
    signatures: [
      '(image: DisplayImage, options?: ObjectDetectOptions): ObjectHit[]',
      '(path: Path, options?: ObjectDetectOptions & VisionRange): VisionStream<ObjectHit>',
    ],
    types: [
      'DisplayImage',
      'Frame',
      'PositiveInt',
      'Int',
      'ImageMat',
      'ObjectDetectOptions',
      'NonEmpty',
      'ObjectHit',
      'SubjectBox',
      'Path',
      'VisionRange',
      'SourceRange',
      'FrameNo',
      'Nat',
      'VisionStream',
    ],
  },
  'ai.faceLandmarks': {
    min: 1,
    max: 2,
    signatures: [
      '(image: DisplayImage, options?: FaceMeshOptions): FaceMesh[]',
      '(path: Path, options?: FaceMeshOptions & VisionRange): VisionStream<FaceMesh>',
    ],
    types: [
      'DisplayImage',
      'Frame',
      'PositiveInt',
      'Int',
      'ImageMat',
      'FaceMeshOptions',
      'FaceMesh',
      'VisionPoint',
      'Point',
      'VisionShape',
      'VisionMatrix',
      'Path',
      'VisionRange',
      'SourceRange',
      'FrameNo',
      'Nat',
      'VisionStream',
    ],
  },
  'ai.poseLandmarks': {
    min: 1,
    max: 2,
    signatures: [
      '(image: DisplayImage, options?: PoseMeshOptions): BodyPart[]',
      '(path: Path, options?: PoseMeshOptions & VisionRange): VisionStream<BodyPart>',
    ],
    types: [
      'DisplayImage',
      'Frame',
      'PositiveInt',
      'Int',
      'ImageMat',
      'PoseMeshOptions',
      'BodyPart',
      'VisionPoint',
      'Point',
      'VisionWorldPoint',
      'Path',
      'VisionRange',
      'SourceRange',
      'FrameNo',
      'Nat',
      'VisionStream',
    ],
  },
  'ai.handLandmarks': {
    min: 1,
    max: 2,
    signatures: [
      '(image: DisplayImage, options?: HandMeshOptions): HandMesh[]',
      '(path: Path, options?: HandMeshOptions & VisionRange): VisionStream<HandMesh>',
    ],
    types: [
      'DisplayImage',
      'Frame',
      'PositiveInt',
      'Int',
      'ImageMat',
      'HandMeshOptions',
      'HandMesh',
      'BodyPart',
      'VisionPoint',
      'Point',
      'VisionWorldPoint',
      'Path',
      'VisionRange',
      'SourceRange',
      'FrameNo',
      'Nat',
      'VisionStream',
    ],
  },
  'ai.holisticLandmarks': {
    min: 1,
    max: 2,
    signatures: [
      '(image: DisplayImage, options?: HolisticOptions): HolisticPerson[]',
      '(path: Path, options?: HolisticOptions & VisionRange): VisionStream<HolisticPerson>',
    ],
    types: [
      'DisplayImage',
      'Frame',
      'PositiveInt',
      'Int',
      'ImageMat',
      'HolisticOptions',
      'HolisticPerson',
      'FaceMesh',
      'VisionPoint',
      'Point',
      'VisionShape',
      'VisionMatrix',
      'BodyPart',
      'VisionWorldPoint',
      'Path',
      'VisionRange',
      'SourceRange',
      'FrameNo',
      'Nat',
      'VisionStream',
    ],
  },
}
export const definitions: Record<string, string> = {
  JsonValue: 'type JsonValue = string | number | boolean | null | JsonObject | JsonValue[]',
  JsonObject: 'type JsonObject = { [key: string]: JsonValue, [key: symbol]: never }',
  NDArrayRef: 'type NDArrayRef = { readonly [arrayTag]: true }',
  DisplayImage: 'type DisplayImage = Frame | ImageMat',
  Frame:
    'type Frame = { readonly [frameTag]: true, readonly width: PositiveInt, readonly height: PositiveInt }',
  PositiveInt: 'type PositiveInt = Int',
  Int: 'type Int = number',
  ImageMat:
    'type ImageMat = { readonly [matTag]: true, readonly width: PositiveInt, readonly height: PositiveInt }',
  Project: 'type Project = { name: string, description: string, canvas: Canvas }',
  Canvas: 'type Canvas = { width: PositiveInt, height: PositiveInt, presetKey: PresetKey | null }',
  PresetKey:
    "type PresetKey =\n  | 'landscape_4k' | 'landscape_1440p' | 'landscape_1080p' | 'landscape_720p' | 'landscape_480p'\n  | 'portrait_4k' | 'portrait_1440p' | 'portrait_1080p' | 'portrait_720p' | 'portrait_480p'\n  | 'square_1080' | 'square_720' | 'ultrawide_21_9' | 'ultrawide_32_9'",
  ProjectChanges:
    'type ProjectChanges = { name?: string, description?: string, canvas?: CanvasChange }',
  CanvasChange:
    'type CanvasChange = { presetKey: PresetKey } | { width: PositiveInt, height: PositiveInt }',
  Timecode: 'type Timecode = string',
  FrameNo: 'type FrameNo = Nat',
  Nat: 'type Nat = Int',
  Seconds: 'type Seconds = number',
  TimedClip: 'type TimedClip = VideoClip | AudioClip',
  VideoClip:
    "type VideoClip = ClipBase & TimedRange & {\n  kind: 'clip', mediaType: 'video', visual?: Visual, audio?: Audio\n}",
  ClipBase: 'type ClipBase = ClipRange & Overlap & { duration: PositiveInt, path: Path | null }',
  ClipRange: 'type ClipRange = { id: ClipId, trackId: TrackId, start: FrameNo, stop: FrameNo }',
  ClipId: 'type ClipId = string',
  TrackId: 'type TrackId = string',
  Overlap: 'type Overlap = { warning?: string, overlapClipIds?: ClipId[] }',
  Path: 'type Path = string',
  TimedRange: 'type TimedRange = { sourceStart: FrameNo, sourceStop: FrameNo }',
  Visual:
    'type Visual = {\n  position: Point\n  size: Size\n  rotation: number\n  blendIntensity: number\n  blendMode: BlendMode\n  proportionalScale: boolean\n}',
  Point: 'type Point = { x: number, y: number }',
  Size: 'type Size = { width: number, height: number }',
  BlendMode:
    "type BlendMode = 'normal' | 'color-dodge' | 'linear-burn' | 'hard-light'\n  | 'multiply' | 'color-burn' | 'overlay' | 'lighten' | 'darken' | 'soft-light' | 'screen'",
  Audio: 'type Audio = { volume: number, isMuted: boolean }',
  AudioClip:
    "type AudioClip = ClipBase & TimedRange & { kind: 'clip', mediaType: 'audio', audio?: Audio }",
  TimeBase: "type TimeBase = 'source' | 'timeline'",
  CutPosition: 'type CutPosition = { sourceFrame: FrameNo, timelineFrame: FrameNo }',
  GlobOptions:
    "type GlobOptions = {\n  path?: Path\n  include?: 'files' | 'directories' | 'all'\n  family?: Family\n  limit?: PositiveInt\n}",
  Family: "type Family = 'text' | 'media' | 'font' | 'binary'",
  GlobResult: 'type GlobResult = { entries: Entry[], truncated: boolean }',
  Entry:
    "type Entry = { path: Path, owner?: 'custom-effect' } & (\n  | { kind: 'file', family: Family }\n  | { kind: 'directory' }\n)",
  GrepOptions:
    "type GrepOptions = {\n  path?: Path\n  caseSensitive?: boolean\n  contextLines?: Nat\n  maxMatches?: PositiveInt\n  timeoutMs?: PositiveInt\n  outputMode?: 'content' | 'files_with_matches' | 'count'\n}",
  GrepResult:
    "type GrepResult<T> = {\n  matches: T[]\n  matchCount: Nat\n  scanned: Scan\n  truncated: boolean\n  stopReason?: 'max_files' | 'max_bytes' | 'max_matches' | 'timeout'\n}",
  Scan: 'type Scan = {\n  files: Nat\n  bytes: Nat\n  skipped: { path: Path, reason: string }[]\n}',
  LineHit:
    'type LineHit = {\n  path: Path\n  line: PositiveInt\n  text: string\n  context?: { before: string[], after: string[] }\n}',
  FileHit: 'type FileHit = { path: Path, count: PositiveInt }',
  FileStat:
    "type FileStat = {\n  path: Path\n  byteLength: Nat\n  updatedAt: string\n  capabilities: AssetCapability[]\n} & (\n  | { family: 'text', format: TextFormat }\n  | { family: 'media', format: VideoFormat | AudioFormat | ImageFormat, media: MediaInfo }\n  | { family: 'font', format: 'font.ttf' | 'font.otf' }\n  | { family: 'binary', format: 'binary.cube' }\n  | { family: 'binary', format: 'binary.npy', array: ArrayInfo }\n)",
  AssetCapability:
    "type AssetCapability = 'preview.text' | 'preview.font' | 'preview.media' | 'edit.text'\n  | 'timeline.visual' | 'timeline.audio' | 'package.file'",
  TextFormat:
    "type TextFormat = 'text.json' | 'text.md' | 'text.txt' | 'text.js'\n  | 'text.glsl' | 'text.vert' | 'text.frag'",
  VideoFormat:
    "type VideoFormat = 'media.mp4' | 'media.m4v' | 'media.mov' | 'media.webm'\n  | 'media.mkv' | 'media.avi' | 'media.wmv' | 'media.flv' | 'media.3gp'",
  AudioFormat:
    "type AudioFormat = 'media.ogg' | 'media.mp3' | 'media.wav' | 'media.aac'\n  | 'media.flac' | 'media.m4a' | 'media.wma'",
  ImageFormat:
    "type ImageFormat = 'media.png' | 'media.jpg' | 'media.jpeg' | 'media.gif'\n  | 'media.webp' | 'media.bmp' | 'media.svg' | 'media.tiff'",
  MediaInfo:
    'type MediaInfo = {\n  mediaType: MediaType\n  width?: PositiveInt\n  height?: PositiveInt\n  duration?: Nat\n}',
  MediaType: "type MediaType = 'video' | 'image' | 'audio'",
  ArrayInfo:
    "type ArrayInfo = {\n  dtype: 'uint8' | 'int32' | 'float32' | 'float64' | 'bool'\n  shape: NonEmpty<PositiveInt>\n}",
  NonEmpty: 'type NonEmpty<T> = [T, ...T[]]',
  ReadTextOptions: 'type ReadTextOptions = { offset?: PositiveInt, limit?: PositiveInt }',
  TextRead:
    'type TextRead = {\n  path: Path\n  content: string\n  revision: Revision | null\n  totalLines: Nat\n  truncated: boolean\n}',
  Revision: 'type Revision = string',
  TextWriteResult:
    "type TextWriteResult = TextWrite & { byteLength: Nat } & (\n  | { family: 'text', format: TextFormat }\n  | { family: 'media', format: 'media.svg' }\n)",
  TextWrite: 'type TextWrite = { path: Path, revision: Revision, changed: boolean }',
  EncodedWriteResult:
    "type EncodedWriteResult<F extends 'media' | 'binary', T extends string> = {\n  path: Path\n  family: F\n  format: T\n  byteLength: Nat\n  revision: null\n  changed: true\n}",
  MkdirOptions: "type MkdirOptions = { parents?: boolean, type?: 'custom-effect' }",
  CreatedDirectory: 'type CreatedDirectory = { path: Path, createdDirectories: Path[] }',
  Moved: 'type Moved = { from: Path, to: Path }',
  AttachmentId: 'type AttachmentId = string',
  DeletePreview:
    'type DeletePreview = {\n  willDelete: DeleteEntry[]\n  directories: Nat\n  assets: Nat\n  timelineRefs: { count: Nat, items: TimelineRef[] }\n  remainingItems?: Nat\n}',
  DeleteEntry:
    "type DeleteEntry = {\n  path: Path\n  kind: Family | 'directory' | 'effect-package' | 'unsupported' | 'invalid'\n}",
  TimelineRef: 'type TimelineRef = { track: string, start: FrameNo, stop: FrameNo }',
  DeleteResult:
    'type DeleteResult = {\n  deleted: DeleteEntry\n  undoable: boolean\n  removedTimelineClips: Nat\n  warning?: string\n}',
  VideoWriter:
    "interface VideoWriter {\n  write(frame: DisplayImage): void\n  close(): EncodedWriteResult<'media', 'media.webm'>\n  abort(): void\n}",
  TrackQuery: 'type TrackQuery = RangeFilter & { type?: TrackType, includeClips?: boolean }',
  RangeFilter:
    'type RangeFilter = {\n  trackIds?: NonEmpty<TrackId>\n  start?: FrameNo\n  stop?: FrameNo\n}',
  TrackType: "type TrackType = 'video' | 'audio' | 'effect'",
  TrackWithClips: 'type TrackWithClips = Track & { clips: ClipRef[] }',
  Track:
    'type Track = {\n  id: TrackId\n  index: Nat\n  name: string\n  type: TrackType\n  visible: boolean\n  muted: boolean\n  clipCount: Nat\n  clips?: ClipRef[]\n}',
  ClipRef: 'type ClipRef = (MediaRef | EffectRef) & Overlap',
  MediaRef: "type MediaRef = ClipRange & { kind: 'clip', mediaType: MediaType }",
  EffectRef: "type EffectRef = ClipRange & { kind: 'custom-effect' }",
  ClipQuery: 'type ClipQuery = RangeFilter & { mediaType?: MediaType, kind?: ClipKind }',
  ClipKind: "type ClipKind = 'clip' | 'custom-effect'",
  TrackChanges: 'type TrackChanges = { name?: string, visible?: boolean, muted?: boolean }',
  RemovedTrack: 'type RemovedTrack = { trackId: TrackId, removedClipCount: Nat }',
  MediaInsert:
    'type MediaInsert = InsertAt & { sourceStart?: FrameNo, sourceStop?: FrameNo, duration?: never }',
  InsertAt: 'type InsertAt = { trackId: TrackId, start: FrameNo }',
  EffectInsert:
    'type EffectInsert = InsertAt & { duration?: PositiveInt, sourceStart?: never, sourceStop?: never }',
  FullClip:
    'type FullClip =\n  | (VideoClip & { visual: Visual, audio: Audio })\n  | (AudioClip & { audio: Audio })\n  | (ImageClip & { visual: Visual })\n  | (EffectClip & { effect: EffectProperties })',
  ImageClip: "type ImageClip = ClipBase & { kind: 'clip', mediaType: 'image', visual?: Visual }",
  EffectClip: "type EffectClip = ClipBase & { kind: 'custom-effect', effect?: EffectProperties }",
  EffectProperties:
    'type EffectProperties = {\n  params: Record<string, ParamValue>\n  definitions: Record<string, ParamDefinition>\n}',
  ParamValue: 'type ParamValue = number | boolean | string',
  ParamDefinition:
    "type ParamDefinition = { label?: string, description?: string } & (\n  | { type: 'number' | 'angle', default: number, min?: number, max?: number,\n      step?: number, precision?: Nat, unit?: string }\n  | { type: 'boolean', default: boolean }\n  | { type: 'enum', default: string, options: NonEmpty<ParamOption> }\n  | { type: 'text', default: string }\n  | { type: 'texture', default?: '' }\n)",
  ParamOption: 'type ParamOption = { value: string, label?: string }',
  GetClipOptions: 'type GetClipOptions = { groups?: ClipGroup[] }',
  ClipGroup: "type ClipGroup = 'visual' | 'audio' | 'effect'",
  Clip: 'type Clip = TimedClip | ImageClip | EffectClip',
  MediaChanges:
    "type MediaChanges = {\n  'visual.position.x'?: number\n  'visual.position.y'?: number\n  'visual.size.width'?: number\n  'visual.size.height'?: number\n  'visual.rotation'?: number\n  'visual.blendIntensity'?: number\n  'visual.blendMode'?: BlendMode\n  'visual.proportionalScale'?: boolean\n  'audio.volume'?: number\n  'audio.isMuted'?: boolean\n}",
  EffectChanges: 'type EffectChanges = { [path: `effect.${string}`]: ParamValue }',
  MoveClipOptions: 'type MoveClipOptions = { start: FrameNo, trackId?: TrackId }',
  OneBoundary:
    'type OneBoundary = { start: FrameNo, stop?: never } | { stop: FrameNo, start?: never }',
  EffectBounds: 'type EffectBounds = OneBoundary | { start: FrameNo, stop: FrameNo }',
  Cuts: 'type Cuts = { timeBase: TimeBase, frames: NonEmpty<FrameNo> }',
  SceneCuts: "type SceneCuts = { timeBase: 'source', frames: FrameNo[] }",
  RemovedClips: 'type RemovedClips = { removedIds: ClipId[] }',
  CompileResult:
    "type CompileResult = {\n  compiledItemCount: Nat\n  failures: CompileFailure[]\n  compileSkipped: 'renderer_not_ready' | null\n}",
  CompileFailure: 'type CompileFailure = { message: string }',
  ImageAttachment: 'type ImageAttachment = { attachmentId: AttachmentId }',
  TimelineSource: 'type TimelineSource = typeof timelineSourceTag',
  SourceRange: 'type SourceRange = { start?: FrameNo, stop?: FrameNo }',
  BeatDetection:
    "type BeatDetection = {\n  timeBase: 'source'\n  start: FrameNo\n  stop: FrameNo\n  beats: { sourceFrame: FrameNo, beat: 1 | 2 | 3 | 4 }[]\n}",
  MusicAnalysis:
    'type MusicAnalysis = {\n  input: { durationSeconds: number, sampleRate: 44100 }\n  bpm: number | null\n  meter: number\n  beats: number[]\n  downbeats: number[]\n  beatPositions: number[]\n  segments: { start: number, end: number, label: string }[]\n  editingAnchors: { id: string, time: number, eventLabel: string, roles: string[], strength: number }[]\n}',
  SubjectPrompt:
    'type SubjectPrompt = (\n  | { points: NonEmpty<SubjectPoint>, box?: SubjectBox }\n  | { box: SubjectBox, points?: NonEmpty<SubjectPoint> }\n)',
  SubjectPoint: 'type SubjectPoint = { x: number, y: number, label?: 0 | 1 }',
  SubjectBox: 'type SubjectBox = [number, number, number, number]',
  SubjectQuality: "type SubjectQuality = 'fast' | 'precise'",
  SubjectSelection:
    'type SubjectSelection = {\n  mask: ImageMat\n  box: SubjectBox | null\n  score: number\n}',
  PortraitOptions:
    "type PortraitOptions = SourceRange & {\n  model?: 'rvm-mobilenetv3' | 'rvm-resnet50'\n}",
  MaskStream:
    'type MaskStream = Iterable<{ frame: FrameNo, mask: ImageMat }> & {\n  readonly width: PositiveInt\n  readonly height: PositiveInt\n  readonly start: FrameNo\n  readonly stop: FrameNo\n}',
  SubjectOptions:
    'type SubjectOptions = SourceRange & {\n  frame: FrameNo, mask: ImageMat, quality?: SubjectQuality\n}',
  TrackingOptions:
    "type TrackingOptions = {\n  frame: FrameNo, box: SubjectBox, start?: FrameNo, stop?: FrameNo\n  direction?: 'both' | 'forward' | 'backward'\n  model?: 'tgtrack-s224' | 'tgtrack-b384'\n  stopBelow?: number\n}",
  SubjectSample: 'type SubjectSample = { frame: FrameNo, box: SubjectBox, score: number }',
  FaceDetectOptions: 'type FaceDetectOptions = { minScore?: number }',
  FaceHit: 'type FaceHit = { box: SubjectBox, score: number, keypoints: Point[] }',
  VisionRange: 'type VisionRange = SourceRange & { step?: PositiveInt }',
  VisionStream:
    'type VisionStream<T> = Iterable<{ frame: FrameNo, items: T[] }> & {\n  readonly width: PositiveInt\n  readonly height: PositiveInt\n  readonly start: FrameNo\n  readonly stop: FrameNo\n  readonly step: PositiveInt\n}',
  ObjectDetectOptions:
    'type ObjectDetectOptions = { minScore?: number, maxResults?: PositiveInt, categories?: NonEmpty<string> }',
  ObjectHit: 'type ObjectHit = { box: SubjectBox, score: number, category: string, index: number }',
  FaceMeshOptions:
    'type FaceMeshOptions = { maxFaces?: PositiveInt, blendshapes?: boolean, transformationMatrix?: boolean }',
  FaceMesh:
    'type FaceMesh = { points: VisionPoint[], blendshapes?: VisionShape[], matrix?: VisionMatrix }',
  VisionPoint: 'type VisionPoint = Point & { z: number, visibility?: number, presence?: number }',
  VisionShape: 'type VisionShape = { name: string, score: number }',
  VisionMatrix: 'type VisionMatrix = { rows: number, columns: number, data: number[] }',
  PoseMeshOptions: 'type PoseMeshOptions = { maxPoses?: PositiveInt, world?: boolean }',
  BodyPart: 'type BodyPart = { points: VisionPoint[], world?: VisionWorldPoint[] }',
  VisionWorldPoint: 'type VisionWorldPoint = { x: number, y: number, z: number }',
  HandMeshOptions: 'type HandMeshOptions = { maxHands?: PositiveInt, world?: boolean }',
  HandMesh:
    "type HandMesh = BodyPart & { side: 'Left' | 'Right' | null, sideScore: number | null }",
  HolisticOptions: 'type HolisticOptions = { blendshapes?: boolean, world?: boolean }',
  HolisticPerson:
    "type HolisticPerson = {\n  face: Omit<FaceMesh, 'matrix'> | null\n  pose: BodyPart | null\n  leftHand: BodyPart | null\n  rightHand: BodyPart | null\n}",
}
