import { useUnifiedStore } from '@/core/unifiedStore'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { isEqual } from 'lodash'
import { clipTime } from '@/core/tracking/time'
import {
  coerceCustomEffectParamValue,
  normalizeSubjectTrackBinding,
} from '@/core/custom-effects/config'
import type {
  CustomEffectParamDefinition,
  CustomEffectParamValue,
  CustomEffectTimelineItemData,
} from '@/core/custom-effects/types'
import { isBlendMode, type BlendMode } from '@/core/timelineitem/model/blendMode'
import { framesToTimecode } from '@/core/utils/timeUtils'
import { getCurrentGroupValue, hasAnimation } from '@/core/animation/engine'
import type { DirectPropertyBatchPlanEntry } from '@/core/property-system/mutation'
import { propertyMutationCommitter } from '@/core/property-system/commit/PropertyMutationCommitter'
import { historyLabels } from '@/core/modules/historyLabel'
import {
  AGENT_TOOL_STATIC_PROPERTY_TO_ANIMATION_GROUP_MAP,
  CLIP_PROPERTY_PATH_DEFINITIONS,
  getSupportedClipPropertyGroups,
  type ChangePlan,
  type ChangeOperation,
  type ClipPropertyGroupId,
  type ClipPropertyPath,
} from '@/core/property-system'
import { isValidAgentToolTimecode, parseAgentToolTimecode } from '../utils/timecode'
import { formatDirectoryPath } from '../libraryFileView'

const NUMERIC_MATCH_EPSILON = 0.01
const NUMERIC_DISPLAY_DECIMALS = 2

/** 自定义效果片段的参数路径前缀：`effect.<参数名>`。 */
const EFFECT_PROPERTY_PATH_PREFIX = 'effect.'

/** 自定义效果片段支持的读取属性组。 */
const EFFECT_READ_GROUPS: readonly ReadGroupId[] = ['timeline', 'effect']

type ReadGroupId = ClipPropertyGroupId | 'timeline' | 'effect'

type ReadClipPropertiesArgs = {
  clipId: string
  propertyGroups: unknown
  sampleTime?: unknown
}

type UpdateClipPropertiesArgs = {
  clipId: string
  match: Record<string, unknown>
  apply: Record<string, unknown>
}

type ReadSampleContext = {
  requestedSampleFrame: number
  requestedSampleTimecode: string
  effectiveSampleFrame: number
}

type PathDefinition = {
  groupId: ClipPropertyGroupId
  validate: (
    value: unknown,
  ) =>
    | { ok: true; value: unknown }
    | { ok: false; code: string; message: string; details?: Record<string, unknown> }
}

const PATH_VALIDATORS = {
  'visual.position.x': validateFiniteNumber('visual.position.x'),
  'visual.position.y': validateFiniteNumber('visual.position.y'),
  'visual.size.width': validatePositiveNumber('visual.size.width'),
  'visual.size.height': validatePositiveNumber('visual.size.height'),
  'visual.rotation': validateFiniteNumber('visual.rotation'),
  'visual.blendIntensity': validateRangeNumber('visual.blendIntensity', 0, 1),
  'visual.blendMode': validateBlendMode,
  'visual.proportionalScale': validateBoolean('visual.proportionalScale'),
  'audio.volume': validateRangeNumber('audio.volume', 0, 1),
  'audio.isMuted': validateBoolean('audio.isMuted'),
} as const satisfies Record<ClipPropertyPath, PathDefinition['validate']>

const PATH_DEFINITIONS = Object.fromEntries(
  CLIP_PROPERTY_PATH_DEFINITIONS.map((definition) => [
    definition.path,
    {
      groupId: definition.groupId,
      validate: PATH_VALIDATORS[definition.path],
    },
  ]),
) as Record<ClipPropertyPath, PathDefinition>

