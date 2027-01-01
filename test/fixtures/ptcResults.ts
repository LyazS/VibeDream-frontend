// 前端、Worker 完成消息和独立评估程序使用同一组数据，避免各自放宽协议。
import type { RunFailure, RunOutput } from '../../src/core/agent/ptc/shared/sdk.generated'

const frame = { file: '/run.js', line: 5, column: 4, functionName: 'read', snippet: 'read()' }
export const failure = {
  code: 'invalid_range',
  message: '源帧越界',
  line: 5,
  frames: [frame],
  details: {
    frame: 0,
    argument: 'index',
    path: '/video.mp4',
    trackId: 't',
    clipId: 'c',
    property: 'source',
  },
  tool: 'media.readVisual',
  subcallId: 'a:1',
  parameter: 'index',
  received: null,
  expected: '非负整数',
} satisfies RunFailure
export const invalidFailures: Record<string, unknown> = {
  null: null,
  'empty code': { ...failure, code: '' },
  'unknown code': { ...failure, code: 'old_error' },
  'non-string message': { ...failure, message: 1 },
  'invalid source line': { ...failure, line: 0 },
  'null frames': { ...failure, frames: null },
  'non-array frames': { ...failure, frames: {} },
  'empty frame': { ...failure, frames: [null] },
  'too many frames': { ...failure, frames: Array(9).fill(frame) },
  'invalid column': { ...failure, frames: [{ ...frame, column: 0 }] },
  'invalid line': { ...failure, frames: [{ ...frame, line: 0.5 }] },
  'invalid snippet': { ...failure, frames: [{ ...frame, snippet: 1 }] },
  'unknown frame field': { ...failure, frames: [{ ...frame, url: 'x' }] },
  'missing function name': { ...failure, frames: [{ file: '@raw', line: 1 }] },
  'null details': { ...failure, details: null },
  'negative source frame': { ...failure, details: { frame: -1 } },
  'invalid path': { ...failure, details: { path: 1 } },
  'unknown detail': { ...failure, details: { media: 'other' } },
  'invalid argument': { ...failure, received: {} },
  'invalid tool': { ...failure, tool: 1 },
  'unknown field': { ...failure, stack: 'trace' },
}

const empty = { shown: [], subcalls: { succeeded: 0, failed: 0 } }
export const mixed = {
  shown: [
    { type: 'text', text: '开始\n' },
    { type: 'image', attachmentIndex: 0 },
    { type: 'text', text: '结束\n' },
    { type: 'image', attachmentIndex: 1 },
  ],
  scriptPath: '/run.js',
  revision: 'r1',
  subcalls: { succeeded: 2, failed: 1 },
} satisfies RunOutput

interface Example {
  name: string
  output: unknown
  toolSuccess?: boolean
  images?: number
}

export const validResults: Example[] = [
  { name: 'empty', output: empty, toolSuccess: true },
  { name: 'mixed text and images', output: mixed, toolSuccess: true, images: 2 },
  { name: 'mixed failure', output: { ...mixed, failure }, toolSuccess: false, images: 2 },
  {
    name: 'eight stack frames',
    output: { ...empty, failure: { ...failure, frames: Array(8).fill(frame) } },
    toolSuccess: false,
  },
  {
    name: 'optional status',
    output: { ...empty, failure: { code: 'js_error', message: 'failed' } },
  },
]

export const invalidResults: Example[] = [
  ...Object.entries(invalidFailures).map(([name, failure]) => ({
    name,
    output: { ...empty, failure },
    toolSuccess: false,
  })),
  { name: 'failed tool without failure', output: empty, toolSuccess: false },
  { name: 'successful tool with failure', output: { ...empty, failure }, toolSuccess: true },
  { name: 'old runtime', output: { ...empty, runtime: {} } },
  { name: 'bad script path', output: { ...empty, scriptPath: 3 } },
  { name: 'bad revision', output: { ...empty, scriptPath: '/f.js', revision: 1 } },
  { name: 'orphan revision', output: { ...empty, revision: 'r1' } },
  { name: 'negative subcalls', output: { ...empty, subcalls: { succeeded: -1, failed: 0 } } },
  { name: 'unsafe subcalls', output: { ...empty, subcalls: { succeeded: 1, failed: 2 ** 53 } } },
  { name: 'unexpected counter', output: { ...empty, subcalls: { ...empty.subcalls, total: 0 } } },
  { name: 'missing shown', output: { subcalls: empty.subcalls } },
  { name: 'unknown shown', output: { ...empty, shown: [{ type: 'json', value: 1 }] } },
  { name: 'non-string text', output: { ...empty, shown: [{ type: 'text', text: null }] } },
  {
    name: 'extra text fields',
    output: { ...empty, shown: [{ type: 'text', text: 'hi', value: 1 }] },
  },
  {
    name: 'wrong first index',
    output: { ...empty, shown: [{ type: 'image', attachmentIndex: 1 }] },
    images: 1,
  },
  {
    name: 'duplicate index',
    output: { ...empty, shown: Array(2).fill({ type: 'image', attachmentIndex: 0 }) },
    images: 2,
  },
]
