<script setup lang="ts">
import { computed } from 'vue';
import type { Issue } from '@rqg/core';
import type { BlueprintState } from './store';

const props = defineProps<{
  bp: BlueprintState;
  /** Question count of the active component (live). */
  activeCount: number;
  /** Shared setup questions (spec.questions). */
  setupCount: number;
  setupIssues: { errors: number; warnings: number };
  componentIssues: { errors: number; warnings: number }[];
  blueprintIssues: Issue[];
}>();
const emit = defineEmits<{ select: [i: number]; add: []; details: [] }>();

const spec = computed(() => props.bp.blueprint.spec);
const bpErrors = computed(() => props.blueprintIssues.filter((i) => i.level === 'error'));

function count(i: number) {
  const s = props.bp.components[i];
  return i === props.bp.active ? props.activeCount : s.doc.questions.length;
}
function modeLabel(i: number) {
  const s = props.bp.components[i];
  if (s.mode === 'yaml') return 'YAML only';
  if (s.mode === 'chart') return s.doc.questions.length ? 'Chart questions' : 'No form';
  const n = count(i);
  return `${n} question${n === 1 ? '' : 's'}`;
}
</script>

<template>
  <div class="bp-bar">
    <button class="identity" title="Edit blueprint details" @click="emit('details')">
      <img v-if="spec.icon" :src="spec.icon" alt="" class="icon" referrerpolicy="no-referrer" />
      <span v-else class="icon glyph" aria-hidden="true">◆</span>
      <span class="id-text">
        <span class="kicker">AI Factory blueprint</span>
        <span class="title">
          <strong>{{ spec.displayName || 'Untitled blueprint' }}</strong>
          <span class="ver mono">{{ spec.version || '?' }}</span>
          <span v-if="spec.source" class="src">{{ spec.source }}</span>
          <span v-if="bpErrors.length" class="dot error" :title="bpErrors.map((i) => i.message).join('\n')">!</span>
          <span class="edit" aria-hidden="true">✎</span>
        </span>
      </span>
    </button>

    <div class="components" role="tablist" aria-label="Blueprint components">
      <button
        role="tab"
        class="comp setup"
        :class="{ active: bp.active === -1, unused: !setupCount }"
        :aria-selected="bp.active === -1"
        title="One form shown before the components; each question sets a value in one component"
        @click="emit('select', -1)"
      >
        <span class="status ready setup-glyph" aria-hidden="true">★</span>
        <span class="comp-text">
          <span class="comp-name">Blueprint setup</span>
          <span class="comp-meta">
            <span class="mode" :class="{ blueprint: setupCount }">{{ setupCount ? `${setupCount} shared question${setupCount === 1 ? '' : 's'}` : 'Not used' }}</span>
            <span v-if="setupIssues.errors" class="issues err">{{ setupIssues.errors }} error{{ setupIssues.errors === 1 ? '' : 's' }}</span>
            <span v-else-if="setupIssues.warnings" class="issues warn">{{ setupIssues.warnings }} warning{{ setupIssues.warnings === 1 ? '' : 's' }}</span>
          </span>
        </span>
      </button>
      <span class="sep" aria-hidden="true" />
      <button
        v-for="(c, i) in bp.components"
        :key="c.spec.chartName + i"
        role="tab"
        class="comp"
        :class="{ active: i === bp.active, failed: c.status === 'error' }"
        :aria-selected="i === bp.active"
        :title="c.error ?? `${c.spec.chartRepo || '(no ClusterRepo)'} / ${c.spec.chartName} ${c.spec.chartVersion}`"
        @click="emit('select', i)"
      >
        <span class="status" :class="c.status ?? 'ready'" :aria-label="c.status ?? 'ready'">
          <span v-if="c.status === 'loading'" class="spinner" />
          <template v-else-if="c.status === 'error'">!</template>
          <template v-else>{{ i + 1 }}</template>
        </span>
        <span class="comp-text">
          <span class="comp-name">{{ c.spec.chartName }} <span class="mono muted v">{{ c.spec.chartVersion }}</span></span>
          <span class="comp-meta">
            <span class="mode" :class="c.mode">{{ modeLabel(i) }}</span>
            <span v-if="componentIssues[i]?.errors" class="issues err">{{ componentIssues[i].errors }} error{{ componentIssues[i].errors === 1 ? '' : 's' }}</span>
            <span v-else-if="componentIssues[i]?.warnings" class="issues warn">{{ componentIssues[i].warnings }} warning{{ componentIssues[i].warnings === 1 ? '' : 's' }}</span>
          </span>
        </span>
      </button>
      <button class="add" title="Add a chart as another component" @click="emit('add')">+ Add chart</button>
    </div>
  </div>
