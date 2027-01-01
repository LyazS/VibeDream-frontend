import { ref, type Ref } from 'vue'
import { enabledApiCapabilities } from '@/config/apiCapabilities'
import type { ModuleRegistry } from './ModuleRegistry'

export type LibrarySectionKey = 'media'

export interface LibraryRevealRequest {
  assetId: string
  requestId: number
}

export function createUnifiedUIModule(_registry: ModuleRegistry): {
  isChatPanelVisible: Ref<boolean>
  librarySection: Ref<LibrarySectionKey>
  libraryRevealRequest: Ref<LibraryRevealRequest | null>
  setChatPanelVisible: (visible: boolean) => void
  setLibrarySection: (section: LibrarySectionKey) => void
  requestLibraryAssetReveal: (assetId: string) => void
} {
  const showAgent = enabledApiCapabilities.has('agent')
  const isChatPanelVisible = ref(showAgent)
  const librarySection = ref<LibrarySectionKey>('media')
  const libraryRevealRequest = ref<LibraryRevealRequest | null>(null)
  let libraryRevealRequestId = 0

  function setChatPanelVisible(visible: boolean): void {
    isChatPanelVisible.value = showAgent && visible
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
    librarySection,
    libraryRevealRequest,
    setChatPanelVisible,
    setLibrarySection,
    requestLibraryAssetReveal,
  }
}

export type UnifiedUIModule = ReturnType<typeof createUnifiedUIModule>
