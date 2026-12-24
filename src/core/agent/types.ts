import type { VisualObservation } from './visualObservation'
import type { AgentUsageRecord } from './runtime/AgentUsage'
import type { PtcMemory } from './ptc/memory'

export enum AgentMessageRole {
  USER = 'user',
  ASSISTANT = 'assistant',
}

export enum MessagePartType {
  TEXT = 'text',
  IMAGE = 'image',
  DOODLE = 'doodle',
  BACKGROUND_CONTEXT = 'background_context',
  TOOL_CALL = 'tool_call',
}

export interface TextPart {
  type: MessagePartType.TEXT
  text: string
}

export interface ImagePart {
  type: MessagePartType.IMAGE
  attachmentId: string
}

export interface DoodleData {
  frame: number
  timeline: { start: number; end: number } | null
  library?: {
    path: string
    items: readonly { name: string; directory?: boolean; selected?: boolean }[]
  }
  canvas: {
    width: number
    height: number
    visible: readonly [left: number, top: number, right: number, bottom: number]
  }
  selectedClips: readonly { id: string; name: string }[]
  annotations: readonly { number: number; text: string }[]
}

export interface DoodlePart extends DoodleData {
  type: MessagePartType.DOODLE
  attachmentId: string
}

export function isImagePart(part: AgentMessagePart): part is ImagePart | DoodlePart {
  return part.type === MessagePartType.IMAGE || part.type === MessagePartType.DOODLE
}

export type AgentImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp'

export type AgentImageConversionParams = {
  width: number
  height: number
  mimeType: 'image/webp'
  quality: number
}

export type AgentAttachmentScope = {
  userId: string
  projectId: string
}

export type AgentAttachment = AgentAttachmentScope & {
  id: string
  original: {
    relativePath: string
    fileName: string
    mimeType: AgentImageMimeType
    byteSize: number
    width: number
    height: number
  }
  encodedBytes?: number
  conversionParams: AgentImageConversionParams
}

/** 用户原图的编码结果仅作为可释放的运行时缓存，不写入用户附件记录。 */
export type AgentImage = AgentAttachment & {
  doodle?: DoodleData
  blob: Blob
}

/** providerId 标识图片上传服务，与调用模型的供应商可不同。 */
export type ProviderUpload = {
  providerId: string
  reference: string
  expiresAt: string
  metadata?: Record<string, unknown>
}

export type AgentAttachmentRecordBase = AgentAttachmentScope & {
  key: string
  owner: string
  sessionKey: string
  /** 附件只属于首次提交它的那条消息。 */
  messageId: string
  id: string
  providerUploads?: Record<string, ProviderUpload>
}

/** 用户附件保留原文件位置，导入素材时仍读取完整原图。 */
export type AgentUserAttachmentRecord = AgentAttachmentRecordBase &
  AgentAttachment & {
    recordKind: 'user_attachment'
  }

/** 工具观察图保存当次编码结果；图片字节及描述完整存入 IndexedDB。 */
export type AgentToolImage = AgentAttachmentScope & {
  recordKind: 'tool_image'
  id: string
  blob: Blob
  description: string
  observation?: VisualObservation
  mimeType: AgentImageMimeType
  byteSize: number
  width: number
  height: number
}

export type AgentToolImageRecord = AgentAttachmentRecordBase & AgentToolImage
export type AgentAttachmentRecord = AgentUserAttachmentRecord | AgentToolImageRecord

export interface BackgroundContextPart {
  type: MessagePartType.BACKGROUND_CONTEXT
  text: string
}

export interface ToolCallPart {
  type: MessagePartType.TOOL_CALL
  tool_call_id: string
  tool_name: string
  args: Record<string, unknown>
}

export type AgentMessagePart =
  | TextPart
  | ImagePart
  | DoodlePart
  | BackgroundContextPart
  | ToolCallPart

export interface AgentMessage {
  id: string
  role: AgentMessageRole | 'tool'
  parts: AgentMessagePart[]
  reasoning_content?: string
  /** 仅助手消息记录调用状态，只有 completed 的回复会进入后续模型请求。 */
  modelCallStatus?: 'running' | 'completed' | 'cancelled' | 'failed'
  created_at: string
  /** 输入时的环境快照。只记录计量或重置事件，不持久化脚本数据。 */
  jsRuntime?: PtcMemory | 'reset'
  toolCallId?: string
  toolName?: string
  /** 工具结果单独记录是否成功，调用本身只保留模型给出的参数。 */
  toolSuccess?: boolean
  /** 仅真实回答携带提交方式，正文存放在工具结果的文本部件里。 */
  submittedVia?: InteractionSubmittedVia
  /** 模型调用失败的原始原因与错误码；随助手消息保存，重载后仍能显示失败文案。 */
  modelCallError?: string | null
  modelCallErrorCode?: string
}

export type InteractionKind = 'ask_user'