export class ClipPropertyEditService {
  async readClipProperties(args: ReadClipPropertiesArgs) {
    const target = this.resolveItem(args.clipId)
    if (target.kind === 'custom-effect') {
      return this.readCustomEffectProperties(target.item, args)
    }

    const item = target.item
    const groupIds = normalizeReadGroupIds(args.propertyGroups)
    const sampleContext = this.resolveReadSampleContext(item, args.sampleTime)
    const groups: Partial<Record<ReadGroupId, Record<string, unknown>>> = {}

    for (const groupId of groupIds) {
      this.ensureReadGroupSupported(item, groupId)
      groups[groupId] = this.buildReadGroupProperties(
        item,
        groupId,
        sampleContext.effectiveSampleFrame,
      )
    }

    if (groups.timeline && item.mediaType === 'video') {
      const media = useUnifiedStore().getMediaItem?.(item.mediaItemId)
      if (media?.metadata?.subjectTracks?.length) {
        const { visibleTrackStats } = await import('@/core/tracking/trackCache')
        const candidates = []
        const range = clipTime(item.timeRange)
        for (const track of media.metadata.subjectTracks) {
          const stats = await visibleTrackStats(media, track, range)
          if (stats) {
            candidates.push({ id: track.id, name: track.name, reviewCount: stats.reviewCount })
          }
        }
        groups.timeline.subjectTracks = candidates
      }
    }
    return {
      clipId: item.id,
      itemType: 'clip' as const,
      mediaType: item.mediaType,
      sampleTime: sampleContext.requestedSampleTimecode,
      groups,
    }
  }

  async updateClipProperties(args: UpdateClipPropertiesArgs) {
    const target = this.resolveItem(args.clipId)
    if (target.kind === 'custom-effect') {
      return this.updateCustomEffectProperties(target.item, args)
    }

    const item = target.item
    validateApplyPayload(args.match, args.apply)

    const keys = Object.keys(args.apply) as ClipPropertyPath[]
    const currentValues = this.buildCurrentPathValues(item)
    const normalizedPatchValues = normalizePatchValues(args.apply, currentValues)
    const resultKeys = getResultKeys(keys, normalizedPatchValues)

    for (const key of keys) {
      const definition = PATH_DEFINITIONS[key]
      if (!definition) {
        throw toolError('invalid_patch_path', `不支持的属性路径: ${key}`, { path: key })
      }
      this.ensureGroupSupported(item, definition.groupId)
      this.ensureStaticPropertyWritable(item, key)
      const validated = definition.validate(normalizedPatchValues[key])
      if (!validated.ok) {
        throw toolError(validated.code, validated.message, validated.details)
      }
      if (!isEqualValue(currentValues[key], args.match[key])) {
        throw toolError('match_failed', `属性匹配失败: ${key}`, {
          path: key,
          expected: args.match[key],
          actual: currentValues[key],
        })
      }
    }

    const before = pickValues(currentValues, resultKeys)
    const plan = this.buildPlan(item, resultKeys, normalizedPatchValues, currentValues)
    const after = { ...before, ...pickValues(normalizedPatchValues, resultKeys) }

    await useUnifiedStore().applyChangePlanWithHistory(plan)

    return {
      clipId: item.id,
      itemType: 'clip' as const,
      before,
      after,
    }
  }

  private resolveReadSampleContext(
    item: UnifiedTimelineItemData,
    sampleTime?: unknown,
  ): ReadSampleContext {
    const requestedSampleFrame =
      sampleTime !== undefined ? normalizeSampleTime(sampleTime) : useUnifiedStore().currentFrame
    const requestedSampleTimecode =
      typeof sampleTime === 'string' ? sampleTime : framesToTimecode(requestedSampleFrame)

    return {
      requestedSampleFrame,
      requestedSampleTimecode,
      effectiveSampleFrame: clampFrame(
        requestedSampleFrame,
        item.timeRange.timelineStartTime,
        item.timeRange.timelineEndTime,
      ),
    }
  }

  private ensureStaticPropertyWritable(item: UnifiedTimelineItemData, key: ClipPropertyPath) {
    const animationGroupId =
      AGENT_TOOL_STATIC_PROPERTY_TO_ANIMATION_GROUP_MAP[
        key as keyof typeof AGENT_TOOL_STATIC_PROPERTY_TO_ANIMATION_GROUP_MAP
      ]
    if (!animationGroupId || !hasAnimation(item, animationGroupId)) {
      return
    }

    throw toolError(
      'animated_property_requires_keyframe_tool',
      `属性 ${key} 当前由关键帧动画控制，不能通过 update_item 修改静态值。请改用 write_clip_keyframe 或 patch_clip_keyframe。`,
      {
        clipId: item.id,
        path: key,
        animationGroupId,
      },
    )
  }

  /** 按 id 解析时间轴项：媒体片段或自定义效果片段。 */
  private resolveItem(
    clipId: string,
  ):
    | { kind: 'clip'; item: UnifiedTimelineItemData }
    | { kind: 'custom-effect'; item: CustomEffectTimelineItemData } {
    if (!clipId || typeof clipId !== 'string') {
      throw toolError('invalid_arguments', 'clipId 必须是非空字符串')
    }

    const store = useUnifiedStore()
    const item = store.getTimelineItem(clipId)
    if (item) return { kind: 'clip', item }

    const effectItem = store.getCustomEffectItem(clipId)
    if (effectItem) return { kind: 'custom-effect', item: effectItem }

    throw toolError('clip_not_found', '未找到该时间轴片段。', { clipId })
  }

