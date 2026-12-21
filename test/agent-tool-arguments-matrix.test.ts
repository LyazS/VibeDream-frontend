import { describe, expect, it } from 'vitest'
import { agentTools, createToolRuntime } from '@/core/agent/runtime/ToolRuntime'

type Args = Record<string, unknown>
interface Fixture {
  required: Args
  optional?: Args
}

const path = '/素材/分镜.md'
const start = '00:00:00+00'
const end = '00:00:02+00'
const clipId = 'clip_1'
const trackId = 'track_1'
const propertyId = 'visual.opacity'
const keyframe = { time: start, value: 1 }
const timeRange = { start, end }
const revision = 'a'.repeat(64)
const asset = { kind: 'asset', path: '/素材/开场.mp4' }

// These fixtures encode the public contract independently of the runtime's JSON Schema.
const fixtures: Record<string, Fixture> = {
  ask_user: { required: { question: '使用哪个镜头？', suggested_options: ['开场'] } },
  read_project_info: { required: {} },
  modify_project_info: { required: { match: { name: '旧标题' }, apply: { name: '新标题' } } },
  read_file: { required: { path }, optional: { offset: 1, limit: 10, view: 'content' } },
  write_file: { required: { path, content: '分镜\n' } },
  edit_file: {
    required: { path, edits: [{ op: 'append', text: '片尾' }] },
  },
  glob_files: {
    required: { pattern: '**/*.md' },
    optional: { path: '/素材', include: 'files', family: 'text', limit: 10 },
  },
  grep_files: {
    required: { pattern: '分镜' },
    optional: {
      path: '/素材',
      include: 'text',
      outputMode: 'content',
      caseSensitive: false,
      contextLines: 1,
      maxMatches: 20,
      timeoutMs: 1000,
    },
  },
  mkdir: { required: { path: '/素材/归档' }, optional: { parents: true } },
  rename: { required: { path, newName: '终稿.md' } },
  move: { required: { paths: [path], targetDir: '/归档' } },
  delete: { required: { path }, optional: { recursive: true, confirm: true } },
  create_custom_effect: {
    required: { parentPath: '/素材', name: '样例效果' },
    optional: { presetId: 'blank' },
  },
  compile_effect: { required: { path: '/素材/样例效果' } },
  insert_asset: {
    required: { path: asset.path, trackId, start },
    optional: { clipStart: start, clipEnd: end, duration: end },
  },
  import_asset: {
    required: { attachmentId: 'attachment_1' },
    optional: { targetDirPath: '/素材' },
  },
  view_media: { required: { source: asset }, optional: { timeRange } },
  add_track: { required: { trackType: 'video' }, optional: { position: 0 } },
  list_tracks: { required: {} },
  read_tracks: { required: { trackIds: [trackId] }, optional: { start, end } },
  move_track: { required: { trackId, index: { from: 0, to: 1 } } },
  update_track_properties: {
    required: { trackId, match: { name: 'V1' }, apply: { name: '主轨' } },
  },
  remove_track: { required: { trackId } },
  view_timeline: { required: { at: start } },
  view_zoom: { required: { imageId: 'img', box: [0, 0, 101, 51] }, optional: { at: start } },
  mark_point: {
    required: { imageId: 'img', box: [0, 0, 101, 51], point: [100, 50] },
    optional: { shape: 'circle', color: 'cyan' },
  },
  move_clip: {
    required: { clipId, start: { from: start, to: end } },
    optional: { trackId: { from: trackId, to: 'track_2' } },
  },
  resize_effect: { required: { clipId, end } },
  detect_scenes: { required: { clipId } },
  split_clip: { required: { clipId, timeBase: 'source', splitTimes: [end] } },
  trim_clip: { required: { clipId, side: 'end', newValue: end } },
  remove_item: { required: { itemIds: [clipId] } },
  read_item: {
    required: { itemId: clipId, propertyGroups: ['visual'] },
    optional: { sampleTime: start },
  },
  update_item: {
    required: { itemId: clipId, match: { [propertyId]: 1 }, apply: { [propertyId]: 0.5 } },
  },
  read_clip_keyframe: { required: { clipId, propertyId } },
  write_clip_keyframe: {
    required: { clipId, propertyId, keyframes: [keyframe] },
    optional: { options: { atomic: true } },
  },
  patch_clip_keyframe: {
    required: { clipId, propertyId, match: [keyframe], apply: [{ ...keyframe, value: 0.5 }] },
  },
}

const runtime = createToolRuntime()

function check(name: string, args: Args, accepted: boolean, label: string) {
  const validate = () => runtime.validate({ id: 'arguments-matrix', name, args })
  if (accepted) expect(validate, `${name} ${label}`).not.toThrow()
  else expect(validate, `${name} ${label}`).toThrow('TOOL_ARGUMENTS_INVALID')
}

