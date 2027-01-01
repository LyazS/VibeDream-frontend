import { expect, it, vi } from 'vitest'
import { buildModelHistory } from '../src/core/agent/session/modelHistory'
import { selectImages } from '../src/core/agent/providers/opencode/budget'
import { getAgentProvider, uploadAgentImage } from '../src/core/agent/services/agentProviderService'
import { AgentClientError } from '../src/core/agent/transport/AgentClient'
import { createPtcEntry } from '../src/core/agent/ptc/entry'
import { callModel } from '../src/core/agent/loop/callModel'
import type { AgentSessionStore } from '../src/core/agent/runtime/AgentSessionStore'
import type { AgentSession, AgentMessage } from '../src/core/agent/types'

const opencode = {
  model: 'deepseek-v4.1-flash',
  max_json_bytes: 66060288,
}
const image_upload = { id: 'lightcut', max_image_bytes: 1048576 } as const
const provider = { id: 'opencode', route_hash: 'a'.repeat(64), image_upload, opencode }
const signal = new AbortController().signal
const modelEntry = createPtcEntry()
function group(id: string, n: number, role = 'user') {
  return {
    role,
    parts: Array.from({ length: n }, () => ({ type: 'image', attachmentId: id })),
  } as AgentMessage
}
const store = (size: number) =>
  ({
    readImage: vi.fn(async () => ({
      recordKind: 'user_attachment',
      original: { fileName: 'render.png' },
      encodedBytes: size,
    })),
  }) as unknown as Pick<AgentSessionStore, 'readImage'>

it('takes the Go budget from the authenticated route and rejects incomplete settings', async () => {
  const { id, route_hash } = provider
  const route = { provider: { id, route_hash }, image_upload }
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ ...route, opencode }))
    .mockResolvedValueOnce(Response.json(route))
    .mockResolvedValueOnce(Response.json({ provider: { id, route_hash }, opencode }))
    .mockResolvedValueOnce(
      Response.json({ ...route, opencode, image_upload: { ...image_upload, max_image_bytes: -1 } }),
    )
    .mockResolvedValueOnce(
      Response.json({ ...route, opencode: { ...opencode, max_json_bytes: -1 } }),
    )
  try {
    expect(await getAgentProvider('p', signal)).toEqual(provider)
    for (let i = 0; i < 4; i++)
      await expect(getAgentProvider('p', signal)).rejects.toThrow('PROTOCOL_INVALID')
  } finally {
    fetcher.mockRestore()
  }
})

it('uses the configured budget for JSON and the upload copy', async () => {
  const session = { messages: [group('old', 1), group('latest', 1)] } as AgentSession
  const budget = { ...opencode, max_json_bytes: 2 * 1024 * 1024 }
  expect(
    (await selectImages(session, store(1048576), signal, budget, image_upload, modelEntry)).omitted,
  ).toBe(1)
  expect(
    (
      await selectImages(
        session,
        store(1048576),
        signal,
        budget,
        {
          ...image_upload,
          max_image_bytes: 512 * 1024,
        },
        modelEntry,
      )
    ).omitted,
  ).toBe(0)
})

it('preserves the doodle text without referring to the preceding image when omitting history', async () => {
  const session = {
    messages: [
      {
        role: 'user',
        parts: [
          {
            type: 'doodle',
            attachmentId: 'old',
            frame: 60,
            timeline: { start: 0, end: 180 },
            canvas: { width: 640, height: 360, visible: [0, 0, 640, 360] },
            selectedClips: [],
            annotations: [{ number: 2, text: '淡出' }],
          },
        ],
      },
      group('latest', 1),
    ],
  } as AgentSession
  const budget = { ...opencode, max_json_bytes: 2 * 1024 * 1024 }
  const result = await selectImages(
    session,
    store(1048576),
    signal,
    budget,
    image_upload,
    modelEntry,
  )
  expect(result.omitted).toBe(1)
  const [part] = result.messages[0]!.parts
  expect(part).toEqual({
    type: 'text',
    text: expect.stringMatching(
      /^# 涂鸦上下文\n\n用户涂鸦（本次未附图）。[\s\S]*00:02\+00（帧号 60）[\s\S]*\n### 标记 2\n\n淡出$/,
    ),
  })
  expect(JSON.stringify(part)).not.toMatch(/上图|attachmentId|render.png|position/)
  expect(session.messages[0]!.parts[0]!.type).toBe('doodle')
})