  /** 读取自定义效果片段：只有 timeline 与 effect 两个属性组。 */
  private async readCustomEffectProperties(
    item: CustomEffectTimelineItemData,
    args: ReadClipPropertiesArgs,
  ) {
    if (args.sampleTime !== undefined) {
      throw toolError(
        'invalid_arguments',
        'sampleTime 只用于媒体片段：自定义效果片段没有可采样的关键帧属性。',
        { clipId: item.id, itemType: 'custom-effect' },
      )
    }

    const groupIds = normalizeReadGroupIds(args.propertyGroups)
    const store = useUnifiedStore()
    const definitions: Record<string, CustomEffectParamDefinition> = groupIds.includes('effect')
      ? await store.getCustomEffectParamDefinitions(item.effectDirectoryId)
      : {}
    const groups: Partial<Record<ReadGroupId, Record<string, unknown>>> = {}

    for (const groupId of groupIds) {
      if (groupId === 'timeline') {
        groups.timeline = buildEffectTimelineGroup(item)
        continue
      }
      if (groupId === 'effect') {
        groups.effect = {
          effectDirectoryId: item.effectDirectoryId,
          effectDirectoryPath: formatDirectoryPath(item.effectDirectoryId),
          params: resolveEffectParams(definitions, item.effectParams),
          definitions,
        }
        continue
      }
      throw toolError('group_not_supported', `自定义效果片段不支持属性组 ${groupId}`, {
        clipId: item.id,
        itemType: 'custom-effect',
        groupId,
        supportedGroups: [...EFFECT_READ_GROUPS],
      })
    }

    return {
      clipId: item.id,
      itemType: 'custom-effect' as const,
      effectDirectoryId: item.effectDirectoryId,
      groups,
    }
  }

  /** 更新自定义效果片段：属性路径是 effect.<参数名>，按效果包 config.json 定义校验。 */
  private async updateCustomEffectProperties(
    item: CustomEffectTimelineItemData,
    args: UpdateClipPropertiesArgs,
  ) {
    validateApplyPayload(args.match, args.apply)

    const store = useUnifiedStore()
    const paths = Object.keys(args.apply)
    const definitions = await store.getCustomEffectParamDefinitions(item.effectDirectoryId)
    const currentParams = resolveEffectParams(definitions, item.effectParams)
    const patch: Record<string, CustomEffectParamValue | null> = {}
    const before: Record<string, unknown> = {}
    const after: Record<string, unknown> = {}

    for (const path of paths) {
      if (!path.startsWith(EFFECT_PROPERTY_PATH_PREFIX)) {
        throw toolError(
          'invalid_patch_path',
          `自定义效果片段只支持 effect.<参数名> 属性路径：${path}`,
          { path, itemType: 'custom-effect', availableParams: Object.keys(definitions) },
        )
      }

      const paramKey = path.slice(EFFECT_PROPERTY_PATH_PREFIX.length)
      const definition = definitions[paramKey]
      if (!paramKey || !definition) {
        throw toolError('effect_param_not_found', `效果包 config.json 未声明参数 ${paramKey}`, {
          path,
          paramKey,
          availableParams: Object.keys(definitions),
        })
      }

      const currentValue = currentParams[paramKey]
      if (!isEqualValue(currentValue, args.match[path])) {
        throw toolError('match_failed', `属性匹配失败: ${path}`, {
          path,
          expected: args.match[path],
          actual: currentValue,
        })
      }

      patch[paramKey] = await validateEffectParamValue({
        definition,
        paramKey,
        path,
        itemId: item.id,
        value: args.apply[path],
      })
      before[path] = currentValue
      after[path] = patch[paramKey]
    }

    const changed = paths.some((path) => !isEqualValue(before[path], after[path]))
    if (changed) {
      // before 传原始存储值，撤销回到操作前的真实状态，而不是回落到默认值的解析结果。
      const next = { ...currentParams, ...patch }
      for (const [key, definition] of Object.entries(definitions)) {
        if (definition.type === 'subjectTrack' && next[key] === null) delete next[key]
      }
      if (!isEqual(resolveEffectParams(definitions, item.effectParams), currentParams)) {
        throw toolError('match_failed', '校验期间效果参数已修改，请重新读取')
      }
      await store.setCustomEffectParams(item.id, next, {
        ...(item.effectParams ?? {}),
      })
    }

    return {
      clipId: item.id,
      itemType: 'custom-effect' as const,
      changed,
      before,
      after,
    }
  }