export type InteractionSubmittedVia = 'option' | 'custom_input'

/** 当前会话中的交互请求；不属于后端中断协议。 */
export interface InteractiveInterrupt {
  interaction_id: string
  kind: InteractionKind
  prompt: string
  options: string[]
  created_at: string
}

export interface InteractionResult {
  interaction_id: string
  kind: InteractionKind
  answer: string
  submitted_via: InteractionSubmittedVia
  submitted_at: string
}

/** 仅供界面显示，从调用参数和对应的工具结果生成。 */
export interface SessionInteractionRecord {
  interrupt: InteractiveInterrupt
  result: InteractionResult | null
}

/** 运行中的状态只在内存中维护。历史卡片根据工具结果展示成功、失败或未知。 */
export type PendingToolStatus = 'queued' | 'running' | 'waiting'
export type ToolCallView = ToolCallPart & {
  status: PendingToolStatus | 'completed' | 'failed' | 'unknown'
}
export type DisplayMessage = Omit<AgentMessage, 'parts'> & {
  parts: (Exclude<AgentMessagePart, ToolCallPart> | ToolCallView)[]
  interaction?: SessionInteractionRecord
}

/** 一次模型请求对应一条助手消息。工具执行后再次请求模型会生成新的调用 ID。 */
export type AgentModelCall = {
  omittedImages?: number
  id: string
  /** 本次请求前的最后一条消息，可能是用户输入，也可能是上一批工具的最后一条结果。 */
  inputMessageId: string
  /** 本次请求前连续追加的队列消息数，供图片预算保护整批输入。 */
  queuedInputCount?: number
  /** 只跟踪这一批尚未完成的调用，刷新后不会重建执行队列。 */
  pendingTools?: Map<string, PendingToolStatus>
  /** 与会话历史共用同一条助手消息，状态、思考内容和错误都在该消息上更新。 */
  assistant: AgentMessage & { modelCallStatus: NonNullable<AgentMessage['modelCallStatus']> }
}

export type AgentImageErrorCode =
  | 'imageInvalid'
  | 'imagePixelLimit'
  | 'imageOriginalSizeLimit'
  | 'imageProcessingFailed'
  | 'imageEncodingFailed'
  | 'imageEncodedSizeLimit'
  | 'imageSaveFailed'

/** 草稿中的单张图片。编码成功后提供 image，失败后提供可翻译的错误码。 */
export type AgentDraftImage = {
  doodle?: DoodleData
  id: string
  status: 'queued' | 'processing' | 'ready' | 'failed'
  image?: AgentImage
  error?: AgentImageErrorCode
}

/** 每个会话各自持有一份内存草稿，切换后可继续编辑，刷新页面后清空。 */
export type AgentDraft = {
  text: string
  images: AgentDraftImage[]
}

export function emptyAgentDraft(): AgentDraft {
  return { text: '', images: [] }
}

/** 会话归属与时间信息。存储层不接收整个内存会话。 */
export type AgentSessionInfo = {
  id: string
  userId: string
  projectId: string
  createdAt: string
  updatedAt: string
}

/** 列表只读取会话元数据，leafId 指向当前对话路径的最后一条消息。 */
export type AgentSessionRecord = AgentSessionInfo & {
  leafId: string | null
  preview: string
}

/** 消息提交后只读。parentId 表示对话顺序，工具配对仍使用 toolCallId。 */
export type AgentMessageRecord = AgentMessage & {
  sessionKey: string
  parentId: string | null
}

/** 内存只保留当前路径的线性消息及本次打开工程期间的运行状态。 */
export type AgentSession = AgentSessionInfo & {
  messages: AgentMessage[]
  draft: AgentDraft
  latestModelCall: AgentModelCall | null
  /** 按模型调用 ID 记录用量，使迟到的结算能更新原调用。 */
  usageRecords: Record<string, AgentUsageRecord>
}

export function createAgentSession(
  info: AgentSessionInfo,
  messages: AgentMessage[] = [],
): AgentSession {
  const { id, userId, projectId, createdAt, updatedAt } = info
  return {
    id,
    userId,
    projectId,
    createdAt,
    updatedAt,
    messages,
    draft: emptyAgentDraft(),
    latestModelCall: null,
    usageRecords: {},
  }
}

/** 读取用户可见的正文，排除工程快照、图片和工具参数。 */
export function getMessageText(message: AgentMessage): string {
  return message.parts.map((part) => (part.type === MessagePartType.TEXT ? part.text : '')).join('')
}

/** 限制列表预览长度，避免把长输入复制进会话元数据。 */
export function sessionPreview(first?: AgentMessage): string {
  if (first?.role !== AgentMessageRole.USER) return ''
  const doodle = first.parts.find((part) => part.type === MessagePartType.DOODLE)
  return (getMessageText(first) || doodle?.annotations[0]?.text || '').slice(0, 120)
}
