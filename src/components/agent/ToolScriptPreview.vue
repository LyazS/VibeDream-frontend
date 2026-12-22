<template>
  <pre><code class="hljs language-javascript" v-html="highlighted"></code></pre>
</template>

<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import 'highlight.js/styles/github-dark.css'

const props = defineProps<{ source: string; format: boolean }>()
if (!hljs.getLanguage('javascript')) hljs.registerLanguage('javascript', javascript)

const formatted = ref<string>()
const highlighted = computed(
  () => hljs.highlight(formatted.value ?? props.source, { language: 'javascript' }).value,
)

// 仅在展开成功的调用后加载格式化器。失败脚本保留原始换行，便于按报错行号定位。
watchEffect(async (onCleanup) => {
  formatted.value = undefined
  const { source, format } = props
  if (!format || !source) return

  let stale = false
  onCleanup(() => {
    stale = true
  })
  try {
    const [prettier, babel, estree] = await Promise.all([
      import('prettier/standalone'),
      import('prettier/plugins/babel'),
      import('prettier/plugins/estree'),
    ])
    if (stale) return
    const code = await prettier.format(source, {
      parser: 'babel',
      plugins: [babel, estree.default],
      printWidth: 40,
      semi: false,
      singleQuote: true,
    })
    if (!stale) formatted.value = code.trimEnd()
  } catch {
    // 加载失败或遇到不支持的语法时，继续显示高亮的原文。
  }
})
</script>

<style scoped>
pre code.hljs {
  max-height: min(44vh, 360px);
  overflow: auto;
  padding: 0;
  background: transparent;
  font: inherit;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: normal;
  overflow-wrap: anywhere;
  tab-size: 2;
  user-select: text;
}
</style>