  private ensureGroupSupported(item: UnifiedTimelineItemData, groupId: ClipPropertyGroupId) {
    const supportedGroups = getSupportedGroups(item.mediaType)
    if (!['visual', 'audio'].includes(groupId)) {
      throw toolError('invalid_group', `无效的属性组: ${groupId}`, { groupId })
    }
    if (!supportedGroups.includes(groupId)) {
      throw toolError('group_not_supported', `该 clip 不支持属性组 ${groupId}`, {
        clipId: item.id,
        mediaType: item.mediaType,
        groupId,
        supportedGroups,
      })
    }
  }

  private ensureReadGroupSupported(item: UnifiedTimelineItemData, groupId: ReadGroupId) {
    if (groupId === 'timeline') {
      return
    }
    if (groupId === 'effect') {
      throw toolError('group_not_supported', 'effect 属性组只用于自定义效果片段', {
        clipId: item.id,
        itemType: 'clip',
        groupId,
        supportedGroups: [...getSupportedGroups(item.mediaType), 'timeline'],
      })
    }
    this.ensureGroupSupported(item, groupId)
  }

  private buildReadGroupProperties(
    item: UnifiedTimelineItemData,
    groupId: ReadGroupId,
    frame?: number,
  ) {
    if (groupId === 'timeline') {
      const timelineStart = item.timeRange.timelineStartTime
      const timelineEnd = item.timeRange.timelineEndTime
      return {
        trackId: item.trackId,
        start: framesToTimecode(timelineStart),
        end: framesToTimecode(timelineEnd),
        duration: framesToTimecode(timelineEnd - timelineStart),
        ...(item.mediaType === 'video' || item.mediaType === 'audio'
          ? {
              mediaId: item.mediaItemId ?? null,
              clipStart: framesToTimecode(item.timeRange.clipStartTime),
              clipEnd: framesToTimecode(item.timeRange.clipEndTime),
            }
          : {}),
      }
    }
    if (groupId === 'effect') {
      throw toolError('group_not_supported', 'effect 属性组只用于自定义效果片段', {
        clipId: item.id,
        itemType: 'clip',
        groupId,
      })
    }

    return this.buildGroupProperties(item, groupId, frame)
  }

  private buildGroupProperties(
    item: UnifiedTimelineItemData,
    groupId: ClipPropertyGroupId,
    frame?: number,
  ) {
    if (groupId === 'visual') {
      const resolved = TimelineItemQueries.getResolvedRenderConfig(item)
      if (!('visual' in resolved)) {
        throw toolError('group_not_supported', `该 clip 不支持属性组 ${groupId}`, {
          clipId: item.id,
          mediaType: item.mediaType,
          groupId,
        })
      }
      const animatedPosition =
        frame !== undefined ? getCurrentGroupValue(item, frame, 'visual.position') : null
      const animatedSize =
        frame !== undefined ? getCurrentGroupValue(item, frame, 'visual.size') : null
      const animatedRotation =
        frame !== undefined ? getCurrentGroupValue(item, frame, 'visual.rotation') : null
      const animatedBlendIntensity =
        frame !== undefined ? getCurrentGroupValue(item, frame, 'visual.blendIntensity') : null
      return {
        position: {
          x: roundNumeric(animatedPosition?.x ?? resolved.visual.x),
          y: roundNumeric(animatedPosition?.y ?? resolved.visual.y),
        },
        size: {
          width: roundNumeric(animatedSize?.width ?? resolved.visual.width),
          height: roundNumeric(animatedSize?.height ?? resolved.visual.height),
        },
        rotation: roundNumeric(animatedRotation?.rotation ?? resolved.visual.rotation),
        blendIntensity: roundNumeric(
          animatedBlendIntensity?.blendIntensity ?? resolved.visual.blendIntensity,
        ),
        blendMode: resolved.visual.blendMode,
        proportionalScale: resolved.visual.proportionalScale,
      }
    }

    if (groupId === 'audio') {
      const resolved = TimelineItemQueries.getResolvedRenderConfig(item)
      if (!('audio' in resolved)) {
        throw toolError('group_not_supported', `该 clip 不支持属性组 ${groupId}`, {
          clipId: item.id,
          mediaType: item.mediaType,
          groupId,
        })
      }
      const animatedVolume =
        frame !== undefined ? getCurrentGroupValue(item, frame, 'audio.volume') : null
      return {
        volume: roundNumeric(animatedVolume?.volume ?? resolved.audio.volume),
        isMuted: resolved.audio.isMuted,
      }
    }

    throw toolError('group_not_supported', `该 clip 不支持属性组 ${groupId}`, {
      clipId: item.id,
      mediaType: item.mediaType,
      groupId,
    })
  }