it('protects every image in the current steering batch and only omits older images', async () => {
  const session = {
    messages: [group('old', 1), group('first', 1), group('second', 1)],
    latestModelCall: { queuedInputCount: 2 },
  } as AgentSession
  const budget = { ...opencode, max_json_bytes: 3 * 1024 * 1024 }
  const selected = await selectImages(
    session,
    store(1048576),
    signal,
    budget,
    image_upload,
    modelEntry,
  )
  expect(selected.omitted).toBe(1)
  expect(selected.protectedIds).toEqual(new Set(['first', 'second']))
  budget.max_json_bytes = 2 * 1024 * 1024
  await expect(
    selectImages(session, store(1048576), signal, budget, image_upload, modelEntry),
  ).rejects.toThrow('AGENT_IMAGE_BUDGET_EXCEEDED')
})

it('budgets explicit run_js output and excludes metadata', async () => {
  const budget = { ...opencode, max_json_bytes: 1024 }
  const entry = { prompt: '', definitions: [] }
  const large = 'x'.repeat(2048)
  const select = (shown: unknown[], failure?: { code: string; message: string; line?: number }) => {
    const text = JSON.stringify({
      scriptPath: '/' + large + '.js',
      revision: 'r1',
      subcalls: { succeeded: 1, failed: 0 },
      shown,
      failure,
    })
    const session = {
      messages: [
        group('latest', 1),
        {
          role: 'assistant',
          modelCallStatus: 'completed',
          parts: [{ type: 'tool_call', tool_call_id: 'a', tool_name: 'run_js', args: {} }],
        },
        { role: 'tool', toolName: 'run_js', toolCallId: 'a', parts: [{ type: 'text', text }] },
      ],
    } as AgentSession
    return selectImages(session, store(100), signal, budget, image_upload, entry)
  }
  await expect(select([])).resolves.toMatchObject({ omitted: 0 })
  await expect(
    select([{ type: 'text', text: JSON.stringify({ big: large }) + '\n' }]),
  ).rejects.toThrow('AGENT_IMAGE_BUDGET_EXCEEDED')
  // 带行号的错误会展示来源路径，预算必须包含该路径。
  await expect(select([], { code: 'js_error', message: 'failed', line: 4 })).rejects.toThrow(
    'AGENT_IMAGE_BUDGET_EXCEEDED',
  )
  await expect(select([{ type: 'text', text: large }])).rejects.toThrow(
    'AGENT_IMAGE_BUDGET_EXCEEDED',
  )
})

it('counts repeated occurrences, preserves IDs and excludes the oldest images before upload', async () => {
  const session = {
    messages: [group('old', 9), ...Array(4).fill(group('middle', 9)), group('latest', 4)],
  } as AgentSession
  const small = await selectImages(session, store(100), signal, opencode, image_upload, modelEntry)
  expect(small.omitted).toBe(0)
  const db = store(1048576)
  const result = await selectImages(session, db, signal, opencode, image_upload, modelEntry)
  expect(result.omitted).toBe(2)
  expect(result.messages[0]?.parts[0]).toMatchObject({
    type: 'text',
    text: expect.stringMatching(/attachmentId=old.*本次未附图/),
  })
  expect(session.messages[0]?.parts[0]).toEqual({ type: 'image', attachmentId: 'old' })
  expect(db.readImage).toHaveBeenCalledTimes(3)
  expect(db.readImage).toHaveBeenCalledWith(session, 'latest', { signal })
  expect(result.protectedIds).toEqual(new Set(['latest']))
})
it('protects the current user and latest parallel tool batch when bytes exceed the cap', async () => {
  const session = {
    messages: [group('latest', 9), ...Array(5).fill(group('a', 8, 'tool'))],
  } as AgentSession
  await expect(
    selectImages(session, store(1048576), signal, opencode, image_upload, modelEntry),
  ).rejects.toThrow('AGENT_IMAGE_BUDGET_EXCEEDED')
})
it('sends the original WebP as an authenticated binary body', async () => {
  const ref = {
    providerId: 'lightcut',
    reference: 'lcimg_' + crypto.randomUUID(),
    expiresAt: '2099-01-01',
  }
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(ref))
  try {
    const blob = new Blob(['webp'], { type: 'image/webp' })
    expect(
      await uploadAgentImage(
        blob,
        { fileName: 'a.webp', mimeType: blob.type, byteSize: blob.size, width: 1, height: 1 },
        { provider, projectId: 'p' },
        signal,
      ),
    ).toEqual(ref)
    expect(fetcher).toHaveBeenCalledWith(
      '/api/providers/lightcut/agent/uploads?project_id=p',
      expect.objectContaining({
        body: blob,
        signal,
        credentials: 'include',
        headers: expect.objectContaining({
          'Content-Type': 'image/webp',
          'X-Lightcut-Agent-Route-Hash': provider.route_hash,
        }),
      }),
    )
  } finally {
    fetcher.mockRestore()
  }
})
it.each(['not_accepted', 'accepted', 'unknown'] as const)(
  'retries a stale reference only once when safe (%s)',
  async (acceptance) => {
    const session = {
      id: crypto.randomUUID(),
      projectId: 'p',
      messages: [{ id: 'input' }],
      usageRecords: {},
    } as AgentSession
    const run = {
      session,
      provider,
      tools: createPtcEntry(),
      controller: new AbortController(),
      saving: null,
    }
    const error = new AgentClientError(
      'AGENT_IMAGE_REFERENCE_INVALID',
      'call',
      acceptance,
      'invalid',
      undefined,
      ['one'],
    )
    const stream = vi.fn().mockRejectedValue(error)
    const invalidateImageUploads = vi.fn().mockResolvedValue(true)
    const services = {
      client: { stream, waitForIdle: vi.fn() },
      sessions: { modelHistory: vi.fn().mockResolvedValue([]), invalidateImageUploads },
      isCurrent: () => true,
    } as unknown as Parameters<typeof callModel>[1]
    await expect(callModel(run, services)).rejects.toBe(error)
    expect(stream).toHaveBeenCalledTimes(acceptance === 'not_accepted' ? 2 : 1)
    if (acceptance === 'not_accepted') {
      expect(invalidateImageUploads).toHaveBeenCalledExactlyOnceWith(
        session,
        'lightcut',
        run.controller.signal,
        expect.any(Function),
        new Set(['one']),
      )
      const [first, next] = stream.mock.calls
      expect(first![0].modelCallId).not.toBe(next![0].modelCallId)
      expect(next![0].agentSessionId).toBe(session.id)
      expect(Object.keys(session.usageRecords)).toEqual([next![0].modelCallId])
    } else expect(invalidateImageUploads).not.toHaveBeenCalled()
  },
)

