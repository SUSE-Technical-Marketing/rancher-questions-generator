<script setup lang="ts">
import { computed } from 'vue';
import { QUESTION_TYPES, type Issue, type QuestionType } from '@rqg/core';
import type { EditQuestion } from './model';

const props = defineProps<{
  question: EditQuestion;
  isSub: boolean;
  groups: string[];
  variables: string[];
  parents: { id: string; label: string }[];
  issues: Issue[];
  /** Other sections where linked copies of this question appear. */
  linkedSections?: string[];
}>();
const emit = defineEmits<{ nest: [parentId: string]; unnest: []; duplicate: []; changed: [] }>();

const q = computed(() => props.question);
const uid = computed(() => `qe-${props.question._id}`);

const TYPE_HELP: Record<QuestionType, string> = {
  string: 'Single-line text',
  multiline: 'Multi-line text',
  password: 'Hidden text (answers are stored in the app values)',
  int: 'Whole number',
  float: 'Decimal number',
  boolean: 'Checkbox',
  enum: 'Drop-down of options',
  hostname: 'Hostname, validated by Rancher',
  storageclass: 'Pick a StorageClass from the cluster',
  pvc: 'Pick an existing PersistentVolumeClaim',
  secret: 'Pick an existing Secret',
  cloudcredential: 'Pick a Rancher cloud credential',
};

const optionsText = computed({
  get: () => (q.value.options ?? []).join('\n'),
  set: (v: string) => {
    const opts = v.split('\n').map((s) => s.trim()).filter(Boolean);
    q.value.options = opts.length ? opts : undefined;
  },
});

function setType(t: QuestionType) {
  q.value.type = t;
  if (t === 'enum' && !q.value.options?.length) q.value.options = q.value.default !== undefined ? [String(q.value.default)] : [];
  if (t !== 'enum') delete q.value.options;
  if (t === 'boolean') q.value.default = q.value.default === true || q.value.default === 'true';
  else if (t === 'int' || t === 'float') {
    const n = Number(q.value.default);
    q.value.default = q.value.default === undefined || Number.isNaN(n) ? undefined : n;
  } else if (typeof q.value.default === 'boolean') q.value.default = String(q.value.default);
}

const defaultText = computed({
  get: () => (q.value.default === undefined ? '' : String(q.value.default)),
  set: (v: string) => {
    if (v === '') {
      delete q.value.default;
      return;
    }
    if (q.value.type === 'int' || q.value.type === 'float') {
      const n = Number(v);
      q.value.default = Number.isNaN(n) ? v : n;
    } else q.value.default = v;
  },
});

const numberOrUndef = (v: string) => (v === '' ? undefined : Number(v));
const isNumeric = computed(() => q.value.type === 'int' || q.value.type === 'float');
const isText = computed(() => ['string', 'multiline', 'password', 'hostname'].includes(q.value.type));

const subToggle = computed({
  get: () => (q.value.show_subquestion_if === undefined ? '' : String(q.value.show_subquestion_if)),
  set: (v: string) => {
    q.value.show_subquestion_if = v === '' ? undefined : v === 'true' ? true : v === 'false' ? false : v;
  },
});
</script>