  private buildCurrentPathValues(item: UnifiedTimelineItemData): Record<ClipPropertyPath, unknown> {
    const result: Partial<Record<ClipPropertyPath, unknown>> = {}

    if (getSupportedGroups(item.mediaType).includes('visual')) {
      const visual = this.buildGroupProperties(item, 'visual')
      result['visual.position.x'] = visual.position?.x
      result['visual.position.y'] = visual.position?.y
      result['visual.size.width'] = visual.size?.width
      result['visual.size.height'] = visual.size?.height
      result['visual.rotation'] = visual.rotation
      result['visual.blendIntensity'] = visual.blendIntensity
      result['visual.blendMode'] = visual.blendMode
      result['visual.proportionalScale'] = visual.proportionalScale
    }

    if (getSupportedGroups(item.mediaType).includes('audio')) {
      const audio = this.buildGroupProperties(item, 'audio')
      result['audio.volume'] = audio.volume
      result['audio.isMuted'] = audio.isMuted
    }

    return result as Record<ClipPropertyPath, unknown>
  }

  private buildPlan(
    item: UnifiedTimelineItemData,
    keys: ClipPropertyPath[],
    patch: Record<string, unknown>,
    currentValues: Record<ClipPropertyPath, unknown>,
  ): ChangePlan {
    const frame = getCommitFrame(item)
    const context = {
      item,
      frame,
      applyChangePlan: useUnifiedStore().applyChangePlanWithHistory,
    }

    const directEntries: DirectPropertyBatchPlanEntry[] = []
    const visualConfigPatch: Record<string, unknown> = {}
    const audioConfigPatch: Record<string, unknown> = {}
    const nextPosition = {
      x: (patch['visual.position.x'] ?? currentValues['visual.position.x']) as number,
      y: (patch['visual.position.y'] ?? currentValues['visual.position.y']) as number,
    }
    const nextSize = {
      width: (patch['visual.size.width'] ?? currentValues['visual.size.width']) as number,
      height: (patch['visual.size.height'] ?? currentValues['visual.size.height']) as number,
    }

    for (const key of keys) {
      const value = patch[key]
      switch (key) {
        case 'visual.position.x':
        case 'visual.position.y':
          break
        case 'visual.size.width':
        case 'visual.size.height':
          break
        case 'visual.rotation':
          directEntries.push({ propertyId: 'visual.rotation', value })
          break
        case 'visual.blendIntensity':
          directEntries.push({ propertyId: 'visual.blendIntensity', value })
          break
        case 'audio.volume':
          directEntries.push({ propertyId: 'audio.volume', value })
          break
        case 'visual.blendMode':
          visualConfigPatch.blendMode = value
          break
        case 'visual.proportionalScale':
          visualConfigPatch.proportionalScale = value
          break
        case 'audio.isMuted':
          audioConfigPatch.isMuted = value
          break
      }
    }

    if (keys.includes('visual.position.x') || keys.includes('visual.position.y')) {
      directEntries.push({ propertyId: 'visual.position', value: nextPosition })
    }

    if (keys.includes('visual.size.width') || keys.includes('visual.size.height')) {
      directEntries.push({ propertyId: 'visual.size', value: nextSize })
    }

    const operations: ChangeOperation[] = []

    if (Object.keys(visualConfigPatch).length > 0) {
      operations.push({
        kind: 'visual-config-patch',
        timelineItemId: item.id,
        frame,
        patch: visualConfigPatch,
      } as ChangeOperation)
    }

    if (Object.keys(audioConfigPatch).length > 0) {
      operations.push({
        kind: 'audio-config-patch',
        timelineItemId: item.id,
        frame,
        patch: audioConfigPatch,
      } as ChangeOperation)
    }

    if (directEntries.length > 0) {
      const mergedEntries = mergeDirectEntries(directEntries)
      for (const entry of mergedEntries) {
        operations.push(
          ...propertyMutationCommitter.createDirectPlan(
            context,
            entry.propertyId as never,
            entry.value,
          ).operations,
        )
      }
    }

    return {
      propertyId: getPlanPropertyId(keys),
      historyLabel: historyLabels.updateClipProperties(),
      operations,
    }
  }
}

