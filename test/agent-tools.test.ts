import { beforeEach, describe, expect, it, vi } from 'vitest'
import { agentTools, createToolRuntime } from '../src/core/agent/runtime/ToolRuntime'
import type { ToolExecutionContext } from '../src/core/agent/tools/types'
import systemPrompt from '../src/core/agent/prompts/system-prompt.txt?raw'

const mocks = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock('../src/core/agent/tools', () => ({ executeTool: mocks.execute }))
beforeEach(() => vi.clearAllMocks())

function context(toolCallId = 'c1'): ToolExecutionContext {
  return {
    toolCallId,
    userId: 'u1',
    projectId: 'p1',
    sessionId: 's1',
    modelCallId: 't1',
    signal: new AbortController().signal,
    isCurrent: () => true,
  }
}

describe('tool runtime', () => {
  it('preserves executor arguments, context, and opaque output without rewriting', async () => {
    const runtime = createToolRuntime()
    const call = {
      id: 'c1',
      name: 'read_tracks',
      args: { trackIds: ['a', 'b'], start: '00:00:00+00' },
    }
    const result = { success: true, output: '原样输出\n...省略部分片段' }
    mocks.execute.mockResolvedValueOnce(result)
    const ctx = context()
    expect(await runtime.execute(call, ctx)).toBe(result)
    expect(mocks.execute).toHaveBeenCalledWith(call.name, call.args, ctx)
  })
  it('directs clip property tools to the internal skill and rejects retired tools', async () => {
    const runtime = createToolRuntime()
    const skillPath = '/__internal__/skills/clip-properties/SKILL.md'
    const toolNames = ['read_item', 'update_item']
    for (const name of toolNames) {
      const tool = agentTools.find((item) => item.name === name)
      expect(tool?.description).toContain(skillPath)
    }
    expect(systemPrompt).toContain(skillPath)
    for (const name of [
      'describe_item_property',
      'read_clip_keyframe',
      'write_clip_keyframe',
      'patch_clip_keyframe',
    ]) {
      expect(agentTools.some((tool) => tool.name === name)).toBe(false)
      await expect(runtime.execute({ id: 'c2', name, args: {} }, context('c2'))).rejects.toThrow(
        'TOOL_NOT_FOUND: ' + name,
      )
    }
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it('accepts an effect track in the add_track schema', () => {
    const runtime = createToolRuntime()
    expect(() =>
      runtime.validate({ id: 'add-effect', name: 'add_track', args: { trackType: 'effect' } }),
    ).not.toThrow()
    expect(() =>
      runtime.validate({
        id: 'add-unknown',
        name: 'add_track',
        args: { trackType: 'unsupported' },
      }),
    ).toThrow('TOOL_ARGUMENTS_INVALID')
  })
  it('does not coerce nested JSON strings or execute unknown tools', async () => {
    const runtime = createToolRuntime()
    await expect(
      runtime.execute(
        { id: 'c3', name: 'add_track', args: { trackType: 'unsupported', position: '1' } },
        context('c3'),
      ),
    ).rejects.toThrow('TOOL_ARGUMENTS_INVALID')
    await expect(
      runtime.execute({ id: 'c4', name: 'inspect_timeline_frames', args: {} }, context('c4')),
    ).rejects.toThrow('TOOL_NOT_FOUND')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('rejects invalid trim_clip timecodes and unexpected arguments before execution', async () => {
    const runtime = createToolRuntime()
    const call = {
      id: 'trim',
      name: 'trim_clip',
      args: { clipId: 'clip_1', side: 'end', newValue: '00:00:01+29' },
    }
    expect(() => runtime.validate(call)).not.toThrow()

    for (const args of [
      { ...call.args, newValue: '00:00:01+30' },
      { ...call.args, newValue: '00:60:00+00' },
      { ...call.args, newValue: '00:00:60+00' },
      { ...call.args, newValue: '00:00:01' },
      { ...call.args, clipId: '' },
      { ...call.args, offset: 7 },
    ]) {
      await expect(runtime.execute({ ...call, args }, context(call.id))).rejects.toThrow(
        'TOOL_ARGUMENTS_INVALID',
      )
    }
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('exposes all 34 path-first definitions including complete nested move arguments', () => {
    expect(agentTools).toHaveLength(34)
    expect(new Set(agentTools.map((tool) => tool.name)).size).toBe(34)
    const move = agentTools.find((tool) => tool.name === 'move_clip')!
    expect(move.parameters).toMatchObject({
      properties: {
        clipId: { type: 'string' },
        start: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } },
        trackId: {
          type: 'object',
          properties: { from: { type: 'string' }, to: { type: 'string' } },
        },
      },
    })
    expect(move.description).toContain('What It Does')
    expect(agentTools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        'read_file',
        'write_file',
        'edit_file',
        'glob_files',
        'grep_files',
        'mkdir',
        'rename',
        'move',
        'delete',
        'create_custom_effect',
        'compile_effect',
        'insert_asset',
        'import_asset',
        'detect_scenes',
      ]),
    )
    expect(agentTools.some((tool) => tool.name === 'insert_clip')).toBe(false)
    expect(agentTools.some((tool) => tool.name === 'list_media')).toBe(false)
  })
  it('validates path tools and rejects retired ID tools', () => {
    const runtime = createToolRuntime()
    for (const args of [
      { path: '/notes/分镜.md' },
      { path: '/notes/分镜.md', offset: 2, limit: 10, view: 'meta' },
    ]) {
      expect(() => runtime.validate({ id: 'read', name: 'read_file', args })).not.toThrow()
    }
    for (const args of [
      {},
      { path: '' },
      { path: '/notes/分镜.md', offset: 0 },
      { path: '/notes/分镜.md', limit: 2001 },
      { path: '/notes/分镜.md', view: 'unknown' },
    ]) {
      expect(() => runtime.validate({ id: 'read', name: 'read_file', args })).toThrow(
        'TOOL_ARGUMENTS_INVALID',
      )
    }
    for (const retired of [
      'insert_clip',
      'list_media',
      'read_media',
      'search_media',
      'import_attachment',
      'create_folder',
      'rename_library_item',
      'move_library_items',
      'delete_empty_folder',
    ]) {
      expect(
        agentTools.some((tool) => tool.name === retired),
        retired,
      ).toBe(false)
    }
    expect(systemPrompt).toContain('资产库只按路径定位目录和文件')
    expect(systemPrompt).not.toMatch(/素材库|素材区/)
  })
  it('only recommends tools present in the current contract', () => {
    const names = new Set(agentTools.map((tool) => tool.name))
    const references = [...systemPrompt.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)]
    expect(references.length).toBeGreaterThan(0)
    for (const reference of references) expect(names.has(reference[1]), reference[1]).toBe(true)
  })
})
