import { computed, reactive, readonly, type ComputedRef } from 'vue'
import {
  AGENT_MAX_IMAGE_COUNT,
  AgentImageProcessingError,
  deleteAgentImageSource,
  processAgentImage,
  retainAgentAttachment,
} from '../services/agentImageService'
import {
  emptyAgentDraft,
  type DoodleData,
  type AgentDraftImage,
  type AgentImage,
  type AgentSession,
} from '../types'
import { prepareMessage, type QueuedInput } from './agentInput'

/** 任务持有编码和清理所需的资源。图片的展示状态直接写在会话草稿的 item 上。 */
interface ImageTask {
  session: AgentSession
  item: AgentDraftImage
  /** 编码失败时保留输入以便重试，成功后释放对原始 Blob 的引用。 */
  input?: Blob
  controller: AbortController
  /** 解除孤立文件清理时对这张原图的保护。 */
  release: () => void
  /** 草稿移除时，已交给历史的原图不能随之删除。 */
  saved?: Promise<boolean>
}

interface DraftOptions {
  current: ComputedRef<AgentSession>
  canEdit: ComputedRef<boolean>
  canSend: ComputedRef<boolean>
  draftSubmitting: ComputedRef<boolean>
}

/** 草稿只维护用户输入和图片队列。是否允许编辑或发送由当前运行决定。 */
export function createAgentDrafts({ current, canEdit, canSend, draftSubmitting }: DraftOptions) {
  const draft = computed(() => current.value.draft)
  const draftEditable = computed(() => canEdit.value && !draftSubmitting.value)
  // 计算结果既驱动按钮，也直接用于发送。未就绪的图片不能被静默丢弃。
  const preparedInput = computed(() => {
    if (!canSend.value) return null
    const { text, images } = draft.value
    return prepareMessage(
      current.value,
      'draft',
      text,
      images.map((item) => (item.status === 'ready' ? item.image : undefined)),
    )
  })
  const draftSendable = computed(() => preparedInput.value !== null)

  // 已完成的任务仍持有原图保护，直到图片被移除、草稿被丢弃或消息提交成功。
  const tasks = new Map<string, ImageTask>()
  let encoding: ImageTask | undefined

  /** 按加入顺序选择第一张排队中的图片。失败项等待手动重试，不阻塞后面的图片。 */
  function processNext() {
    if (encoding) return
    for (const task of tasks.values()) {
      if (task.item.status !== 'queued' || !task.input) continue
      encoding = task
      void encode(task, task.input)
      return
    }
  }

  /** 编码期间可能切换会话，归属和写回目标都从任务读取。 */
  async function encode(task: ImageTask, input: Blob) {
    const { item, session, controller } = task
    item.status = 'processing'
    try {
      const image = await processAgentImage(input, controller.signal, {
        userId: session.userId,
        projectId: session.projectId,
        id: item.id,
      })
      // 取消时底层编码可能已经完成。清理迟到的文件，避免把已移除的图片放回草稿。
      if (controller.signal.aborted) {
        await deleteAgentImageSource(image).catch(() => {})
        return
      }
      task.input = undefined
      item.image = item.doodle ? { ...image, doodle: item.doodle } : image
      item.status = 'ready'
    } catch (error) {
      if (controller.signal.aborted) return
      item.error = error instanceof AgentImageProcessingError ? error.code : 'imageProcessingFailed'
      item.status = 'failed'
    } finally {
      // 取消会立即让下一项开始，旧任务迟到的 finally 不能清空新任务。
      if (encoding === task) {
        encoding = undefined
        processNext()
      }
    }
  }

  /** 草稿图片沿用已有保护。直接发送的独立图片在事务结束前也要防止被孤立文件清理。 */
  function protectImages(images: readonly AgentImage[], write: Promise<void>) {
    for (const image of images) {
      const task = tasks.get(image.id)
      if (!task) {
        const release = retainAgentAttachment(image.projectId, image.id)
        void write.then(release, release)
        continue
      }
      // 直接发送也可能复用草稿原图。首次保存成功后归历史所有，只有失败才需重新跟踪。
      task.saved ??= write.then(
        () => true,
        () => {
          task.saved = undefined
          return false
        },
      )
    }
  }

  /** 同步退出编码队列。只有已参与提交的原图需要等待写入结果再决定是否删除。 */
  async function releaseTask(task: ImageTask) {
    tasks.delete(task.item.id)
    if (encoding === task) {
      encoding = undefined
      task.controller.abort()
    }
    const image = task.item.image
    if (image && !(await task.saved)) {
      await deleteAgentImageSource(image).catch(() => {})
    }
    task.release()
  }

  function setDraftText(text: string) {
    if (!draftEditable.value) return
    draft.value.text = text
  }

  /** 按剩余名额接收图片，超限只通知本次调用方，不写入会话草稿。 */
  function enqueue(files: readonly Blob[], doodle?: DoodleData) {
    if (!draftEditable.value) return
    const session = current.value
    const { images } = session.draft
    // 排队、处理中和失败待重试的图片都占用名额。
    const available = Math.max(0, AGENT_MAX_IMAGE_COUNT - images.length)
    for (const input of files.slice(0, available)) {
      const id = crypto.randomUUID()
      const item = reactive<AgentDraftImage>({ id, status: 'queued', ...(doodle && { doodle }) })
      tasks.set(id, {
        session,
        item,
        input,
        controller: new AbortController(),
        release: retainAgentAttachment(session.projectId, id),
      })
      images.push(item)
    }
    processNext()
    return { exceededLimit: files.length > available }
  }

  function removeDraftImage(id: string) {
    const task = tasks.get(id)
    // 切换会话后，旧界面的点击事件仍可能携带原会话的图片 ID。
    if (
      draftSubmitting.value ||
      task?.session !== current.value ||
      !draft.value.images.includes(task.item)
    )
      return
    void releaseTask(task)
    draft.value.images = draft.value.images.filter((item) => item.id !== id)
    processNext()
  }

  function retryDraftImage(id: string) {
    const task = tasks.get(id)
    if (!draftEditable.value || task?.session !== current.value || task.item.status !== 'failed')
      return
    task.item.error = undefined
    task.item.status = 'queued'
    processNext()
  }

  // 排队只移交草稿，保留图片任务与原图保护，提交成功或撤回时才释放。
  function detach() {
    current.value.draft = emptyAgentDraft()
  }

  /** 恢复草稿时复用原来的图片任务和原图保护。恢复不截断附件，发送时再检查总数。 */
  function restore(session: AgentSession, pending: readonly QueuedInput[]) {
    if (!pending.length) return
    const { text, images } = session.draft
    session.draft = {
      text: [...pending.map((item) => item.text), text].filter((part) => part.trim()).join('\n\n'),
      images: [
        ...pending.flatMap((item) => item.images.map((image) => tasks.get(image.id)!.item)),
        ...images,
      ],
    }
  }

  function releaseImages(images: readonly AgentImage[]) {
    for (const image of images) {
      const task = tasks.get(image.id)
      if (task) void releaseTask(task)
    }
  }

  /** 一次移除该会话的所有任务，再推进其他会话，防止清理过程中启动即将丢弃的图片。 */
  function discard(session: AgentSession) {
    for (const item of session.draft.images) {
      const task = tasks.get(item.id)
      if (task) void releaseTask(task)
    }
    session.draft = emptyAgentDraft()
    processNext()
  }

  function clearDraft() {
    if (!draftSubmitting.value) discard(current.value)
  }

  /** 退出工程时不再推进队列。已提交图片的清理由各自的写入结果决定。 */
  function reset() {
    for (const task of tasks.values()) void releaseTask(task)
  }

  return {
    preparedInput,
    detach,
    restore,
    releaseImages,
    protectImages,
    discard,
    reset,
    api: {
      draft: readonly(draft),
      draftEditable,
      draftSendable,
      setDraftText,
      addDraftImages: (files: readonly Blob[]) => enqueue(files),
      addDraftDoodle: (file: File, doodle: DoodleData) => enqueue([file], doodle),
      removeDraftImage,
      retryDraftImage,
      clearDraft,
    },
  }
}
