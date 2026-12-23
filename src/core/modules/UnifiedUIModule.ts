import { ref, type Ref } from 'vue'
import type { ModuleRegistry } from './ModuleRegistry'

export type LibrarySectionKey = 'media'
export type AIPanelTabKey = 'agent' | 'media-search-test'

export interface LibraryRevealRequest {
  assetId: string
  requestId: number
}

export function createUnifiedUIModule(_registry: ModuleRegistry): {
  isChatPanelVisible: Ref<boolean>
  aiPanelActiveTab: Ref<AIPanelTabKey>
  librarySection: Ref<LibrarySectionKey>
  libraryRevealRequest: Ref<LibraryRevealRequest | null>
  setChatPanelVisible: (visible: boolean) => void
  setLibrarySection: (section: LibrarySectionKey) => void
  requestLibraryAssetReveal: (assetId: string) => void
} {
  const isChatPanelVisible = ref(true)
  const aiPanelActiveTab = ref<AIPanelTabKey>('agent')
  const librarySection = ref<LibrarySectionKey>('media')
  const libraryRevealRequest = ref<LibraryRevealRequest | null>(null)
  let libraryRevealRequestId = 0

  function setChatPanelVisible(visible: boolean): void {
    isChatPanelVisible.value = visible
  }

  function setLibrarySection(section: LibrarySectionKey): void {
    librarySection.value = section
  }

  function requestLibraryAssetReveal(assetId: string): void {
    libraryRevealRequest.value = {
      assetId,
      requestId: ++libraryRevealRequestId,
    }
  }

  return {
    isChatPanelVisible,
    aiPanelActiveTab,
    librarySection,
    libraryRevealRequest,
    setChatPanelVisible,
    setLibrarySection,
    requestLibraryAssetReveal,
  }
}

export type UnifiedUIModule = ReturnType<typeof createUnifiedUIModule>
