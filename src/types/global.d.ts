/**
 * 全局类型声明文件
 * 为全局对象和扩展提供类型定义
 */

import type { TimelineItemDragData, MediaItemDragData } from './index'

export type EvalTurnStatus =
  | 'completed'
  | 'waiting_user'
  | 'failed'
  | 'cancelled'
  | 'timeout'
  | 'unknown'

export interface EvalSnapshot {
  project: {
    config: unknown
    directories: unknown[]
    tracks: unknown[]
    timelineItems: unknown[]
    customEffectItems: unknown[]
    mediaItems: unknown[]
  }
  history: { applied: number }
  agent: {
    sessionId: string | null
    messages: unknown[]
    toolResults: Record<
      string,
      { toolName?: string; toolSuccess?: boolean; parts: { type: string; text?: string }[] }
    >
    toolExecutions: unknown
    pendingInteraction: unknown
    latestModelCall: unknown
    usage: unknown
    connection: unknown
    ready: boolean
    historyLoading: boolean
    draftSendable: boolean
    draftSubmitting: boolean
    draftEditable: boolean
  }
}

export interface EvalTurnResult {
  turnId: string
  status: EvalTurnStatus
  snapshot: EvalSnapshot
  error?: string
}

export interface EvalImagePoint {
  index: number
  x: number
  y: number
}

export interface EvalScriptImage {
  width: number
  height: number
  mimeType: string
  description: string
  base64: string
  samples: Array<{ x: number; y: number; rgba: number[] }>
}

export interface AgentEval {
  version: 1
  prepare(input: {
    projectId: string
    files: Array<{ path: string; url: string; sha256?: string }>
  }): Promise<{ projectId: string; sessionId: string; snapshot: EvalSnapshot }>
  exportWorkspace(): Promise<Array<{ path: string; base64: string }>>
  runScript(input: {
    description: string
    script: string
    options?: Record<string, unknown>
    imagePoints?: EvalImagePoint[]
  }): Promise<{ success: boolean; output: string; error?: string; images?: EvalScriptImage[] }>
  send(
    text: string,
    attachments?: Array<{ url: string; sha256?: string }>,
  ): Promise<{ turnId: string }>
  answer(text: string): Promise<{ turnId: string }>
  wait(turnId: string, options?: { timeoutMs?: number }): Promise<EvalTurnResult>
  snapshot(): Promise<EvalSnapshot>
  stop(): Promise<void>
}

// 扩展 Window 接口，添加拖拽数据属性和 File System Access API
declare global {
  interface Window {
    agentEval?: AgentEval
    __timelineDragData?: TimelineItemDragData | null
    __mediaDragData?: MediaItemDragData | null
    showSaveFilePicker?: (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandle>
  }

  // File System Access API 类型定义
  interface SaveFilePickerOptions {
    suggestedName?: string
    types?: Array<{
      description?: string
      accept: Record<string, string[]>
    }>
    excludeAcceptAllOption?: boolean
  }

  interface FileSystemFileHandle {
    createWritable(): Promise<FileSystemWritableFileStream>
  }

  interface FileSystemWritableFileStream {
    write(data: Blob | BufferSource | string): Promise<void>
    close(): Promise<void>
  }
}

// 确保这个文件被视为模块
export {}
