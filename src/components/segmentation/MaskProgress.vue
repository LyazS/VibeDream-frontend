<template>
  <section class="mask-progress" :aria-label="title">
    <header>
      <strong>{{ title }}</strong>
      <span v-if="total">{{ Math.floor((generated * 100) / total) }}%</span>
    </header>
    <progress v-if="total" max="1" :value="generated / total" :aria-label="t('flow.generate')" />
    <div v-if="total" class="summary">
      <span>{{ t('flow.generated', { done: generated, total }) }}</span>
      <span>{{ time(index) }}</span>
    </div>
    <div v-if="inference" class="model">
      {{ model }}<span v-if="backend"> · {{ backend }}</span>
    </div>
    <ol>
      <li
        v-for="step in steps"
        :key="step.id"
        :data-step="step.id"
        :class="[step.state, { sub: step.sub }]"
      >
        <component
          v-if="step.state === 'done'"
          :is="IconComponents.CHECK"
          class="check"
          size="15px"
          aria-hidden="true"
        />
        <component
          v-else-if="step.state === 'active' && !step.sub"
          :is="IconComponents.LOADING"
          class="spinner"
          size="15px"
          aria-hidden="true"
        />
        <span v-else class="waiting" aria-hidden="true" />
        <span>{{ step.label }}</span>
        <span v-if="step.detail" class="detail">{{ step.detail }}</span>
      </li>
    </ol>
    <p v-if="flow.fallback" class="notice">{{ t('flow.fallback') }}</p>
    <p v-if="stopping" role="status">{{ t('flow.stopping') }}</p>
    <slot />
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { IconComponents } from '@/constants/iconComponents'
import type { MaskWorkflow } from './maskEditorTypes'
import type { MaskDirection, MaskPass } from '@/core/segmentation/direction'
import { framesToTimecodeCompact as time } from '@/core/utils/timeUtils'
import { useMaskText } from './text'

const props = defineProps<{
  action: string
  object: boolean
  model: string
  backend: string
  flow: MaskWorkflow
  video: boolean
  index: number
  stopping: boolean
}>()
const t = useMaskText()
const inference = computed(() => props.action === 'run' || props.action === 'preview')
const generated = computed(() => props.flow.generated)
const total = computed(() =>
  props.action === 'run' ? props.flow.passes.reduce((n, p) => n + p.end - p.start, 0) : 0,
)
const directionLabel = (direction: MaskDirection) =>
  t((props.object ? 'objectDirections.' : 'directions.') + direction)
const direction = (pass: MaskPass) => directionLabel(pass.reverse ? 'backward' : 'forward')
const title = computed(() => {
  if (props.action === 'run')
    return props.flow.passes.length > 1 ? directionLabel('both') : direction(props.flow.passes[0])
  if (props.action === 'preview') return t('preview')
  if (props.action === 'confirm') return t(props.video ? 'confirm' : 'confirmImage')
  return t('save')
})