function normalizeReadGroupIds(groupIds: unknown): ReadGroupId[] {
  if (!Array.isArray(groupIds) || groupIds.length === 0) {
    throw toolError('invalid_arguments', 'groupIds 必须是非空数组')
  }

  for (const groupId of groupIds) {
    if (!['visual', 'audio', 'timeline', 'effect'].includes(groupId)) {
      throw toolError('invalid_group', `无效的属性组: ${groupId}`, { groupId })
    }
  }

  return Array.from(new Set(groupIds)) as ReadGroupId[]
}

function normalizeSampleTime(sampleTime: unknown): number {
  if (typeof sampleTime !== 'string' || !isValidAgentToolTimecode(sampleTime)) {
    throw toolError('invalid_arguments', 'sampleTime 必须是格式为 HH:MM:SS+FF 的时间码')
  }
  return parseAgentToolTimecode(sampleTime)
}

function clampFrame(frame: number, min: number, max: number) {
  return Math.min(Math.max(frame, min), max)
}

function mergeDirectEntries(
  entries: DirectPropertyBatchPlanEntry[],
): DirectPropertyBatchPlanEntry[] {
  const grouped = new Map<string, DirectPropertyBatchPlanEntry>()

  for (const entry of entries) {
    grouped.set(entry.propertyId, entry)
  }

  return Array.from(grouped.values())
}

function getPlanPropertyId(keys: ClipPropertyPath[]): ChangePlan['propertyId'] {
  if (keys.some((key) => key.startsWith('audio.'))) return 'audio.volume'
  return 'visual.position'
}

function getSupportedGroups(
  mediaType: UnifiedTimelineItemData['mediaType'],
): ClipPropertyGroupId[] {
  return [...getSupportedClipPropertyGroups(mediaType)]
}

function normalizePatchValues(
  patch: Record<string, unknown>,
  currentValues: Record<ClipPropertyPath, unknown>,
): Record<ClipPropertyPath, unknown> {
  const normalized = { ...patch } as Record<ClipPropertyPath, unknown>
  const nextProportionalScale = (patch['visual.proportionalScale'] ??
    currentValues['visual.proportionalScale']) as boolean | undefined
  const hasWidth = Object.prototype.hasOwnProperty.call(patch, 'visual.size.width')
  const hasHeight = Object.prototype.hasOwnProperty.call(patch, 'visual.size.height')

  if (!nextProportionalScale) {
    return normalized
  }

  if (hasWidth && hasHeight) {
    throw toolError(
      'invalid_arguments',
      '当 visual.proportionalScale 为 true 时，visual.size.width 和 visual.size.height 不能同时显式提供。请只修改其中一个，另一个会自动计算。',
    )
  }

  const currentWidth = currentValues['visual.size.width']
  const currentHeight = currentValues['visual.size.height']
  if (
    typeof currentWidth !== 'number' ||
    !Number.isFinite(currentWidth) ||
    currentWidth <= 0 ||
    typeof currentHeight !== 'number' ||
    !Number.isFinite(currentHeight) ||
    currentHeight <= 0
  ) {
    return normalized
  }

  if (hasWidth) {
    const nextWidth = normalized['visual.size.width']
    if (typeof nextWidth === 'number' && Number.isFinite(nextWidth) && nextWidth > 0) {
      normalized['visual.size.height'] = roundNumeric((nextWidth * currentHeight) / currentWidth)
    }
  }

  if (hasHeight) {
    const nextHeight = normalized['visual.size.height']
    if (typeof nextHeight === 'number' && Number.isFinite(nextHeight) && nextHeight > 0) {
      normalized['visual.size.width'] = roundNumeric((nextHeight * currentWidth) / currentHeight)
    }
  }

  return normalized
}

function getResultKeys(
  keys: ClipPropertyPath[],
  normalizedPatchValues: Record<ClipPropertyPath, unknown>,
): ClipPropertyPath[] {
  const resultKeys = new Set(keys)

  if (
    Object.prototype.hasOwnProperty.call(normalizedPatchValues, 'visual.size.width') &&
    !resultKeys.has('visual.size.width')
  ) {
    resultKeys.add('visual.size.width')
  }

  if (
    Object.prototype.hasOwnProperty.call(normalizedPatchValues, 'visual.size.height') &&
    !resultKeys.has('visual.size.height')
  ) {
    resultKeys.add('visual.size.height')
  }

  return Array.from(resultKeys)
}