function optionalCombinations(args: Args): Args[] {
  return Object.entries(args).reduce<Args[]>(
    (combinations, [key, value]) => [
      ...combinations,
      ...combinations.map((combination) => ({ ...combination, [key]: value })),
    ],
    [{}],
  )
}

/** For top-level fields the public tools each accept a single JSON type. */
function typeName(value: unknown): string {
  if (value === null) return 'null'
  return Array.isArray(value) ? 'array' : typeof value
}

const incompatibleSamples = [null, false, 0, '1', [], {}]

describe('public tool argument combinations', () => {
  it('has a fixture for every registered public tool', () => {
    expect(Object.keys(fixtures).sort()).toEqual(agentTools.map(({ name }) => name).sort())
  })

  it.each(Object.entries(fixtures))(
    '%s accepts all subsets of its optional fields',
    (name, fixture) => {
      for (const options of optionalCombinations(fixture.optional ?? {})) {
        check(
          name,
          { ...fixture.required, ...options },
          true,
          `optional fields: ${Object.keys(options).join(', ')}`,
        )
      }
    },
  )

  it.each(Object.entries(fixtures))(
    '%s validates required fields and JSON types',
    (name, fixture) => {
      const args = { ...fixture.required, ...fixture.optional }
      for (const key of Object.keys(fixture.required)) {
        const incomplete = { ...args }
        delete incomplete[key]
        check(name, incomplete, false, `missing ${key}`)
      }
      for (const [key, value] of Object.entries(args)) {
        for (const incompatible of incompatibleSamples.filter(
          (sample) => typeName(sample) !== typeName(value),
        )) {
          check(
            name,
            { ...args, [key]: incompatible },
            false,
            `${key} as ${typeName(incompatible)}`,
          )
        }
      }
    },
  )
})

const numberBounds = [
  ['read_file', 'limit', 1, 2000],
  ['glob_files', 'limit', 1, 500],
  ['grep_files', 'contextLines', 0, 3],
  ['grep_files', 'maxMatches', 1, 200],
  ['grep_files', 'timeoutMs', 1000, 15000],
] as const

const arrayBounds = [
  ['move', 'paths', 1, 50, (i: number) => `/素材/镜头${i}.mp4`],
  ['edit_file', 'edits', 1, 20, (i: number) => ({ op: 'append', text: `镜头${i}` })],
  ['read_tracks', 'trackIds', 1, 10, (i: number) => `track_${i}`],
] as const

describe('argument boundaries and nested alternatives', () => {
  it('requires an explicit split time base and valid 30 fps cut points', () => {
    for (const timeBase of ['source', 'timeline', 'relative']) {
      check(
        'split_clip',
        { clipId, timeBase, splitTimes: [end] },
        timeBase !== 'relative',
        timeBase,
      )
    }
    for (const splitTimes of [[], ['00:00:00+30'], [end, 'bad']]) {
      check('split_clip', { clipId, timeBase: 'source', splitTimes }, false, 'invalid splitTimes')
    }
  })

  it.each(numberBounds)('%s validates %s at both numeric boundaries', (name, field, min, max) => {
    for (const value of [min - 1, min, min + 0.5, max, max + 1]) {
      check(
        name,
        { ...fixtures[name]!.required, [field]: value },
        value === min || value === max,
        `${field} = ${value}`,
      )
    }
  })

  it.each(arrayBounds)(
    '%s validates %s at both array boundaries',
    (name, field, min, max, entry) => {
      for (const size of [min - 1, min, max, max + 1]) {
        const values = Array.from({ length: size }, (_, index) => entry(index))
        check(
          name,
          { ...fixtures[name]!.required, [field]: values },
          size === min || size === max,
          `${field}.length = ${size}`,
        )
      }
    },
  )

  it.each(['start', 'clipStart', 'clipEnd', 'duration'])(
    'insert_asset checks %s as a 30 fps timecode',
    (field) => {
      for (const [value, accepted] of [
        ['00:00:00+00', true],
        ['99:59:59+29', true],
        ['00:00:00+30', false],
        ['00:00:60+00', false],
        ['00:60:00+00', false],
        ['0:00:00+00', false],
        ['00:00:00', false],
      ] as const) {
        check(
          'insert_asset',
          { ...fixtures.insert_asset!.required, [field]: value },
          accepted,
          `${field} = ${value}`,
        )
      }
    },
  )

  it('allows one or both effect boundaries with valid absolute timecodes', () => {
    check('resize_effect', { clipId, start }, true, 'left')
    check('resize_effect', { clipId, start, end }, true, 'both')
    check('resize_effect', { clipId, start: '00:00:00+30' }, false, 'invalid frame')
  })

  it('combines trim_clip sides with 30 fps timecode boundaries', () => {
    for (const side of ['start', 'end', 'middle']) {
      for (const [newValue, validTime] of [
        ['00:00:00+00', true],
        ['00:00:00+29', true],
        ['99:59:59+29', true],
        ['00:00:00+30', false],
        ['00:00:60+00', false],
        ['00:60:00+00', false],
        ['', false],
      ] as const) {
        check(
          'trim_clip',
          { clipId, side, newValue },
          side !== 'middle' && validTime,
          `${side} ${newValue}`,
        )
      }
    }
  })

  it.each(['view_media', 'view_timeline'])(
    '%s validates combinations of at and timeRange',
    (name) => {
      for (const timing of optionalCombinations({ at: start, timeRange })) {
        const fieldCount = Object.keys(timing).length
        check(
          name,
          name === 'view_media' ? { source: asset, ...timing } : { ...timing },
          name === 'view_media' ? fieldCount < 2 : fieldCount === 1,
          `timing fields: ${Object.keys(timing).join(', ')}`,
        )
      }
    },
  )

  it.each([
    { kind: 'asset', idKey: 'path', identity: asset.path },
    { kind: 'attachment', idKey: 'attachmentId', identity: 'attachment_1' },
  ])('view_media validates source identity for $kind', ({ kind, idKey, identity }) => {
    const otherKey = idKey === 'path' ? 'attachmentId' : 'path'
    const otherValue = otherKey === 'path' ? asset.path : 'attachment_1'
    for (const fields of optionalCombinations({ [idKey]: identity, [otherKey]: otherValue })) {
      check(
        'view_media',
        { source: { kind, ...fields } },
        idKey in fields && !(otherKey in fields),
        `source=${kind} fields=${Object.keys(fields).join(', ')}`,
      )
    }
  })

  it.each([
    ['replace', { startLine: 1, endLine: 1, text: '新内容' }],
    ['insert_before', { line: 1, text: '前置内容' }],
    ['insert_after', { line: 1, text: '后置内容' }],
    ['delete', { startLine: 1, endLine: 1 }],
    ['append', { text: '尾部内容' }],
  ])('edit_file validates field combinations for %s', (op, fields) => {
    for (const edit of optionalCombinations(fields)) {
      check(
        'edit_file',
        { path, edits: [{ op, ...edit }] },
        Object.keys(edit).length === Object.keys(fields).length,
        `${op} fields=${Object.keys(edit).join(', ')}`,
      )
    }
    check(
      'edit_file',
      { path, edits: [{ op, ...fields, unknownField: 1 }] },
      false,
      `${op} extra field`,
    )
  })
})