type State = 'waiting' | 'active' | 'done'
type Step = { id: string; label: string; state: State; detail?: string; sub?: boolean }
const steps = computed(() => {
  const rows: Step[] = []
  const { action, stopping } = props
  const { loading, write, saveMode, readFrames } = props.flow
  const ready = loading?.stage === 'ready'
  const saving = action === 'saving'
  const writing = write?.stage === 'publish' || write?.stage === 'commit'
  const opening = write?.stage === 'draft'
  const checking = write?.stage === 'check'
  const count = write && 'done' in write ? write.done + ' / ' + write.total : undefined
  if (inference.value) {
    rows.push({
      id: 'model',
      label: [
        t('flow.' + (loading?.stage ?? 'prepare')),
        !ready && loading?.part && t('flow.' + loading.part),
      ]
        .filter(Boolean)
        .join(' · '),
      state: ready ? 'done' : 'active',
      detail:
        !ready && loading?.progress !== undefined
          ? Math.floor(loading.progress * 100) + '%'
          : undefined,
    })
  }
  if (action === 'preview') {
    rows.push({
      id: 'infer',
      label: t('flow.generate'),
      state: ready ? 'active' : 'waiting',
      detail: props.video ? time(props.index) : undefined,
    })
    return rows
  }
  function codec(sub: boolean) {
    rows.push({
      id: 'encode',
      sub,
      label: t(
        write?.stage === 'finalize' ? 'flow.finalize' : saving ? 'flow.merge' : 'flow.encode',
      ),
      state: opening || checking || writing ? 'done' : write || !sub ? 'active' : 'waiting',
      detail: write?.stage === 'encode' || write?.stage === 'finalize' ? count : undefined,
    })
  }
  if (action === 'run') {
    let previous = 0
    props.flow.passes.forEach((pass, i) => {
      if (stopping && i > props.flow.passIndex) return
      const current = i === props.flow.passIndex
      const size = pass.end - pass.start
      const done = Math.min(size, Math.max(0, props.flow.generated - previous))
      const finished = done === size || (current && (write?.stage === 'finalize' || opening))
      rows.push({
        id: 'pass-' + i,
        label: direction(pass),
        state:
          i < props.flow.passIndex || (current && opening)
            ? 'done'
            : current
              ? 'active'
              : 'waiting',
        detail: current
          ? time(pass.anchor) + ' → ' + time(pass.reverse ? pass.start : pass.end - 1)
          : done + ' / ' + size,
      })
      if (current) {
        rows.push(
          {
            id: 'read',
            sub: true,
            label: t('flow.read'),
            state: readFrames === size || finished ? 'done' : 'active',
            detail: readFrames + ' / ' + size,
          },
          {
            id: 'infer',
            sub: true,
            label: t('flow.infer'),
            state: finished ? 'done' : ready ? 'active' : 'waiting',
            detail: done + ' / ' + size,
          },
        )
        codec(true)
      }
      previous += size
    })
  } else if (!saving || saveMode === 'merge') codec(false)
  if (saving) {
    if (saveMode !== 'rename')
      rows.push(
        {
          id: 'check',
          label: t('flow.check'),
          state: writing ? 'done' : checking ? 'active' : 'waiting',
        },
        {
          id: 'publish',
          label: t('flow.publish'),
          state: write?.stage === 'commit' ? 'done' : writing ? 'active' : 'waiting',
        },
      )
    rows.push({
      id: 'commit',
      label: t('flow.commit'),
      state: write?.stage === 'commit' ? 'active' : 'waiting',
    })
  } else if (opening) {
    rows.push({ id: 'draft', label: t('flow.draft'), state: 'active' })
  }
  return rows
})
</script>

<style scoped>
.mask-progress {
  display: grid;
  gap: var(--spacing-md);
  font-variant-numeric: tabular-nums;
}
header,
.summary {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--spacing-sm);
  flex-wrap: wrap;
}
header {
  color: var(--color-text-primary);
}
header span,
.active,
.check {
  color: var(--color-accent-primary);
}
progress {
  width: 100%;
  height: 6px;
  border: 0;
  appearance: none;
  accent-color: var(--color-accent-primary);
}
progress::-webkit-progress-bar {
  background: var(--color-bg-tertiary);
  border-radius: 4px;
}
progress::-webkit-progress-value {
  background: var(--color-accent-primary);
  border-radius: 4px;
}
.summary,
.model,
.detail,
p {
  font-size: var(--font-size-sm);
}
.model {
  color: var(--color-text-secondary);
}
ol {
  display: grid;
  gap: var(--spacing-md);
  list-style: none;
  border-top: 1px solid var(--color-border-primary);
  padding: var(--spacing-md) 0;
  margin: 0;
}
li {
  display: grid;
  grid-template-columns: 15px minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--spacing-sm);
  line-height: 1.4;
}
.sub {
  margin-left: calc(15px + var(--spacing-sm));
}
li.waiting {
  color: var(--color-text-tertiary);
}
.sub.active .waiting {
  background: currentColor;
}
span.waiting {
  width: 8px;
  height: 8px;
  justify-self: center;
  border-radius: 50%;
  border: 1px solid currentColor;
}
.notice {
  color: var(--color-warning);
}
p {
  margin: 0;
  line-height: 1.5;
}
@media (prefers-reduced-motion: no-preference) {
  .spinner {
    animation: spin 1s linear infinite;
  }
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
