<script setup lang="ts">
import { computed } from 'vue';
import type { BlueprintState } from './store';

const props = defineProps<{ bp: BlueprintState; count: number }>();
const emit = defineEmits<{ select: [i: number] }>();

const loading = computed(() => props.bp.components.filter((c) => c.status === 'loading').length);
const failed = computed(() => props.bp.components.filter((c) => c.status === 'error'));
</script>

<template>
  <div class="setup">
    <div class="head">
      <span class="glyph" aria-hidden="true">★</span>
      <div>
        <h2>Blueprint setup</h2>
        <p class="muted">
          One form AI Factory shows after the target cluster and before the components. Each question sets a value in one component, so a
          single answer can configure the whole stack.
        </p>
      </div>
    </div>
    <ul class="how muted">
      <li>Pick values from any component in the tree below; they are prefixed with the component's chart name.</li>
      <li>In <code>show_if</code>, use the same prefixed form, for example <code>ollama.gpu.enabled=true</code>.</li>
      <li>Answers become ordinary component values, and the component forms that follow still show them.</li>
      <li>Put values the install cannot do without in the components' blueprint values: AI Factory does not evaluate question defaults when installing without the UI.</li>
    </ul>
    <p v-if="!count" class="tip">No setup questions yet: AI Factory skips this step. Click a value below to add the first one.</p>
    <p v-if="loading" class="muted small">Downloading {{ loading }} chart{{ loading === 1 ? '' : 's' }}… their values appear when ready.</p>
    <p v-for="c in failed" :key="c.spec.chartName" class="warn small">
      {{ c.spec.chartName }} could not be downloaded, so only its blueprint values are listed.
      <button class="link" @click="emit('select', bp.components.indexOf(c))">Fix it</button>
    </p>
  </div>
</template>

<style scoped>
.setup {
  display: grid;
  gap: 10px;
}
.head {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.head h2 {
  margin: 0 0 2px;
}
.head p {
  margin: 0;
  font-size: 13px;
}
.glyph {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: #0c322c;
  color: #90ebcd;
  flex: none;
}
.how {
  margin: 0;
  padding-left: 18px;
  font-size: 12.5px;
  display: grid;
  gap: 4px;
}
code {
  font-family: var(--rqg-mono);
  font-size: 12px;
}
.tip {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--rqg-radius);
  background: var(--rqg-selected);
  font-size: 13px;
}
.small {
  margin: 0;
  font-size: 12.5px;
}
.warn {
  color: var(--rqg-warning);
}
.link {
  background: none;
  border: 0;
  padding: 0;
  color: var(--rqg-accent-text, var(--rqg-accent));
  text-decoration: underline;
  cursor: pointer;
  font: inherit;
}
</style>
