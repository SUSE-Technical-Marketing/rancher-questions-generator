<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { stringify } from 'yaml';
import { answersToValues, evalShowIf, subquestionsVisible, type Answers, type Question } from '@rqg/core';
import { groupsOf } from './model';

const props = defineProps<{ questions: Question[]; values: Record<string, unknown>; storageClasses?: string[]; /** What the values are, e.g. "chart" or "blueprint". */ defaultsLabel?: string }>();
const answers = defineModel<Answers>('answers', { required: true });

const groups = computed(() => groupsOf(props.questions));
const tab = ref<string>();
watch(
  groups,
  (g) => {
    if (!tab.value || !g.includes(tab.value)) tab.value = g[0];
  },
  { immediate: true },
);

const visible = (q: Question) => evalShowIf(q.show_if, answers.value);
const inTab = computed(() => props.questions.filter((q) => (q.group || 'General') === tab.value && visible(q)));
const overrides = computed(() => answersToValues(props.questions, answers.value, props.values));
const overridesYaml = computed(() => {
  const o = overrides.value;
  return Object.keys(o).length ? stringify(o, { lineWidth: 0 }) : `# No changes from the ${props.defaultsLabel ?? 'chart'} defaults`;
});

function set(q: Question, v: string | boolean) {
  answers.value = { ...answers.value, [q.variable]: v };
}
const asText = (q: Question) => (answers.value[q.variable] === undefined ? '' : String(answers.value[q.variable]));
const asBool = (q: Question) => answers.value[q.variable] === true || answers.value[q.variable] === 'true';

const RESOURCE_PICKERS: Partial<Record<Question['type'], string>> = {
  pvc: 'PersistentVolumeClaim',
  secret: 'Secret',
  cloudcredential: 'cloud credential',
};
</script>

<template>
  <div class="form-preview">
    <p v-if="!questions.length" class="muted">Add questions to preview the install form.</p>
    <div v-else class="layout">
      <nav class="tabs" aria-label="Question groups">
        <button v-for="g in groups" :key="g" type="button" :class="{ active: g === tab }" :aria-current="g === tab" @click="tab = g">{{ g }}</button>
      </nav>
      <div class="fields">
        <h3>{{ tab }}</h3>
        <template v-for="q in inTab" :key="q.variable + q.label">
          <div class="q">
            <template v-for="(item, i) in [q, ...(subquestionsVisible(q, answers) ? q.subquestions!.filter(visible) : [])]" :key="item.variable">
              <div class="input" :class="{ nested: i > 0 }">
                <label v-if="item.type === 'boolean'" class="check">
                  <input type="checkbox" :checked="asBool(item)" @change="set(item, ($event.target as HTMLInputElement).checked)" />
                  <span>{{ item.label || item.variable }}</span>
                </label>
                <label v-else class="field">
                  <span>
                    {{ item.label || item.variable }}<span v-if="item.required" class="req" aria-label="required">*</span>
                  </span>
                  <select v-if="item.type === 'enum'" :value="asText(item)" @change="set(item, ($event.target as HTMLSelectElement).value)">
                    <option v-for="o in item.options ?? []" :key="o" :value="o">{{ o }}</option>
                  </select>
                  <select v-else-if="item.type === 'storageclass'" :value="asText(item)" @change="set(item, ($event.target as HTMLSelectElement).value)">
                    <option value="">Use the default StorageClass</option>
                    <option v-for="s in storageClasses ?? []" :key="s" :value="s">{{ s }}</option>
                    <option v-if="asText(item) && !storageClasses?.includes(asText(item))" :value="asText(item)">{{ asText(item) }}</option>
                  </select>
                  <select v-else-if="RESOURCE_PICKERS[item.type]" disabled>
                    <option>Rancher lists each {{ RESOURCE_PICKERS[item.type] }} in the target namespace</option>
                  </select>
                  <textarea v-else-if="item.type === 'multiline'" rows="4" :value="asText(item)" @input="set(item, ($event.target as HTMLTextAreaElement).value)" />
                  <input
                    v-else
                    :type="item.type === 'password' ? 'password' : item.type === 'int' || item.type === 'float' ? 'number' : 'text'"
                    :step="item.type === 'float' ? 'any' : undefined"
                    :min="item.min"
                    :max="item.max"
                    :value="asText(item)"
                    @input="set(item, ($event.target as HTMLInputElement).value)"
                  />
                </label>
                <small v-if="item.description" class="muted">{{ item.description }}</small>
              </div>
            </template>
          </div>
        </template>
        <p v-if="!inTab.length" class="muted">Every question in this group is hidden by its show_if condition.</p>
      </div>
    </div>
    <details class="overrides" open>
      <summary>Values this install would set</summary>
      <pre class="mono">{{ overridesYaml }}</pre>
    </details>
  </div>
</template>

<style scoped>
.form-preview {
  display: grid;
  gap: 16px;
}
.layout {
  display: grid;
  grid-template-columns: minmax(120px, 180px) 1fr;
  gap: 16px;
  min-height: 240px;
}
.tabs {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--rqg-border);
  padding-right: 8px;
  gap: 2px;
}
.tabs button {
  text-align: left;
  background: none;
  border: 0;
  border-left: 3px solid transparent;
  padding: 8px 10px;
  cursor: pointer;
  border-radius: 0 4px 4px 0;
}
.tabs button.active {
  border-left-color: var(--rqg-accent);
  background: var(--rqg-selected);
  font-weight: 600;
}
.fields h3 {
  margin: 0 0 12px;
  font-size: 16px;
  font-weight: 600;
}
.q {
  margin-bottom: 16px;
}
.input {
  display: grid;
  gap: 4px;
  margin-bottom: 8px;
}
.input .field {
  margin-bottom: 0;
}
.input.nested {
  margin-left: 16px;
  padding-left: 12px;
  border-left: 2px solid var(--rqg-border);
}
.check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 13px;
}
.req {
  color: var(--rqg-error);
  margin-left: 2px;
}
.overrides summary {
  cursor: pointer;
  font-weight: 600;
}
pre {
  background: var(--rqg-surface-2);
  border: 1px solid var(--rqg-border);
  border-radius: var(--rqg-radius);
  padding: 12px;
  overflow: auto;
  margin: 8px 0 0;
}
@media (max-width: 640px) {
  .layout {
    grid-template-columns: 1fr;
  }
  .tabs {
    flex-direction: row;
    overflow-x: auto;
    border-right: 0;
    border-bottom: 1px solid var(--rqg-border);
  }
}
</style>