it.each(['view_media', 'view_timeline', 'view_zoom', 'mark_point'])(
  '%s rejects removed and unknown fields',
  (name) => {
    for (const field of ['region', 'items', 'label', 'zoom', 'offset', 'pointId', 'unknown']) {
      check(name, { ...fixtures[name]!.required, [field]: {} }, false, field)
    }
    if (name.startsWith('view_') && name !== 'view_zoom')
      check(name, { ...fixtures[name]!.required, box: [0, 0, 1, 1] }, false, 'box')
  },
)
it('accepts marker styles only on mark_point and rejects unknown styles', () => {
  const args = fixtures.mark_point!.required
  for (const shape of ['crosshair', 'circle', 'diamond', 'corners']) {
    for (const color of [
      'auto',
      'red',
      'green',
      'blue',
      'yellow',
      'cyan',
      'magenta',
      'white',
      'black',
    ])
      check('mark_point', { ...args, shape, color }, true, shape + ' ' + color)
  }
  for (const extra of [
    { shape: 'dot' },
    { color: '#fff' },
    { color: 'toString' },
    { shape: '' },
    { size: 10 },
    { opacity: 0.2 },
    { lineWidth: 1 },
  ])
    check('mark_point', { ...args, ...extra }, false, JSON.stringify(extra))
  for (const name of ['view_media', 'view_timeline', 'view_zoom']) {
    for (const extra of [{ shape: 'circle' }, { color: 'auto' }])
      check(name, { ...fixtures[name]!.required, ...extra }, false, JSON.stringify(extra))
  }
})

it.each(['mark_point', 'view_zoom'])('%s validates exact pixel tuples', (name) => {
  for (const box of [
    [],
    [0, 1, 2],
    [0, 0, 1, 1, 2],
    [0, 0, 1.5, 2],
    [-1, 0, 1, 1],
    [0, 0, '1', 1],
  ]) {
    check(name, { ...fixtures[name]!.required, box }, false, 'box')
  }
  for (const imageId of ['', ' ', 'bad id'])
    check(name, { ...fixtures[name]!.required, imageId }, false, 'imageId')
  check(name, { ...fixtures[name]!.required, at: start }, name === 'view_zoom', 'at')
  for (const point of [[], [1], [0, 0, 1], [0, -1], [0, 1.2]])
    check(name, { ...fixtures[name]!.required, point }, false, 'point')
})

it.each(['write_file', 'edit_file'])('%s rejects removed expectedRevision', (tool) => {
  check(tool, { ...fixtures[tool]!.required, expectedRevision: revision }, false, 'removed field')
})
