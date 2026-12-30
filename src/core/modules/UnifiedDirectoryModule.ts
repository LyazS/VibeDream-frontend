import type { CommitGuard } from '@/core/asset/persistence'
import { ref, computed, shallowRef, triggerRef } from 'vue'
import { isMediaAsset, type UnifiedLibraryAssetData } from '@/core/asset/types'
import { withProjectLibraryLock } from '@/core/directory/libraryLock'
import { generateDirectoryId, generateTabId } from '@/core/utils/idGenerator'
import type {
  VirtualDirectory,
  DisplayTab,
  DisplayItem,
  ClipboardState,
  ClipboardItem,
  PasteResult,
  ViewMode,
  SortBy,
  SortOrder,
  UnifiedDirectoryConfig,
  DirectoryCreateOptions,
} from '@/core/directory/types'
import { BASE_DIRECTORY_TYPE } from '@/core/directory/types'
import type { AssetModule } from './AssetModule'
import {
  splitLibraryName,
  isValidLibraryDirectoryName,
  getLibraryNameKey,
  normalizeLibraryName,
} from '@/core/directory/libraryName'
import { getReservedLibraryNames } from '@/core/directory/libraryLock'
import { AssetLocationIndex } from '@/core/directory/AssetLocationIndex'
import { ModuleRegistry, MODULE_NAMES } from './ModuleRegistry'
import { assetPersistenceService } from '@/core/asset/persistence'

type MoveMutationResult = { success: boolean; error?: string; code?: string }

/**
 * 统一目录模块（简化版）
 * 管理虚拟目录的创建、导航和标签页功能
 * 持久化由项目模块统一管理
 */