<template>
  <form class="question-editor" @submit.prevent @input="emit('changed')" @change="emit('changed')">
    <p v-if="linkedSections?.length" class="linked">
      Also shown in <strong>{{ linkedSections.join(', ') }}</strong>. Changes here apply there too.
    </p>
    <div v-if="issues.length" class="issues">
      <p v-for="i in issues" :key="i.message" :class="i.level">{{ i.message }}</p>
    </div>

    <label class="field">
      <span>Variable</span>
      <input v-model.trim="q.variable" class="mono" :list="`${uid}-vars`" spellcheck="false" />
      <small class="muted">Dotted path in values.yaml, e.g. <code>service.type</code> or <code>ingress.hosts[0].host</code>.</small>
    </label>
    <label class="field">
      <span>Label</span>
      <input v-model="q.label" />
    </label>
    <label class="field">
      <span>Description</span>
      <textarea v-model="q.description" rows="2" />
    </label>

    <div class="row">
      <label class="field">
        <span>Type</span>
        <select :value="q.type" @change="setType(($event.target as HTMLSelectElement).value as QuestionType)">
          <option v-for="t in QUESTION_TYPES" :key="t" :value="t">{{ t }}</option>
        </select>
        <small class="muted">{{ TYPE_HELP[q.type] }}</small>
      </label>
      <label v-if="!isSub" class="field">
        <span>Section</span>
        <input v-model="q.group" :list="`${uid}-groups`" />
      </label>
    </div>

    <label v-if="q.type === 'enum'" class="field">
      <span>Options (one per line)</span>
      <textarea v-model="optionsText" rows="4" class="mono" />
    </label>

    <div class="row">
      <label class="field">
        <span>Default</span>
        <select v-if="q.type === 'boolean'" :value="String(q.default ?? false)" @change="q.default = ($event.target as HTMLSelectElement).value === 'true'">
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
        <select v-else-if="q.type === 'enum'" v-model="defaultText">
          <option value="">(none)</option>
          <option v-for="o in q.options ?? []" :key="o" :value="o">{{ o }}</option>
        </select>
        <input v-else v-model="defaultText" :type="isNumeric ? 'number' : 'text'" :step="q.type === 'float' ? 'any' : '1'" />
      </label>
      <label class="field check">
        <input v-model="q.required" type="checkbox" />
        <span>Required</span>
      </label>
    </div>

    <div v-if="isNumeric" class="row">
      <label class="field"><span>Min</span><input type="number" :value="q.min" @input="q.min = numberOrUndef(($event.target as HTMLInputElement).value)" /></label>
      <label class="field"><span>Max</span><input type="number" :value="q.max" @input="q.max = numberOrUndef(($event.target as HTMLInputElement).value)" /></label>
    </div>
    <div v-if="isText" class="row">
      <label class="field"><span>Min length</span><input type="number" min="0" :value="q.min_length" @input="q.min_length = numberOrUndef(($event.target as HTMLInputElement).value)" /></label>
      <label class="field"><span>Max length</span><input type="number" min="0" :value="q.max_length" @input="q.max_length = numberOrUndef(($event.target as HTMLInputElement).value)" /></label>
    </div>
    <div v-if="isText" class="row">
      <label class="field"><span>Valid characters (regex)</span><input v-model="q.valid_chars" class="mono" /></label>
      <label class="field"><span>Invalid characters (regex)</span><input v-model="q.invalid_chars" class="mono" /></label>
    </div>

    <label class="field">
      <span>Show if</span>
      <input v-model.trim="q.show_if" class="mono" :list="`${uid}-conds`" placeholder="e.g. ingress.enabled=true&&service.type=LoadBalancer" spellcheck="false" />
      <small class="muted">Only show this question when the condition holds. Combine with <code>&amp;&amp;</code> and <code>||</code>.</small>
    </label>

    <fieldset v-if="!isSub" class="nesting">
      <legend>Subquestions</legend>
      <label v-if="q.subquestions?.length" class="field">
        <span>Show subquestions when this answer is</span>
        <input v-model="subToggle" class="mono" placeholder="true" />
      </label>
      <p v-if="q.subquestions?.length" class="muted">{{ q.subquestions.length }} subquestion(s). Drag them in the list to reorder.</p>
      <label v-if="!q.subquestions?.length && parents.length" class="field">
        <span>Make this a subquestion of</span>
        <select @change="($event.target as HTMLSelectElement).value && emit('nest', ($event.target as HTMLSelectElement).value)">
          <option value="">Choose a question…</option>
          <option v-for="p in parents" :key="p.id" :value="p.id">{{ p.label }}</option>
        </select>
      </label>
    </fieldset>
    <div class="buttons">
      <button v-if="isSub" type="button" class="btn small" @click="emit('unnest')">Move to top level</button>
      <button type="button" class="btn small" @click="emit('duplicate')">Duplicate</button>
    </div>

    <datalist :id="`${uid}-groups`"><option v-for="g in groups" :key="g" :value="g" /></datalist>
    <datalist :id="`${uid}-vars`"><option v-for="v in variables" :key="v" :value="v" /></datalist>
    <datalist :id="`${uid}-conds`"><option v-for="v in variables.filter((x) => x !== q.variable)" :key="v" :value="`${v}=true`" /></datalist>
  </form>
</template>

<style scoped>
.row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.field.check {
  display: flex;
  align-items: center;
  gap: 8px;
  align-self: end;
  padding-bottom: 6px;
}
small code,
.issues code {
  font-family: var(--rqg-mono);
}
.linked {
  margin: 0 0 10px;
  padding: 6px 10px;
  border-radius: var(--rqg-radius);
  background: var(--rqg-selected);
}
.issues p {
  margin: 0 0 6px;
  padding: 6px 10px;
  border-radius: var(--rqg-radius);
}
.issues .error {
  background: var(--rqg-error-bg);
  color: var(--rqg-error);
}
.issues .warning {
  background: var(--rqg-warning-bg);
  color: var(--rqg-warning);
}
fieldset {
  border: 1px solid var(--rqg-border);
  border-radius: var(--rqg-radius);
  padding: 8px 12px 0;
  margin: 0 0 12px;
}
legend {
  font-weight: 600;
  font-size: 13px;
  padding: 0 4px;
}
.buttons {
  display: flex;
  gap: 8px;
}
</style>