</template>

<style scoped>
.bp-bar {
  display: flex;
  align-items: stretch;
  gap: 12px;
  padding: 10px 12px 0;
  min-width: 0;
}
.identity {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--rqg-border);
  background: var(--rqg-surface);
  color: var(--rqg-text);
  cursor: pointer;
  text-align: left;
  flex: none;
  max-width: 340px;
  box-shadow: var(--rqg-shadow);
}
.identity:hover {
  border-color: var(--rqg-accent);
}
.icon {
  width: 32px;
  height: 32px;
  object-fit: contain;
  flex: none;
}
.glyph {
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: #0c322c;
  color: #30ba78;
  font-size: 16px;
}
.id-text {
  display: grid;
  min-width: 0;
}
.kicker {
  font-size: 11px;
  color: var(--rqg-muted);
}
.title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.title strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.ver {
  font-size: 12px;
  padding: 0 6px;
  border-radius: 10px;
  background: var(--rqg-selected);
}
.src {
  font-size: 11.5px;
  color: var(--rqg-muted);
}
.edit {
  color: var(--rqg-muted);
  font-size: 12px;
}
.components {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  min-width: 0;
  align-items: stretch;
  padding-bottom: 2px;
}
.comp {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--rqg-border);
  border-bottom: 3px solid transparent;
  background: var(--rqg-surface);
  color: var(--rqg-text);
  cursor: pointer;
  text-align: left;
  flex: none;
  max-width: 240px;
}
.comp:hover {
  border-color: var(--rqg-accent);
}
.comp.active {
  border-color: var(--rqg-accent);
  border-bottom-color: var(--rqg-accent);
  background: var(--rqg-selected);
}
.status {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 11.5px;
  font-weight: 600;
  flex: none;
  background: var(--rqg-surface-2);
  border: 1px solid var(--rqg-border);
}
.status.ready {
  background: #0c322c;
  color: #90ebcd;
  border-color: #0c322c;
}
.status.error {
  background: var(--rqg-error-bg);
  color: var(--rqg-error);
  border-color: var(--rqg-error);
}
.spinner {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid var(--rqg-border);
  border-top-color: var(--rqg-accent);
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .spinner {
    animation-duration: 3s;
  }
}
.comp-text {
  display: grid;
  min-width: 0;
}
.comp-name {
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.v {
  font-weight: 400;
  font-size: 11.5px;
}
.comp-meta {
  display: flex;
  gap: 6px;
  font-size: 11.5px;
  white-space: nowrap;
}
.mode {
  color: var(--rqg-muted);
}
.mode.blueprint {
  color: var(--rqg-text);
}
.issues.err {
  color: var(--rqg-error);
  font-weight: 600;
}
.issues.warn {
  color: var(--rqg-warning);
  font-weight: 600;
}
.comp.failed .comp-name {
  color: var(--rqg-error);
}
.setup-glyph {
  font-size: 12px;
}
.comp.setup.unused:not(.active) {
  border-style: dashed;
  background: transparent;
}
.comp.setup.unused:not(.active) .setup-glyph {
  background: var(--rqg-surface-2);
  color: var(--rqg-muted);
  border-color: var(--rqg-border);
}
.sep {
  flex: none;
  width: 1px;
  margin: 6px 2px;
  background: var(--rqg-border);
}
.add {
  flex: none;
  border: 1px dashed var(--rqg-border);
  border-radius: 8px;
  background: transparent;
  color: var(--rqg-text);
  padding: 6px 14px;
  cursor: pointer;
  white-space: nowrap;
}
.add:hover {
  border-color: var(--rqg-accent);
  background: var(--rqg-selected);
}
.dot.error {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 11px;
  font-weight: 600;
  background: var(--rqg-error-bg);
  color: var(--rqg-error);
}
@media (max-width: 1100px) {
  .bp-bar {
    flex-direction: column;
  }
  .identity {
    max-width: none;
  }
}
</style>