it('replaces omitted and missing PTC previews in place without shifting captions or exposing IDs', async () => {
  const text = JSON.stringify({
    subcalls: { succeeded: 4, failed: 0 },
    shown: [
      { type: 'text', text: '前\n' },
      { type: 'image', attachmentIndex: 0 },
      { type: 'text', text: '中\n' },
      { type: 'image', attachmentIndex: 1 },
      { type: 'image', attachmentIndex: 2 },
      { type: 'image', attachmentIndex: 3 },
      { type: 'text', text: '后\n' },
    ],
  })
  const session = {
    messages: [
      {
        role: 'assistant',
        modelCallStatus: 'completed',
        parts: [{ type: 'tool_call', tool_call_id: 'a', tool_name: 'run_js', args: {} }],
      },
      {
        role: 'tool',
        toolName: 'run_js',
        toolCallId: 'a',
        parts: [
          ...['omitted', 'missing', 'kept'].map((attachmentId) => ({
            type: 'image',
            attachmentId,
          })),
          { type: 'text', text },
        ],
      },
      { role: 'user', parts: [{ type: 'text', text: '继续' }] },
    ],
  } as AgentSession
  const db = {
    readImage: async (_session: AgentSession, id: string) =>
      id === 'missing'
        ? undefined
        : {
            recordKind: 'tool_image',
            description: id,
            blob: { size: id === 'omitted' ? 10000 : 50 },
          },
  } as unknown as Pick<AgentSessionStore, 'readImage'>
  const selection = await selectImages(
    session,
    db,
    signal,
    { ...opencode, max_json_bytes: 2048 },
    image_upload,
    { definitions: [], prompt: '' },
  )
  expect(selection.omitted).toBe(1)
  const upload = { providerId: 'lightcut', reference: 'ref', expiresAt: '' }
  const history = buildModelHistory(
    selection.messages,
    new Map([
      [
        'kept',
        {
          kind: 'image',
          recordKind: 'tool_image',
          source: 'available',
          description: '第三帧',
          fileName: 'kept',
          upload,
          url: '',
        },
      ],
    ]),
  )
  expect(history[1]?.content).toEqual([
    { type: 'text', text: '前\n' },
    { type: 'text', text: '[历史预览图，本次未附图]' },
    { type: 'text', text: '中\n' },
    { type: 'text', text: '（历史预览图不可用）' },
    { type: 'image', image: upload },
    { type: 'text', text: '上图：第三帧' },
    { type: 'text', text: '（历史预览图不可用）' },
    { type: 'text', text: '后\n' },
  ])
  expect(session.messages[1]?.parts[0]).toEqual({ type: 'image', attachmentId: 'omitted' })
})