export function createUnifiedDirectoryModule(registry: ModuleRegistry) {
  // 通过注册中心获取依赖模块
  const assetModule = registry.get<AssetModule>(MODULE_NAMES.ASSET)
  let ensureMediaReadyForLazyLoad: ((mediaId: string) => Promise<unknown>) | null = null

  // ==================== 状态定义 ====================

  // 目录列表
  const directories = ref<Map<string, VirtualDirectory>>(new Map())

  // 目录内容的运行时索引。持久化归属只保存在媒体 Meta 的 parentDirectoryId 中。
  const assetLocationIndex = shallowRef(new AssetLocationIndex())

  function notifyAssetLocationChanged(): void {
    triggerRef(assetLocationIndex)
  }

  // 打开的标签页列表
  const openTabs = ref<DisplayTab[]>([])

  // 当前活动标签页ID
  const activeTabId = ref<string>('')

  // 剪贴板状态
  const clipboardState = ref<ClipboardState>({
    items: [],
    sourceDirId: null,
    timestamp: 0,
  })

  const directoryDeletedListeners = new Set<(directoryIds: string[]) => void>()

  /** 注册目录树删除完成回调，供时间轴清理引用了已删除目录的效果项。 */
  function registerDirectoryDeletedListener(
    listener: (directoryIds: string[]) => void,
  ): () => void {
    directoryDeletedListeners.add(listener)
    return () => directoryDeletedListeners.delete(listener)
  }

  // 视图模式状态
  const viewMode = ref<ViewMode>('medium-icon')

  // 排序状态
  const sortBy = ref<SortBy>('date')
  const sortOrder = ref<SortOrder>('desc')

  // ==================== 计算属性 ====================

  // 当前活动的标签页
  const activeTab = computed(() => {
    return openTabs.value.find((tab) => tab.id === activeTabId.value) || null
  })

  // 当前显示的目录
  const currentDir = computed(() => {
    if (!activeTab.value) return null
    return directories.value.get(activeTab.value.dirId) || null
  })

  type DirectoryMutationErrorCode =
    | 'invalid_name'
    | 'duplicate_name'
    | 'not_found'
    | 'directory_not_found'
    | 'root_directory_protected'
    | 'directory_not_empty'
    | 'invalid_directory_structure'
  type DirectoryMutationResult =
    | { success: true; directory: VirtualDirectory }
    | { success: false; error: string; code: DirectoryMutationErrorCode }
  type NameValidationResult =
    | { ok: true; normalizedName: string }
    | { ok: false; error: string; code: 'invalid_name' | 'duplicate_name' }

  function normalizeDirectoryName(name: string): string {
    return normalizeLibraryName(name)
  }

  function getSiblingDirectories(parentId: string | null): VirtualDirectory[] {
    return Array.from(directories.value.values()).filter((dir) => dir.parentId === parentId)
  }

  function getSiblingItemNames(parentId: string | null, excludeId?: string): string[] {
    const directoryNames = getSiblingDirectories(parentId)
      .filter((dir) => dir.id !== excludeId)
      .map((dir) => dir.name)
    const assetNames = assetModule
      .getAllAssets()
      .filter((asset) => asset.parentDirectoryId === parentId && asset.id !== excludeId)
      .map((asset) => asset.name)
    const reservedNames = parentId
      ? getReservedLibraryNames(assetPersistenceService.currentProjectId, parentId)
      : []
    return [...directoryNames, ...assetNames, ...reservedNames]
  }
  function getDirectoryAncestorIds(dirId: string): Set<string> {
    const ancestors = new Set<string>()
    const visited = new Set<string>()
    let current = directories.value.get(dirId)
    while (current?.parentId && !visited.has(current.id)) {
      visited.add(current.id)
      ancestors.add(current.parentId)
      current = directories.value.get(current.parentId)
    }
    return ancestors
  }

  function hasValidDirectoryChain(dirId: string): boolean {
    const visited = new Set<string>()
    let current = directories.value.get(dirId)
    while (current) {
      if (visited.has(current.id)) return false
      visited.add(current.id)
      if (!current.parentId) return true
      current = directories.value.get(current.parentId)
    }
    return false
  }

  function validateLibraryItemName(
    name: string,
    parentId: string | null,
    excludeId?: string,
  ): NameValidationResult {
    const normalizedName = normalizeLibraryName(name)
    if (!normalizedName) {
      return { ok: false, error: '名称不能为空', code: 'invalid_name' }
    }

    if (
      !isValidLibraryDirectoryName(name) ||
      (parentId &&
        getDirectory(parentId)?.parentId === null &&
        getLibraryNameKey(name) === '__internal__')
    )
      return { ok: false, error: '名称无效或已保留', code: 'invalid_name' }
    const duplicate = getSiblingItemNames(parentId, excludeId).find(
      (siblingName) => getLibraryNameKey(siblingName) === getLibraryNameKey(normalizedName),
    )
    if (duplicate) {
      return {
        ok: false,
        error: `当前目录下已存在同名项目“${normalizedName}”`,
        code: 'duplicate_name',
      }
    }

    return { ok: true, normalizedName }
  }

  function validateDirectoryName(
    name: string,
    parentId: string | null,
    excludeDirId?: string,
  ): NameValidationResult {
    const normalizedName = normalizeDirectoryName(name)

    if (!normalizedName) {
      return { ok: false, error: '目录名称不能为空', code: 'invalid_name' }
    }

    if (normalizedName === '.' || normalizedName === '..') {
      return { ok: false, error: '目录名称不能为 . 或 ..', code: 'invalid_name' }
    }

    if (/[\/\\]/.test(normalizedName)) {
      return { ok: false, error: '目录名称不能包含 / 或 \\', code: 'invalid_name' }
    }

    if (/[\u0000-\u001f\u007f]/.test(normalizedName)) {
      return { ok: false, error: '目录名称不能包含控制字符', code: 'invalid_name' }
    }

    return validateLibraryItemName(name, parentId, excludeDirId)
  }

  assetModule.setAssetNameValidator((assetId, newName) => {
    const asset = getDirectoryAsset(assetId)
    if (!asset) return { ok: false, error: '素材不存在', code: 'item_not_found' }
    return validateLibraryItemName(newName, asset.parentDirectoryId, assetId)
  })

  function createDirectoryRecord(
    name: string,
    parentId: string | null = null,
    options: DirectoryCreateOptions = {},
  ): VirtualDirectory {
    const newDir: VirtualDirectory = {
      type: options.type ?? BASE_DIRECTORY_TYPE,
      id: generateDirectoryId(),
      name,
      parentId,
      createdAt: new Date().toISOString(),
      childDirIds: [],
      metadata: options.metadata,
    }

    directories.value.set(newDir.id, newDir)

    if (parentId) {
      const parentDir = directories.value.get(parentId)
      if (parentDir) {
        parentDir.childDirIds.push(newDir.id)
      }
    }

    return newDir
  }

  // ==================== 核心方法 ====================

  /**
   * 注入媒体 ready 资源确保器。
   *
   * 目录模块只负责“用户看到了某个目录，需要启动这个目录里的懒加载媒体”；
   * 具体媒体文件准备、解码、保存和状态汇聚由 JobRuntime 的 media-ready DAG 负责。
   */
  function setMediaReadyEnsurer(ensurer: (mediaId: string) => Promise<unknown>): void {
    ensureMediaReadyForLazyLoad = ensurer
  }

  /**
   * 创建新目录
   */
  function createDirectory(
    name: string,
    parentId: string | null = null,
    options: DirectoryCreateOptions = {},
  ): DirectoryMutationResult {
    if (parentId && !directories.value.has(parentId)) {
      return { success: false, error: '父目录不存在', code: 'not_found' }
    }

    const validation = validateDirectoryName(name, parentId)
    if (!validation.ok) {
      return { success: false, error: validation.error, code: validation.code }
    }

    return {
      success: true,
      directory: createDirectoryRecord(validation.normalizedName, parentId, options),
    }
  }

  /**
   * 重命名目录
   */
  function renameDirectory(id: string, newName: string): DirectoryMutationResult {
    const dir = directories.value.get(id)
    if (!dir) {
      return { success: false, error: '目录不存在', code: 'not_found' }
    }

    if (dir.parentId === null) {
      return { success: false, error: '不能重命名根目录', code: 'invalid_name' }
    }

    const validation = validateDirectoryName(newName, dir.parentId, id)
    if (!validation.ok) {
      return { success: false, error: validation.error, code: validation.code }
    }

    dir.name = validation.normalizedName
    return { success: true, directory: dir }
  }

  /**
   * 获取目录
   */
  function getDirectory(id: string): VirtualDirectory | undefined {
    return directories.value.get(id)
  }

  /**
   * 为刚创建或刚恢复的媒体登记目录归属。
   * 媒体对象必须已经带有有效的 parentDirectoryId，不能在这里自动补齐。
   */
  function registerAssetLocation(assetId: string): { success: boolean; error?: string } {
    const asset = getDirectoryAsset(assetId)
    if (!asset) {
      return { success: false, error: '素材不存在' }
    }
    if (!directories.value.has(asset.parentDirectoryId)) {
      return { success: false, error: '素材所属文件夹不存在' }
    }

    try {
      assetLocationIndex.value.register(asset.id, asset.parentDirectoryId)
      notifyAssetLocationChanged()
      return { success: true }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : '登记素材目录归属失败',
      }
    }
  }

  /**
   * 返回素材持久化的所属目录。目录不存在时视为无效归属。
   */
  function getAssetDirectoryId(assetId: string): string | null {
    const asset = getDirectoryAsset(assetId)
    if (!asset || !directories.value.has(asset.parentDirectoryId)) {
      return null
    }
    return asset.parentDirectoryId
  }

  function getAssetIdsInDirectory(dirId: string): string[] {
    return assetLocationIndex.value.getAssetIds(dirId)
  }

  /**
   * 判断目录是否完全为空。只有没有直属素材且没有子目录的目录才可以安全撤销删除。
   */
  function isDirectoryEmpty(dirId: string): boolean {
    const dir = directories.value.get(dirId)
    return Boolean(
      dir &&
        dir.childDirIds.length === 0 &&
        getAssetIdsInDirectory(dirId).length === 0 &&
        getSiblingDirectories(dirId).length === 0 &&
        !assetModule.getAllAssets().some((asset) => asset.parentDirectoryId === dirId),
    )
  }

  function getDirectoryChildIndex(parentId: string, childId: string): number {
    return directories.value.get(parentId)?.childDirIds.indexOf(childId) ?? -1
  }

  function insertDirectoryIntoParent(parentId: string, directoryId: string, index?: number): void {
    const parent = directories.value.get(parentId)
    if (!parent) {
      throw new Error('父目录不存在')
    }

    const insertionIndex = Math.min(
      Math.max(index ?? parent.childDirIds.length, 0),
      parent.childDirIds.length,
    )
    parent.childDirIds.splice(insertionIndex, 0, directoryId)
  }

  /**
   * 恢复一个已删除的空目录。调用方必须保留原始目录快照与父目录中的位置。
   */
  function restoreDirectory(
    directory: VirtualDirectory,
    parentId: string,
    parentIndex: number,
  ): DirectoryMutationResult {
    if (directories.value.has(directory.id)) {
      return { success: false, error: '目录已存在', code: 'duplicate_name' }
    }
    if (!directories.value.has(parentId)) {
      return { success: false, error: '父目录不存在', code: 'not_found' }
    }
    if (directory.childDirIds.length > 0) {
      return { success: false, error: '只能恢复空目录', code: 'invalid_name' }
    }

    const validation = validateDirectoryName(directory.name, parentId)
    if (!validation.ok) {
      return { success: false, error: validation.error, code: validation.code }
    }

    const restoredDirectory: VirtualDirectory = {
      ...directory,
      name: validation.normalizedName,
      parentId,
      childDirIds: [],
    }
    directories.value.set(restoredDirectory.id, restoredDirectory)
    insertDirectoryIntoParent(parentId, restoredDirectory.id, parentIndex)
    return { success: true, directory: restoredDirectory }
  }

  /**
   * 删除一个空目录。标签页属于界面导航状态，沿用常规目录删除时的关闭/回退策略。
   */
  function removeEmptyDirectory(dirId: string): DirectoryMutationResult {
    const dir = directories.value.get(dirId)
    if (!dir) {
      return { success: false, error: '目录不存在', code: 'directory_not_found' }
    }
    if (dir.parentId === null) {
      return { success: false, error: '不能删除根目录', code: 'root_directory_protected' }
    }
    if (!isDirectoryEmpty(dirId)) {
      return { success: false, error: '目录不为空', code: 'directory_not_empty' }
    }

    const parent = directories.value.get(dir.parentId)
    if (!parent) {
      return { success: false, error: '父目录不存在', code: 'not_found' }
    }

    const index = parent.childDirIds.indexOf(dirId)
    if (index < 0) {
      return { success: false, error: '父目录中缺少此目录', code: 'invalid_directory_structure' }
    }
    parent.childDirIds.splice(index, 1)

    const tabsToClose = openTabs.value.filter((tab) => tab.dirId === dirId).map((tab) => tab.id)
    for (const tabId of tabsToClose) {
      if (openTabs.value.length === 1) {
        const tab = openTabs.value.find((item) => item.id === tabId)
        if (tab) {
          tab.dirId = dir.parentId
          activeTabId.value = tab.id
        }
      } else {
        closeTab(tabId)
      }
    }

    directories.value.delete(dirId)
    return { success: true, directory: dir }
  }

  function getLibraryLockScope(): { projectId: string; workspaceKey: string | null } {
    const context = assetPersistenceService.captureContext()
    return {
      projectId: context.projectId,
      workspaceKey: context.workspaceKey ?? null,
    }
  }

  /**
   * 移动素材。保存失败时补写原归属，恢复成功后才报告已回滚。
   */
  async function moveAssetToDirectory(
    assetId: string,
    targetDirectoryId: string,
  ): Promise<MoveMutationResult> {
    return withProjectLibraryLock(getLibraryLockScope(), () =>
      moveAssetToDirectoryInLock(assetId, targetDirectoryId),
    )
  }

  function relocateItem(
    item: DisplayItem,
    from: { parentId: string; name: string },
    to: { parentId: string; name: string },
    check?: () => void,
    signal?: AbortSignal,
  ) {
    const context = assetPersistenceService.captureContext()
    return withProjectLibraryLock(
      context,
      async () => {
        context.assertActive()
        check?.()
        const entry = item.type === 'directory' ? getDirectory(item.id) : getDirectoryAsset(item.id)
        if (
          !entry ||
          entry.name !== from.name ||
          ('parentId' in entry ? entry.parentId : entry.parentDirectoryId) !== from.parentId
        )
          return { success: false, code: 'state_mismatch', error: '来源位置或名称已变化' }
        if (item.type === 'directory') {
          entry.name = to.name
          const result = moveDirectoryToParent(item.id, to.parentId)
          if (!result.success) entry.name = from.name
          return result
        }
        if (
          splitLibraryName(from.name).extension.toLowerCase() !==
          splitLibraryName(to.name).extension.toLowerCase()
        )
          return { success: false, code: 'invalid_extension', error: '改名须保留原扩展名' }
        return moveAssetToDirectoryInLock(item.id, to.parentId, to.name)
      },
      signal,
    )
  }

  async function moveAssetToDirectoryInLock(
    assetId: string,
    targetDirectoryId: string,
    newName?: string,
  ): Promise<MoveMutationResult> {
    const asset = getDirectoryAsset(assetId)
    if (!asset) {
      return { success: false, error: '素材不存在', code: 'item_not_found' }
    }
    if (!directories.value.has(targetDirectoryId)) {
      return { success: false, error: '目标文件夹不存在', code: 'directory_not_found' }
    }

    const sourceDirectoryId = getAssetDirectoryId(assetId)
    if (!sourceDirectoryId) {
      return { success: false, error: '素材所属文件夹不存在', code: 'invalid_location' }
    }
    if (assetLocationIndex.value.getDirectoryId(assetId) !== sourceDirectoryId) {
      return { success: false, error: '素材目录索引未初始化', code: 'invalid_location' }
    }
    if (sourceDirectoryId === targetDirectoryId) {
      return { success: true }
    }
    const nameValidation = validateLibraryItemName(
      newName ?? asset.name,
      targetDirectoryId,
      asset.id,
    )
    if (!nameValidation.ok) {
      return { success: false, error: nameValidation.error, code: nameValidation.code }
    }

    const originalName = asset.name
    asset.name = nameValidation.normalizedName
    asset.parentDirectoryId = targetDirectoryId
    const persisted = await assetPersistenceService.saveMeta(asset).catch(() => false)
    if (getDirectoryAsset(assetId) !== asset || asset.parentDirectoryId !== targetDirectoryId) {
      return {
        success: false,
        error: '保存期间素材被删除或移动，无法恢复原位置',
        code: 'rollback_failed',
      }
    }

    const restore = async (): Promise<boolean> => {
      if (!directories.value.has(sourceDirectoryId)) return false
      asset.parentDirectoryId = sourceDirectoryId
      if (asset.name === nameValidation.normalizedName) asset.name = originalName
      const saved = await assetPersistenceService.saveMeta(asset).catch(() => false)
      return (
        saved &&
        getDirectoryAsset(assetId) === asset &&
        asset.parentDirectoryId === sourceDirectoryId &&
        directories.value.has(sourceDirectoryId)
      )
    }
    if (
      !persisted ||
      !directories.value.has(targetDirectoryId) ||
      asset.name !== nameValidation.normalizedName
    ) {
      const restored = await restore()
      return {
        success: false,
        error: restored ? '移动失败，已恢复原位置' : '移动失败且无法持久化原位置',
        code: !restored ? 'rollback_failed' : !persisted ? 'persistence_failed' : 'state_mismatch',
      }
    }

    try {
      assetLocationIndex.value.move(assetId, targetDirectoryId)
      notifyAssetLocationChanged()
      return { success: true }
    } catch (error) {
      const restored = await restore()
      let indexRestored = false
      try {
        assetLocationIndex.value.move(assetId, sourceDirectoryId)
        notifyAssetLocationChanged()
        indexRestored = true
      } catch {
        // 丢失的索引不能被当作成功回滚。
      }
      return {
        success: false,
        error: error instanceof Error ? error.message : '更新素材目录索引失败',
        code: restored && indexRestored ? 'persistence_failed' : 'rollback_failed',
      }
    }
  }

  function validateMoveItems(items: DisplayItem[], targetDirectoryId: string): MoveMutationResult {
    if (!directories.value.has(targetDirectoryId)) {
      return { success: false, error: '目标文件夹不存在', code: 'directory_not_found' }
    }

    const seenIds = new Set<string>()
    const selectedDirectoryIds = new Set(
      items.filter((item) => item.type === 'directory').map((item) => item.id),
    )
    const occupiedNames = new Set(getSiblingItemNames(targetDirectoryId))

    for (const item of items) {
      if (seenIds.has(item.id)) {
        return { success: false, error: '移动项目中存在重复项', code: 'duplicate_item' }
      }
      seenIds.add(item.id)

      const name =
        item.type === 'directory' ? getDirectory(item.id)?.name : getDirectoryAsset(item.id)?.name
      const sourceParentId =
        item.type === 'directory' ? getDirectory(item.id)?.parentId : getAssetDirectoryId(item.id)
      if (!name || !sourceParentId) {
        return {
          success: false,
          error: '移动项目不存在或所属文件夹无效',
          code: 'item_not_found',
        }
      }
      if (
        (item.type === 'directory' && !hasValidDirectoryChain(item.id)) ||
        (item.type === 'asset' && !hasValidDirectoryChain(sourceParentId))
      ) {
        return { success: false, error: '目录结构不完整', code: 'invalid_directory_structure' }
      }
      if (sourceParentId === targetDirectoryId) {
        return { success: false, error: '不能移动到当前文件夹', code: 'invalid_move' }
      }
      if (
        selectedDirectoryIds.has(sourceParentId) ||
        [...getDirectoryAncestorIds(sourceParentId)].some((id) => selectedDirectoryIds.has(id))
      ) {
        return { success: false, error: '不能同时移动文件夹及其内部项目', code: 'invalid_move' }
      }

      if (item.type === 'directory') {
        const directory = getDirectory(item.id)
        if (!directory || !directory.parentId) {
          return { success: false, error: '不能移动根目录', code: 'root_directory_protected' }
        }
        if (wouldNestEffect(item.id, targetDirectoryId))
          return { success: false, code: 'invalid_parent', error: '效果包不能嵌套' }
        if (isDescendantOf(targetDirectoryId, item.id)) {
          return { success: false, error: '不能将文件夹移动到自身或后代目录', code: 'invalid_move' }
        }
        if (!getDirectory(directory.parentId)?.childDirIds.includes(directory.id)) {
          return {
            success: false,
            error: '来源文件夹目录结构不完整',
            code: 'invalid_directory_structure',
          }
        }
      } else if (
        !getAssetIdsInDirectory(sourceParentId).includes(item.id) ||
        assetLocationIndex.value.getDirectoryId(item.id) !== sourceParentId
      ) {
        return { success: false, error: '来源素材的目录索引无效', code: 'invalid_location' }
      }

      if (
        !isValidLibraryDirectoryName(name) ||
        (getDirectory(targetDirectoryId)?.parentId === null &&
          getLibraryNameKey(name) === '__internal__')
      )
        return { success: false, error: '名称无效或已保留', code: 'invalid_name' }
      const nameKey = getLibraryNameKey(name)
      if ([...occupiedNames].some((occupiedName) => getLibraryNameKey(occupiedName) === nameKey)) {
        return {
          success: false,
          error: `目标目录下已存在同名项目“${name}”`,
          code: 'duplicate_name',
        }
      }
      occupiedNames.add(name)
    }

    return { success: true }
  }

  /**
   * 批量移动素材。整批进入工程素材库锁，内部复用无锁移动实现。
   */
  async function moveAssetsAtomically(
    moves: Array<{ assetId: string; targetDirectoryId: string }>,
  ): Promise<MoveMutationResult> {
    return withProjectLibraryLock(getLibraryLockScope(), () => moveAssetsAtomicallyInLock(moves))
  }

  // 目录与文件混合移动时，预检、执行和回滚共用一次工程锁。
  function withMoveLock(
    run: (move: typeof moveAssetsAtomicallyInLock) => Promise<void>,
    signal?: AbortSignal,
  ) {
    const context = assetPersistenceService.captureContext()
    return withProjectLibraryLock(
      context,
      () => {
        context.assertActive()
        return run(moveAssetsAtomicallyInLock)
      },
      signal,
    )
  }

  async function moveAssetsAtomicallyInLock(
    moves: Array<{ assetId: string; targetDirectoryId: string }>,
  ): Promise<MoveMutationResult> {
    const targetDirectoryIds = new Set(moves.map((move) => move.targetDirectoryId))
    if (targetDirectoryIds.size === 1) {
      const validation = validateMoveItems(
        moves.map((move) => ({ id: move.assetId, type: 'asset' as const })),
        moves[0]!.targetDirectoryId,
      )
      if (!validation.success) return validation
    } else {
      for (const move of moves) {
        const validation = validateMoveItems(
          [{ id: move.assetId, type: 'asset' }],
          move.targetDirectoryId,
        )
        if (!validation.success) return validation
      }
    }

    if (moves.length === 0) return { success: true }
    const uniqueAssetIds = new Set<string>()
    const originalDirectoryIds = new Map<string, string>()
    const originalAssets = new Map<string, NonNullable<ReturnType<typeof getDirectoryAsset>>>()
    const originalNames = new Map<string, string>()

    for (const move of moves) {
      if (uniqueAssetIds.has(move.assetId)) {
        return { success: false, error: '移动项目中存在重复素材', code: 'duplicate_item' }
      }
      uniqueAssetIds.add(move.assetId)

      if (!directories.value.has(move.targetDirectoryId)) {
        return { success: false, error: '目标文件夹不存在', code: 'directory_not_found' }
      }

      const sourceDirectoryId = getAssetDirectoryId(move.assetId)
      const asset = getDirectoryAsset(move.assetId)
      if (!asset) {
        return { success: false, error: '素材不存在', code: 'item_not_found' }
      }
      if (
        !sourceDirectoryId ||
        assetLocationIndex.value.getDirectoryId(move.assetId) !== sourceDirectoryId
      ) {
        return { success: false, error: '素材所属文件夹或索引无效', code: 'invalid_location' }
      }
      if (sourceDirectoryId === move.targetDirectoryId) {
        return { success: false, error: '不能移动到当前文件夹', code: 'invalid_move' }
      }
      originalDirectoryIds.set(move.assetId, sourceDirectoryId)
      originalAssets.set(move.assetId, asset)
      originalNames.set(move.assetId, asset.name)
    }

    const movedAssetIds: string[] = []
    for (const move of moves) {
      const unchanged = () =>
        moves.every((entry) => {
          const asset = getDirectoryAsset(entry.assetId)
          return (
            asset === originalAssets.get(entry.assetId) &&
            asset?.name === originalNames.get(entry.assetId) &&
            asset?.parentDirectoryId ===
              (movedAssetIds.includes(entry.assetId)
                ? entry.targetDirectoryId
                : originalDirectoryIds.get(entry.assetId))
          )
        })
      let result: MoveMutationResult = unchanged()
        ? await moveAssetToDirectoryInLock(move.assetId, move.targetDirectoryId)
        : { success: false, error: '保存期间批次项目状态发生变化', code: 'state_mismatch' }
      if (result.success) {
        movedAssetIds.push(move.assetId)
        if (unchanged()) continue
        result = { success: false, error: '保存期间批次项目状态发生变化', code: 'state_mismatch' }
      }

      const rollbackErrors: string[] = []
      for (const movedAssetId of [...movedAssetIds].reverse()) {
        const expectedTarget = moves.find(
          (entry) => entry.assetId === movedAssetId,
        )!.targetDirectoryId
        if (
          getDirectoryAsset(movedAssetId) !== originalAssets.get(movedAssetId) ||
          getAssetDirectoryId(movedAssetId) !== expectedTarget
        ) {
          rollbackErrors.push('素材被删除或移动：' + movedAssetId)
          continue
        }
        const rollbackResult = await moveAssetToDirectoryInLock(
          movedAssetId,
          originalDirectoryIds.get(movedAssetId)!,
        )
        if (!rollbackResult.success) {
          rollbackErrors.push(rollbackResult.error || movedAssetId)
        }
      }

      return {
        success: false,
        code: rollbackErrors.length > 0 ? 'rollback_failed' : result.code,
        error:
          rollbackErrors.length > 0
            ? `移动失败且回滚失败：${rollbackErrors.join('；')}`
            : result.error || '移动素材失败',
      }
    }

    return { success: true }
  }

  /**
   * 获取目录内容（返回 DisplayItem[]）
   */
  function getDirectoryContent(dirId: string): DisplayItem[] {
    const dir = directories.value.get(dirId)
    if (!dir) return []

    const items: DisplayItem[] = []

    // 添加子目录
    dir.childDirIds.forEach((childDirId) => {
      items.push({
        id: childDirId,
        type: 'directory',
      })
    })

    // 添加媒体项
    assetLocationIndex.value.getAssetIds(dirId).forEach((mediaId) => {
      items.push({
        id: mediaId,
        type: 'asset',
      })
    })

    return items
  }

  /**
   * 通过 parentId 链计算面包屑路径
   */
  function getBreadcrumb(dirId: string): VirtualDirectory[] {
    const breadcrumb: VirtualDirectory[] = []
    let currentId: string | null = dirId

    while (currentId) {
      const dir = directories.value.get(currentId)
      if (!dir) break

      breadcrumb.unshift(dir)
      currentId = dir.parentId
    }

    return breadcrumb
  }

  /**
   * 打开新标签页
   * @param dirId 目录ID
   * @param switchToNewTab 是否切换到新标签页，默认为 true
   */
  function openTab(dirId: string, switchToNewTab: boolean = false): DisplayTab {
    const newTab: DisplayTab = {
      id: generateTabId(),
      dirId,
    }

    openTabs.value.push(newTab)

    // 如果这是第一个标签页，或者明确要求切换，设置为活动标签页
    if (openTabs.value.length === 1 || switchToNewTab) {
      activeTabId.value = newTab.id
    }

    return newTab
  }

  /**
   * 关闭标签页
   */
  function closeTab(tabId: string): boolean {
    const tabIndex = openTabs.value.findIndex((tab) => tab.id === tabId)
    if (tabIndex === -1) return false

    // 如果只有一个标签页，不允许关闭
    if (openTabs.value.length === 1) {
      return false
    }

    // 如果关闭的是当前活动标签页，需要切换到其他标签页
    if (activeTabId.value === tabId) {
      // 优先切换到下一个标签页，如果没有则切换到上一个
      const nextTab = openTabs.value[tabIndex + 1] || openTabs.value[tabIndex - 1]
      if (nextTab) {
        activeTabId.value = nextTab.id
      }
    }

    openTabs.value.splice(tabIndex, 1)
    return true
  }

  /**
   * 启动目录中 pending 状态的资产
   * 仅处理当前目录中的资产项。
   */
  function startPendingAssetsInDirectory(dirId: string): void {
    const dir = directories.value.get(dirId)
    if (!dir) return

    let startedCount = 0

    const startAssetIfNeeded = (assetId: string) => {
      const mediaItem = assetModule.getAsset(assetId)
      if (isMediaAsset(mediaItem) && mediaItem.mediaStatus === 'pending') {
        if (ensureMediaReadyForLazyLoad) {
          void ensureMediaReadyForLazyLoad(mediaItem.id).catch((error) => {
            console.error(`❌ [DirectoryModule] 懒加载媒体失败，已跳过: ${mediaItem.name}`, error)
          })
        } else {
          console.warn(
            `⚠️ [DirectoryModule] ensureMediaReady 未初始化，跳过懒加载媒体: ${mediaItem.name}`,
          )
        }
        startedCount++
        return
      }
    }

    // 处理当前目录的资产项
    getAssetIdsInDirectory(dirId).forEach(startAssetIfNeeded)

    if (startedCount > 0) {
      console.log(`🚀 [DirectoryModule] 启动了 ${startedCount} 个延迟加载的资产`)
    }
  }

  /**
   * 在当前标签页导航到指定目录（修改 activeTab.dirId）
   */
  function navigateToDir(dirId: string): boolean {
    if (!activeTab.value) return false

    const targetDir = directories.value.get(dirId)
    if (!targetDir) return false

    activeTab.value.dirId = dirId

    // 启动该目录中 pending 状态的资产
    startPendingAssetsInDirectory(dirId)

    return true
  }

  /**
   * 切换到指定标签页
   */
  function switchTab(tabId: string): boolean {
    const tab = openTabs.value.find((t) => t.id === tabId)
    if (!tab) return false

    activeTabId.value = tabId

    // 启动目标目录中 pending 状态的资产
    startPendingAssetsInDirectory(tab.dirId)

    return true
  }

  /**
   * 初始化根目录
   */
  function initializeRootDirectory(): VirtualDirectory {
    // 检查是否已存在根目录
    const existingRoot = Array.from(directories.value.values()).find((dir) => dir.parentId === null)
    if (existingRoot) {
      return existingRoot
    }

    // 创建根目录
    const rootDir = createDirectoryRecord('root', null)

    // 打开根目录标签页
    openTab(rootDir.id)

    return rootDir
  }

  /**
   * 获取所有目录（用于调试和管理）
   */
  function getAllDirectories(): VirtualDirectory[] {
    return Array.from(directories.value.values())
  }

  /**
   * 重置目录状态
   */
  function resetDirectories(): void {
    directories.value.clear()
    assetLocationIndex.value.clear()
    notifyAssetLocationChanged()
    openTabs.value.length = 0
    activeTabId.value = ''
  }

  /**
   * 获取目录统计信息
   */
  function getDirectorySummary() {
    return {
      totalDirectories: directories.value.size,
      openTabsCount: openTabs.value.length,
      activeTabId: activeTabId.value,
      currentDirId: currentDir.value?.id || null,
      currentDirName: currentDir.value?.name || null,
    }
  }

  // ==================== 剪贴板方法 ====================

  /**
   * 检查目录A是否是目录B的子孙目录
   */
  function isDescendantOf(dirA: string, dirB: string): boolean {
    let current = getDirectory(dirA)
    const visited = new Set<string>()
    while (current) {
      if (visited.has(current.id)) return true
      visited.add(current.id)
      if (current.parentId === dirB) return true
      if (!current.parentId) break
      current = getDirectory(current.parentId)
      if (!current) return true
    }
    return false
  }

  // ==================== 拖拽专用方法 ====================

  function wouldNestEffect(source: string, target: string) {
    if (
      ![target, ...getDirectoryAncestorIds(target)].some(
        (id) => getDirectory(id)?.type === 'custom-effect',
      )
    )
      return false
    return [...directories.value.values()].some(
      (dir) =>
        dir.type === 'custom-effect' && (dir.id === source || isDescendantOf(dir.id, source)),
    )
  }

  /**
   * 检查是否可以将文件夹拖拽到目标文件夹
   * @param sourceFolderId 源文件夹ID
   * @param targetFolderId 目标文件夹ID
   * @returns 是否可以拖拽
   */
  function canDragToFolder(sourceFolderId: string, targetFolderId: string): boolean {
    // 不能拖拽到自己
    if (sourceFolderId === targetFolderId) {
      return false
    }

    // 不能拖拽到子文件夹（防止循环引用）
    if (
      wouldNestEffect(sourceFolderId, targetFolderId) ||
      isDescendantOf(targetFolderId, sourceFolderId)
    ) {
      return false
    }

    return true
  }

  /**
   * 拖拽移动媒体项到目标文件夹
   * @param assetIds 资产ID列表
   * @param sourceFolderId 源文件夹ID（可能为null）
   * @param targetFolderId 目标文件夹ID
   */
  async function dragMoveMediaItems(
    assetIds: string[],
    _sourceFolderId: string | null,
    targetFolderId: string,
  ): Promise<void> {
    const result = await moveAssetsAtomically(
      assetIds.map((assetId) => ({ assetId, targetDirectoryId: targetFolderId })),
    )
    if (!result.success) {
      throw new Error(result.error)
    }

    console.log(`✅ 拖拽移动 ${assetIds.length} 个资产到文件夹 ${targetFolderId}`)
  }

  /**
   * 移动文件夹到新父目录，可指定在目标目录中的插入位置用于撤销恢复。
   */
  function moveDirectoryToParent(
    folderId: string,
    targetFolderId: string,
    targetIndex?: number,
  ): MoveMutationResult {
    const folder = getDirectory(folderId)
    if (!folder) {
      return { success: false, error: '源文件夹不存在', code: 'item_not_found' }
    }
    if (folder.parentId === null) {
      return { success: false, error: '不能移动根目录', code: 'root_directory_protected' }
    }
    if (folder.parentId === targetFolderId) {
      return { success: false, error: '不能移动到当前父文件夹', code: 'invalid_move' }
    }
    if (!canDragToFolder(folderId, targetFolderId)) {
      return { success: false, error: '不能将文件夹移动到此位置', code: 'invalid_move' }
    }

    const sourceParent = getDirectory(folder.parentId)
    const targetParent = getDirectory(targetFolderId)
    if (!sourceParent || !targetParent) {
      return { success: false, error: '源文件夹或目标文件夹不存在', code: 'directory_not_found' }
    }

    const validation = validateDirectoryName(folder.name, targetFolderId, folderId)
    if (!validation.ok) {
      return { success: false, error: validation.error, code: validation.code }
    }

    const sourceIndex = sourceParent.childDirIds.indexOf(folderId)
    if (sourceIndex < 0) {
      return {
        success: false,
        error: '源文件夹目录结构不完整',
        code: 'invalid_directory_structure',
      }
    }

    sourceParent.childDirIds.splice(sourceIndex, 1)
    folder.parentId = targetFolderId
    insertDirectoryIntoParent(targetFolderId, folderId, targetIndex)
    return { success: true }
  }

  /**
   * 拖拽移动文件夹到目标文件夹
   * @param folderId 要移动的文件夹ID
   * @param targetFolderId 目标父文件夹ID
   */
  async function dragMoveFolder(folderId: string, targetFolderId: string): Promise<void> {
    const result = moveDirectoryToParent(folderId, targetFolderId)
    if (!result.success) {
      throw new Error(result.error)
    }

    console.log(`✅ 拖拽移动文件夹 ${folderId} 到 ${targetFolderId}`)
  }

  /**
   * 剪切项目。素材库仅支持剪切粘贴移动，不支持复制。
   */
  function cut(items: DisplayItem[]): void {
    if (items.length === 0) return

    // 构建剪贴板项目
    const clipboardItems: ClipboardItem[] = items.map((item) => ({
      id: item.id,
      type: item.type,
    }))

    // 更新剪贴板状态
    clipboardState.value = {
      items: clipboardItems,
      sourceDirId: currentDir.value?.id || null,
      timestamp: Date.now(),
    }

    console.log(`✂️ 剪切 ${items.length} 个项目`)
  }

  /**
   * 检查是否可以粘贴到目标目录
   * ❌ 不能粘贴到来源目录
   * ❌ 不能粘贴目录到自己
   * ❌ 不能粘贴目录到子目录（防止循环引用）
   * ✅ 可以粘贴到其他任何目录
   */
  function canPaste(targetDirId: string): boolean {
    // 剪贴板为空
    if (clipboardState.value.items.length === 0) return false

    // 不能粘贴到来源目录
    if (clipboardState.value.sourceDirId === targetDirId) {
      return false
    }

    // 检查是否粘贴到自己或子目录（防止循环）
    for (const item of clipboardState.value.items) {
      if (item.type === 'directory') {
        if (item.id === targetDirId) {
          return false // 不能粘贴到自己
        }
        if (isDescendantOf(targetDirId, item.id)) {
          return false // 不能粘贴到子目录
        }
      }
    }

    return true
  }

  /**
   * 移动项目（剪切操作）
   */
  async function moveItem(item: ClipboardItem, targetDirId: string): Promise<void> {
    if (item.type === 'directory') {
      const result = moveDirectoryToParent(item.id, targetDirId)
      if (!result.success) throw new Error(result.error)
      return
    }

    const result = await moveAssetToDirectory(item.id, targetDirId)
    if (!result.success) {
      throw new Error(result.error)
    }
  }

  /**
   * 粘贴到目标目录
   */
  async function paste(targetDirId: string): Promise<PasteResult> {
    if (!canPaste(targetDirId)) {
      return {
        success: false,
        successCount: 0,
        failedCount: 0,
        errors: [
          {
            itemId: '',
            error: '无法粘贴到此位置',
          },
        ],
      }
    }

    const result: PasteResult = {
      success: true,
      successCount: 0,
      failedCount: 0,
      errors: [],
    }

    // 获取目标目录
    const targetDir = getDirectory(targetDirId)
    if (!targetDir) {
      result.success = false
      result.errors.push({
        itemId: targetDirId,
        error: '目标目录不存在',
      })
      return result
    }
    const validation = validateMoveItems(clipboardState.value.items, targetDirId)
    if (!validation.success) {
      result.success = false
      result.failedCount = clipboardState.value.items.length
      result.errors.push({ itemId: '', error: validation.error || '无法粘贴到此位置' })
      return result
    }

    // 处理每个剪贴板项目
    for (const clipItem of clipboardState.value.items) {
      try {
        await moveItem(clipItem, targetDirId)

        result.successCount++
      } catch (error) {
        result.failedCount++
        result.errors.push({
          itemId: clipItem.id,
          error: error instanceof Error ? error.message : '未知错误',
        })
      }
    }

    // 移动完成后清空剪贴板
    clearClipboard()

    result.success = result.failedCount === 0

    console.log(`📌 粘贴完成: 成功 ${result.successCount}, 失败 ${result.failedCount}`)
    return result
  }

  /**
   * 清空剪贴板
   */
  function clearClipboard(): void {
    clipboardState.value = {
      items: [],
      sourceDirId: null,
      timestamp: 0,
    }
  }

  /**
   * 设置视图模式
   */
  function setViewMode(mode: ViewMode): void {
    viewMode.value = mode
  }

  /**
   * 设置排序方式
   */
  function setSortBy(newSortBy: SortBy): void {
    if (sortBy.value === newSortBy) {
      // 如果点击相同的排序方式，切换升序/降序
      sortOrder.value = sortOrder.value === 'asc' ? 'desc' : 'asc'
    } else {
      // 如果是新的排序方式，默认升序
      sortBy.value = newSortBy
      sortOrder.value = 'asc'
    }
  }

  /**
   * 设置排序顺序
   */
  function setSortOrder(order: SortOrder): void {
    sortOrder.value = order
  }

  /**
   * 从项目设置恢复目录状态
   * @param directoryConfig 目录配置数据，如果为 null 则初始化默认目录
   */
  function restoreFromProjectSettings(directoryConfig: UnifiedDirectoryConfig | null): void {
    try {
      // 如果配置为 null，初始化默认目录
      if (!directoryConfig) {
        console.log(`📄 目录配置不存在，初始化默认目录`)
        resetDirectories()
        initializeRootDirectory()
        return
      }

      console.log(`📂 从配置恢复目录状态`)

      // 清空现有状态
      resetDirectories()

      // 恢复目录列表
      const dirMap = new Map<string, VirtualDirectory>()
      directoryConfig.directories.forEach((dir) => {
        dirMap.set(dir.id, dir)
      })
      directories.value = dirMap

      // 恢复标签页状态
      openTabs.value = directoryConfig.openTabs || []
      activeTabId.value = directoryConfig.activeTabId || ''

      // 恢复视图和排序设置
      if (directoryConfig.viewMode) {
        viewMode.value = directoryConfig.viewMode
      }
      if (directoryConfig.sortBy) {
        sortBy.value = directoryConfig.sortBy
      }
      if (directoryConfig.sortOrder) {
        sortOrder.value = directoryConfig.sortOrder
      }

      console.log(
        `✅ 目录状态恢复成功: ${directories.value.size} 个目录, ${openTabs.value.length} 个标签页`,
      )
    } catch (error) {
      console.error(`❌ 恢复目录状态失败`, error)
      // 恢复失败时初始化默认状态
      resetDirectories()
      initializeRootDirectory()
    }
  }

  /**
   * 删除文件夹及其子树中的媒体。
   * 先完整删除媒体（包含关联时间线片段），全部成功后才改变目录树。
   */
  async function deleteDirectory(
    dirId: string,
    guard?: CommitGuard,
  ): Promise<{
    success: boolean
    deletedMediaIds: string[]
    error?: string
  }> {
    const dir = directories.value.get(dirId)
    if (!dir) {
      return { success: false, deletedMediaIds: [], error: '文件夹不存在' }
    }

    // 不允许删除根目录
    if (dir.parentId === null) {
      return { success: false, deletedMediaIds: [], error: '不能删除根目录' }
    }

    const deletedMediaIds: string[] = []

    try {
      // 步骤1: 收集所有需要删除的子文件夹。
      const dirsToDelete: string[] = [dirId]
      const allMediaIds = new Set<string>()

      let index = 0
      while (index < dirsToDelete.length) {
        const currentDirId = dirsToDelete[index]
        const currentDir = directories.value.get(currentDirId)

        if (currentDir) {
          // 收集子文件夹
          dirsToDelete.push(...currentDir.childDirIds)

          getAssetIdsInDirectory(currentDirId).forEach((mediaId) => allMediaIds.add(mediaId))
        }

        index++
      }

      console.log(`📊 [deleteDirectory] 收集完成:`, {
        totalDirs: dirsToDelete.length,
        totalMedia: allMediaIds.size,
        dirs: dirsToDelete,
        media: Array.from(allMediaIds),
      })

      // 步骤2: 先删除所有素材及其关联时间线片段。任一失败时保留目录树，
      // 未删除的素材和目录可供用户重试。
      const targets = new Map([...allMediaIds].map((id) => [id, getDirectoryAsset(id)]))
      const directoriesBefore = dirsToDelete.map((id) => directories.value.get(id))
      const check = () => {
        guard?.signal?.throwIfAborted()
        guard?.beforeCommit?.()
        if (directories.value.get(dirId) !== dir) throw new Error('删除目录已变化')
      }
      for (const mediaId of allMediaIds) {
        check()
        if (getDirectoryAsset(mediaId) !== targets.get(mediaId)) throw new Error('删除目标已变化')
        const mediaDirectoryId = getAssetDirectoryId(mediaId)
        if (!mediaDirectoryId || !dirsToDelete.includes(mediaDirectoryId)) {
          throw new Error(`素材 ${mediaId} 的所属文件夹无效`)
        }

        const result = await deleteAssetItem(mediaId, mediaDirectoryId, {
          ...guard,
          beforeCommit: () => {
            check()
            if (getAssetDirectoryId(mediaId) !== mediaDirectoryId) throw new Error('素材目录已变化')
          },
        })
        if (!result.success) {
          throw new Error(result.error || `删除素材 ${mediaId} 失败`)
        }
        deletedMediaIds.push(mediaId)
      }

      check()
      if (
        dirsToDelete.some((id, i) => {
          const current = directories.value.get(id)
          return (
            !current ||
            current !== directoriesBefore[i] ||
            current.childDirIds.some((child) => !dirsToDelete.includes(child)) ||
            getAssetIdsInDirectory(id).length
          )
        })
      )
        throw new Error('目录内容已变化')
      // 步骤3: 所有素材成功删除后，再从父文件夹中移除根文件夹。
      if (dir.parentId) {
        const parentDir = directories.value.get(dir.parentId)
        if (parentDir) {
          const index = parentDir.childDirIds.indexOf(dirId)
          if (index > -1) {
            parentDir.childDirIds.splice(index, 1)
          }
        }
      }

      // 步骤4: 关闭显示被删除文件夹的标签页。
      const tabsToClose: string[] = []
      for (const tab of openTabs.value) {
        if (dirsToDelete.includes(tab.dirId)) {
          tabsToClose.push(tab.id)
        }
      }

      // 关闭所有相关标签页
      for (const tabId of tabsToClose) {
        if (openTabs.value.length === 1) {
          const remainingTab = openTabs.value.find((tab) => tab.id === tabId)
          if (remainingTab && dir.parentId) {
            remainingTab.dirId = dir.parentId
            activeTabId.value = remainingTab.id
          }
        } else {
          closeTab(tabId)
        }
      }

      console.log(`🗂️ [deleteDirectory] 关闭了 ${tabsToClose.length} 个标签页`)

      // 步骤5: 删除所有收集到的文件夹（从子到父的顺序）。
      for (let i = dirsToDelete.length - 1; i >= 0; i--) {
        directories.value.delete(dirsToDelete[i])
      }

      for (const listener of directoryDeletedListeners) {
        try {
          listener([...dirsToDelete])
        } catch (error) {
          console.warn('目录删除监听器执行失败', error)
        }
      }

      console.log(`✅ [deleteDirectory] 文件夹删除成功: ${dir.name}`, {
        deletedDirCount: dirsToDelete.length,
        deletedMediaCount: deletedMediaIds.length,
        deletedMediaIds,
      })

      return { success: true, deletedMediaIds }
    } catch (error) {
      guard?.signal?.throwIfAborted()
      console.error(`❌ [deleteDirectory] 删除文件夹失败: ${dir.name}`, error)
      return {
        success: false,
        deletedMediaIds,
        error: error instanceof Error ? error.message : '未知错误',
      }
    }
  }

  /**
   * 删除媒体项及其关联时间线片段。
   * 单归属模型下，素材只要从所属目录删除，就必须从项目中删除。
   */
  async function deleteAssetItem(
    mediaId: string,
    dirId: string,
    guard?: CommitGuard,
  ): Promise<{
    success: boolean
    deletedFile: boolean
    error?: string
  }> {
    if (!directories.value.has(dirId)) {
      return { success: false, deletedFile: false, error: '目录不存在' }
    }

    const mediaItem = getDirectoryAsset(mediaId)

    try {
      if (!mediaItem) {
        return { success: false, deletedFile: false, error: '素材不存在' }
      }

      if (
        mediaItem.parentDirectoryId !== dirId ||
        assetLocationIndex.value.getDirectoryId(mediaId) !== dirId
      ) {
        return { success: false, deletedFile: false, error: '资产不在该目录中' }
      }

      // removeAsset 会删除关联时间线片段、媒体文件和 Meta 文件。
      try {
        await assetModule.removeAsset(mediaId, guard)
      } catch (error) {
        return {
          success: false,
          deletedFile: false,
          error: error instanceof Error ? error.message : '删除素材文件失败',
        }
      }

      if (getDirectoryAsset(mediaId)) throw new Error('素材已被替换')
      assetLocationIndex.value.remove(mediaId)
      notifyAssetLocationChanged()

      console.log(`✅ [deleteAssetItem] 资产删除成功: ${mediaItem.name}`)

      return { success: true, deletedFile: true }
    } catch (error) {
      console.error(`❌ [deleteAssetItem] 删除资产失败: ${mediaItem?.name || mediaId}`, error)
      return {
        success: false,
        deletedFile: false,
        error: error instanceof Error ? error.message : '未知错误',
      }
    }
  }

  async function deleteMediaItem(mediaId: string, dirId: string) {
    return deleteAssetItem(mediaId, dirId)
  }

  /** 通过统一资产集合查询目录归属。 */
  function getDirectoryAsset(assetId: string): UnifiedLibraryAssetData | undefined {
    return assetModule.getAsset(assetId)
  }

  assetModule.configurePersistenceLibrary({
    getAsset: assetModule.getAsset,
    hasDirectory: (directoryId) => Boolean(directories.value.get(directoryId)),
    getSiblingItemNames,
    validateLibraryItemName,
    addAsset: assetModule.addAsset,
    removeAssetInLock: assetModule.removeAssetInLock,
  })

  // 目录索引跟随统一资产生命周期同步，所有删除入口共享同一套清理流程。
  assetModule.registerAssetLifecycleListener({
    onAssetAdded: (asset) => {
      const result = registerAssetLocation(asset.id)
      if (!result.success) {
        console.warn(`⚠️ [DirectoryModule] 素材目录归属无效: ${asset.name} (${result.error})`)
      }
    },
    onAssetRemoved: (asset) => {
      assetLocationIndex.value.remove(asset.id)
      notifyAssetLocationChanged()
    },
  })

  // ==================== 返回接口 ====================

  return {
    // 状态
    directories,
    openTabs,
    activeTabId,

    // 计算属性
    activeTab,
    currentDir,

    // 核心方法
    createDirectory,
    renameDirectory,
    getDirectory,
    getSiblingItemNames,
    validateLibraryItemName,
    validateMoveItems,
    setMediaReadyEnsurer,
    registerAssetLocation,
    registerDirectoryDeletedListener,
    relocateItem,
    moveAssetToDirectory,
    moveAssetsAtomically,
    withMoveLock,
    getAssetDirectoryId,
    getAssetIdsInDirectory,
    isDirectoryEmpty,
    getDirectoryChildIndex,
    restoreDirectory,
    removeEmptyDirectory,
    getDirectoryContent,
    getBreadcrumb,
    openTab,
    closeTab,
    navigateToDir,
    switchTab,
    deleteDirectory, // 🆕 新增删除文件夹方法
    deleteAssetItem,
    deleteMediaItem, // 🆕 新增删除媒体项方法

    // 初始化和管理方法
    initializeRootDirectory,
    getAllDirectories,
    resetDirectories,
    getDirectorySummary,
    restoreFromProjectSettings,

    // 剪贴板操作
    clipboardState,
    cut,
    paste,
    canPaste,
    clearClipboard,

    // 拖拽专用方法
    canDragToFolder,
    dragMoveMediaItems,
    dragMoveFolder,
    moveDirectoryToParent,
    isDescendantOf,

    // 视图和排序状态
    viewMode,
    sortBy,
    sortOrder,
    setViewMode,
    setSortBy,
    setSortOrder,
  }
}

/**
 * 重新导出所有类型
 */
export type {
  VirtualDirectory,
  DisplayTab,
  DisplayItem,
  DirectoryNavigationState,
  ClipboardState,
  ClipboardItem,
  PasteResult,
  PasteError,
  ViewMode,
  SortBy,
  SortOrder,
  UnifiedDirectoryConfig,
  DirectoryCreateOptions,
  DirectoryType,
} from '@/core/directory/types'

/**
 * 导出模块类型
 */
export type UnifiedDirectoryModule = ReturnType<typeof createUnifiedDirectoryModule>