function getCommitFrame(item: UnifiedTimelineItemData): number {
  const currentFrame = useUnifiedStore().currentFrame
  if (
    currentFrame >= item.timeRange.timelineStartTime &&
    currentFrame < item.timeRange.timelineEndTime
  ) {
    return currentFrame
  }
  return item.timeRange.timelineStartTime
}

function validateApplyPayload(match: Record<string, unknown>, apply: Record<string, unknown>) {
  if (!isPlainObject(match) || !isPlainObject(apply)) {
    throw toolError('invalid_arguments', 'match 和 apply 必须是对象')
  }

  const matchKeys = Object.keys(match).sort()
  const applyKeys = Object.keys(apply).sort()

  if (matchKeys.length === 0 || applyKeys.length === 0) {
    throw toolError('invalid_arguments', 'match 和 apply 不能为空')
  }

  if (
    matchKeys.length !== applyKeys.length ||
    matchKeys.some((key, index) => key !== applyKeys[index])
  ) {
    throw toolError('invalid_arguments', 'match 与 apply 的 key 集合必须一致', {
      matchKeys,
      applyKeys,
    })
  }
}

function validateFiniteNumber(path: string) {
  return (value: unknown) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false as const, code: 'invalid_value_type', message: `${path} 必须是有限数字` }
    }
    return { ok: true as const, value }
  }
}

function validatePositiveNumber(path: string) {
  return (value: unknown) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false as const, code: 'invalid_value_type', message: `${path} 必须是有限数字` }
    }
    if (value <= 0) {
      return { ok: false as const, code: 'invalid_value_type', message: `${path} 必须大于 0` }
    }
    return { ok: true as const, value }
  }
}

function validateRangeNumber(path: string, min: number, max: number) {
  return (value: unknown) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false as const, code: 'invalid_value_type', message: `${path} 必须是数字` }
    }
    if (value < min || value > max) {
      return {
        ok: false as const,
        code: 'invalid_value_type',
        message: `${path} 必须在 ${min} 到 ${max} 之间`,
      }
    }
    return { ok: true as const, value }
  }
}

function validateBoolean(path: string) {
  return (value: unknown) => {
    if (typeof value !== 'boolean') {
      return { ok: false as const, code: 'invalid_value_type', message: `${path} 必须是布尔值` }
    }
    return { ok: true as const, value }
  }
}

function validateBlendMode(value: unknown) {
  if (!isBlendMode(value)) {
    return {
      ok: false as const,
      code: 'invalid_enum_value',
      message: 'visual.blendMode 不是支持的 blendMode',
    }
  }
  return { ok: true as const, value: value as BlendMode }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function pickValues(source: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.map((key) => [key, source[key]]))
}

function isEqualValue(a: unknown, b: unknown): boolean {
  if (isNullish(a) && isNullish(b)) {
    return true
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) <= NUMERIC_MATCH_EPSILON
  }
  return isEqual(a, b)
}

function roundNumeric(value: number): number {
  return Number(value.toFixed(NUMERIC_DISPLAY_DECIMALS))
}

function isNullish(value: unknown): value is null | undefined {
  return value === null || value === undefined
}

function toolError(code: string, message: string, details?: Record<string, unknown>) {
  const error = new Error(message) as Error & {
    toolCode?: string
    toolDetails?: Record<string, unknown>
  }
  error.toolCode = code
  error.toolDetails = details
  return error
}

/** 自定义效果片段时间轴组的字段，与媒体片段的 timeline 组保持同名。 */
function buildEffectTimelineGroup(item: CustomEffectTimelineItemData) {
  const timelineStart = item.timeRange.timelineStartTime
  const timelineEnd = item.timeRange.timelineEndTime
  return {
    trackId: item.trackId,
    start: framesToTimecode(timelineStart),
    end: framesToTimecode(timelineEnd),
    duration: framesToTimecode(timelineEnd - timelineStart),
  }
}

/**
 * 按效果包 config.json 的定义解析一份完整的效果参数。
 *
 * 存储值先按定义纠偏（范围、精度、枚举），缺失时回落到定义默认值；
 * config.json 已删除但片段上仍有存储值的参数原样保留，避免整份回写时静默丢数据。
 */
function resolveEffectParams(
  definitions: Record<string, CustomEffectParamDefinition>,
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {}

  for (const [key, definition] of Object.entries(definitions)) {
    const coerced = coerceCustomEffectParamValue(definition, raw?.[key])
    resolved[key] =
      coerced ?? (definition.type === 'subjectTrack' ? null : (definition.default ?? ''))
  }

  for (const [key, value] of Object.entries(raw ?? {})) {
    if (!(key in resolved)) resolved[key] = value
  }

  return resolved
}

