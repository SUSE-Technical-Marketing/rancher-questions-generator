<script setup lang="ts">
import { computed, reactive } from 'vue';
import { BLUEPRINT_ORIGINS, blueprintResourceName, isSemver, type BlueprintValues, type NewBlueprintOptions } from '@rqg/core';
import Modal from './Modal.vue';

const props = defineProps<{
  /** "create" turns the current chart into a blueprint; "edit" changes an existing one. */
  mode: 'create' | 'edit';
  initial: NewBlueprintOptions & { chartRepo?: string };
  chartName?: string;
  /** Repository names this server knows, offered for chartRepo. */
  repoNames?: string[];
  questionCount?: number;
}>();
const emit = defineEmits<{ close: []; submit: [opts: NewBlueprintOptions & { chartRepo: string; values: BlueprintValues }] }>();

const form = reactive({
  displayName: props.initial.displayName,
  version: props.initial.version,
  description: props.initial.description ?? '',
  source: (props.initial.source ?? '') as string,
  icon: props.initial.icon ?? '',
  chartRepo: props.initial.chartRepo ?? '',
  values: 'questions' as BlueprintValues,
});
const name = computed(() => blueprintResourceName(form.displayName, form.version));
const versionOk = computed(() => isSemver(form.version));
const iconOk = computed(() => !form.icon || /^(https:\/\/\S+|data:image\/(png|gif|jpeg|webp);base64,\S+)$/.test(form.icon));
const valid = computed(() => form.displayName.trim() && versionOk.value && iconOk.value && (props.mode === 'edit' || form.chartRepo.trim()));

function submit() {
  if (!valid.value) return;
  emit('submit', {
    displayName: form.displayName.trim(),
    version: form.version.trim(),
    description: form.description,
    source: (form.source || undefined) as NewBlueprintOptions['source'],
    icon: form.icon,
    chartRepo: form.chartRepo.trim(),
    values: form.values,
  });
}
</script>

<template>
  <Modal :title="mode === 'create' ? `Create a blueprint from ${chartName}` : 'Blueprint details'" @close="emit('close')">
    <p v-if="mode === 'create'" class="muted intro">
      A SUSE AI Factory Blueprint with {{ chartName }} as its component. Your {{ questionCount }} questions become the component's install form.
      You can add more charts afterwards.
    </p>
    <form id="bp-form" class="grid" @submit.prevent="submit">
      <label class="field">
        <span>Display name</span>
        <input v-model="form.displayName" required placeholder="RAG Chatbot" />
      </label>
      <label class="field">
        <span>Version</span>
        <input v-model.trim="form.version" required placeholder="1.0.0" :aria-invalid="!versionOk" />
        <small v-if="!versionOk" class="err">Use semver, for example 1.0.0.</small>
      </label>
      <label class="field span2">
        <span>Description</span>
        <textarea v-model="form.description" rows="3" placeholder="What it deploys and what it needs (GPUs, storage, DNS)…" />
      </label>
      <label class="field">
        <span>Source</span>
        <select v-model="form.source">
          <option value="">Not set</option>
          <option v-for="o in BLUEPRINT_ORIGINS" :key="o" :value="o">{{ o }}</option>
        </select>
      </label>
      <label class="field">
        <span>Icon <span class="muted">(optional)</span></span>
        <input v-model.trim="form.icon" placeholder="https://… or data:image/png;base64,…" :aria-invalid="!iconOk" />
        <small v-if="!iconOk" class="err">An https URL or a base64 png, gif, jpeg or webp data: URI.</small>
      </label>
      <template v-if="mode === 'create'">
        <label class="field span2">
          <span>ClusterRepo for {{ chartName }}</span>
          <input v-model.trim="form.chartRepo" required list="bp-repos" placeholder="application-collection" />
          <datalist id="bp-repos">
            <option v-for="r in repoNames ?? []" :key="r" :value="r" />
          </datalist>
          <small class="muted">The name of the Rancher ClusterRepo that serves this chart on the AI Factory cluster.</small>
        </label>
        <fieldset class="span2">
          <legend>Component values</legend>
          <label><input v-model="form.values" type="radio" value="questions" /> Values your questions use <span class="muted">(recommended: the defaults are visible in the blueprint)</span></label>
          <label><input v-model="form.values" type="radio" value="all" /> All chart values <span class="muted">(like the bundled SUSE blueprints)</span></label>
          <label><input v-model="form.values" type="radio" value="none" /> None <span class="muted">(chart defaults apply)</span></label>
        </fieldset>
      </template>
    </form>
    <p class="muted name">
      Resource name <code>{{ name || '…' }}</code>
    </p>
    <template #footer>
      <button class="btn" @click="emit('close')">Cancel</button>
      <button class="btn primary" form="bp-form" :disabled="!valid">{{ mode === 'create' ? 'Create blueprint' : 'Save' }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.intro {
  margin: 0;
}
.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px 12px;
}
.grid .field {
  margin: 0;
}
.span2 {
  grid-column: span 2;
}
fieldset {
  border: 1px solid var(--rqg-border);
  border-radius: var(--rqg-radius);
  padding: 8px 12px 10px;
  display: grid;
  gap: 6px;
  margin: 0;
}
legend {
  font-weight: 600;
  font-size: 13px;
  padding: 0 4px;
}
fieldset label {
  display: flex;
  gap: 8px;
  align-items: baseline;
  flex-wrap: wrap;
  font-size: 13.5px;
  cursor: pointer;
}
fieldset input[type='radio'] {
  width: auto;
  flex: none;
  margin: 0;
  accent-color: var(--rqg-accent);
}
fieldset .muted {
  font-size: 12px;
}
.err {
  color: var(--rqg-error);
}
.name {
  margin: 0;
  font-size: 12.5px;
}
code {
  font-family: var(--rqg-mono);
}
@media (max-width: 560px) {
  .grid {
    grid-template-columns: 1fr;
  }
  .span2 {
    grid-column: auto;
  }
}
</style>
