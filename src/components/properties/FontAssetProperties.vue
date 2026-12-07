<template>
  <div class="font-asset-properties">
    <div class="properties-section">
      <div class="info-row">
        <span class="info-label">{{ t('properties.mediaItem.name') }}</span>
        <span class="info-value">{{ asset.name }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('properties.mediaItem.type') }}</span>
        <span class="info-value">{{ asset.format }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">Family</span>
        <span class="info-value">{{ asset.metadata?.fontFamily || '—' }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">Subfamily</span>
        <span class="info-value">{{ asset.metadata?.subfamily || '—' }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">Weight</span>
        <span class="info-value">{{ asset.metadata?.weight ?? '—' }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('media.textFile.size') }}</span>
        <span class="info-value">{{ sizeLabel }}</span>
      </div>
    </div>

    <div class="properties-section">
      <h3 class="section-title">{{ t('media.textFile.contentPreview') }}</h3>
      <div class="font-preview" :style="previewStyle">
        <span v-if="previewReady">Aa 字体预览 0123</span>
        <span v-else>{{ loadError || t('media.textFile.loading') }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppI18n } from '@/core/composables/useI18n'
import { assetPersistenceService } from '@/core/asset/persistence'
import { formatTextByteSize } from '@/core/text-assets/textFileDefinitions'
import { toContentBlob } from '@/core/asset/content'
import type { FontLibraryAssetData } from '@/core/font-assets/factory'

interface Props {
  asset: FontLibraryAssetData
}

const props = defineProps<Props>()
const { t } = useAppI18n()
const previewReady = ref(false)
const loadError = ref('')
/** 当前生效的预览字体族：每次加载唯一，避免复用同一 family 时命中上一个资产的字形缓存。 */
const previewFamily = ref('')

let objectUrl: string | null = null
let fontFace: FontFace | null = null
let loadToken = 0
let disposed = false

const sizeLabel = computed(() => formatTextByteSize(props.asset.content.byteLength))
const previewStyle = computed(() => ({
  fontFamily:
    previewReady.value && previewFamily.value ? `'${previewFamily.value}', sans-serif` : 'inherit',
}))

/** 释放预览占用的 FontFace 与 ObjectURL；重复调用安全。 */
function releasePreview(): void {
  previewReady.value = false
  previewFamily.value = ''
  if (fontFace) {
    document.fonts.delete(fontFace)
    fontFace = null
  }
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl)
    objectUrl = null
  }
}

/**
 * 读取正文并注册预览字体。组件卸载或切换资产后返回的异步结果直接丢弃，
 * 不会在已卸载组件上留下未释放的 ObjectURL / FontFace。
 */
async function loadPreview(asset: FontLibraryAssetData): Promise<void> {
  const token = ++loadToken
  releasePreview()
  loadError.value = ''
  const family = `asset-preview-${asset.id}-${token}`
  let pendingUrl: string | null = null

  try {
    const { content } = await assetPersistenceService.readContent(asset)
    if (token !== loadToken || disposed) return
    if (content.kind !== 'binary') throw new Error('字体正文不是二进制')
    pendingUrl = URL.createObjectURL(toContentBlob(content.value))
    const face = new FontFace(family, `url(${pendingUrl})`, {
      weight: String(asset.metadata?.weight ?? 'normal'),
      style: asset.metadata?.style ?? 'normal',
    })
    await face.load()
    if (token !== loadToken || disposed) return
    objectUrl = pendingUrl
    pendingUrl = null
    fontFace = face
    document.fonts.add(face)
    previewFamily.value = family
    previewReady.value = true
  } catch (error) {
    if (token !== loadToken || disposed) return
    loadError.value = error instanceof Error ? error.message : '字体预览失败'
  } finally {
    if (pendingUrl) URL.revokeObjectURL(pendingUrl)
  }
}

onMounted(() => {
  void loadPreview(props.asset)
})

// 属性面板复用同一个组件实例切换资产时，预览必须跟着换而不是停留在上一个字体。
watch(
  () => props.asset.id,
  () => {
    void loadPreview(props.asset)
  },
)

onBeforeUnmount(() => {
  disposed = true
  loadToken++
  releasePreview()
})
</script>

<style scoped>
.font-asset-properties {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
  padding: var(--spacing-md) var(--spacing-lg) var(--spacing-lg);
}

.properties-section {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-xs);
}

.info-row {
  display: flex;
  justify-content: space-between;
  gap: var(--spacing-md);
  font-size: var(--font-size-sm);
}

.info-label {
  color: var(--color-text-secondary);
}

.info-value {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-primary);
}

.section-title {
  margin: 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.font-preview {
  min-height: 110px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--spacing-md);
  border: 1px solid var(--color-border-primary);
  border-radius: var(--border-radius-small);
  background-color: var(--color-bg-quaternary);
  color: var(--color-text-primary);
  font-size: 28px;
  overflow: hidden;
}
</style>