/**
 * 按参数定义校验并纠偏单个效果参数的提交值。
 *
 * 数值越界直接拒绝而不是静默截断；精度按定义格式化后返回，调用方拿到的 after 即落盘值。
 * `texture` 槽位存的是源片段 id：空串表示解除绑定，非空必须是存在的视频或图片片段。
 */
async function validateEffectParamValue(params: {
  definition: CustomEffectParamDefinition
  paramKey: string
  path: string
  itemId: string
  value: unknown
}): Promise<CustomEffectParamValue | null> {
  const { definition, paramKey, path, itemId, value } = params
  const label = definition.label?.trim() || paramKey

  switch (definition.type) {
    case 'number':
    case 'angle': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw toolError('invalid_value_type', `${label} 必须是有限数字`, { path })
      }
      if (definition.min !== undefined && value < definition.min) {
        throw toolError('invalid_value_type', `${label} 不能小于 ${definition.min}`, {
          path,
          min: definition.min,
        })
      }
      if (definition.max !== undefined && value > definition.max) {
        throw toolError('invalid_value_type', `${label} 不能大于 ${definition.max}`, {
          path,
          max: definition.max,
        })
      }
      const coerced = coerceCustomEffectParamValue(definition, value)
      if (coerced === undefined) {
        throw toolError('invalid_value_type', `${label} 不是有效数字`, { path })
      }
      return coerced
    }
    case 'boolean': {
      if (typeof value !== 'boolean') {
        throw toolError('invalid_value_type', `${label} 必须是布尔值`, { path })
      }
      return value
    }
    case 'enum': {
      const options = (definition.options ?? []).map((option) => option.value)
      if (typeof value !== 'string' || !options.includes(value)) {
        throw toolError('invalid_enum_value', `${label} 必须是 ${options.join(' / ')} 之一`, {
          path,
          options,
        })
      }
      return value
    }
    case 'text': {
      if (typeof value !== 'string') {
        throw toolError('invalid_value_type', `${label} 必须是字符串`, { path })
      }
      return value
    }
    case 'subjectTrack': {
      if (value === null) return null
      const binding = normalizeSubjectTrackBinding(value)
      if (!binding)
        throw toolError(
          'invalid_value_type',
          `${label} 需要 clipId、positionSmoothing 和 sizeSmoothing（0–100 整数），subjectTrackId 可选，清空时传 null`,
          { path },
        )
      const store = useUnifiedStore()
      const source = store.getTimelineItem(binding.clipId)
      if (source?.mediaType !== 'video')
        throw toolError('effect_track_source_invalid', `${label} 需要时间轴视频片段`, { path })
      if (binding.subjectTrackId) {
        const media = store.getMediaItem(source.mediaItemId)
        const track = media?.metadata?.subjectTracks?.find((t) => t.id === binding.subjectTrackId)
        if (!media || !track)
          throw toolError('effect_track_invalid', `${label} 的主体轨迹不存在`, { path })
        const { trackIntersectsClip } = await import('@/core/tracking/trackCache')
        if (!(await trackIntersectsClip(media, track, clipTime(source.timeRange))))
          throw toolError('effect_track_invalid', `${label} 的轨迹在片段内无记录`, { path })
      }
      return binding
    }
    case 'texture': {
      if (typeof value !== 'string') {
        throw toolError('invalid_value_type', `${label} 必须是片段 id 字符串，空串表示解除绑定`, {
          path,
        })
      }
      const sourceItemId = value.trim()
      if (!sourceItemId) return ''
      if (sourceItemId === itemId) {
        throw toolError('effect_slot_source_invalid', `${label} 不能绑定效果片段自身`, {
          path,
          sourceItemId,
        })
      }
      const source = useUnifiedStore().getTimelineItem(sourceItemId)
      if (!source) {
        throw toolError(
          'effect_slot_source_invalid',
          `${label} 绑定的时间轴片段不存在: ${sourceItemId}`,
          { path, sourceItemId },
        )
      }
      if (
        !TimelineItemQueries.isVideoTimelineItem(source) &&
        !TimelineItemQueries.isImageTimelineItem(source)
      ) {
        throw toolError(
          'effect_slot_source_invalid',
          `${label} 只能绑定视频或图片片段: ${sourceItemId}`,
          {
            path,
            sourceItemId,
          },
        )
      }
      return sourceItemId
    }
  }
}
