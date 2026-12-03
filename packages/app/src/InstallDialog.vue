<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { parseAllDocuments } from 'yaml';
import type { Issue } from '@rqg/core';
import Modal from './Modal.vue';
import type { BlueprintTarget, ClusterStatus, InstallCheck } from './platform';

/** Install the blueprint being edited into the cluster where AI Factory runs. */
const props = defineProps<{
  target: BlueprintTarget;
  yaml: string;
  name: string;
  displayName: string;
  version: string;
  /** Problems the editor found in the blueprint. */
  issues: Issue[];
  /** ClusterRepo documents in the file, which are not installed. */
  skippedRepos: number;
}>();
const emit = defineEmits<{ close: []; installed: [name: string, created: boolean] }>();

const status = ref<ClusterStatus>();
const check = ref<InstallCheck>();
const phase = ref<'checking' | 'ready' | 'installing' | 'done' | 'failed'>('checking');
const error = ref('');
const result = ref<{ name: string; created: boolean }>();
const errors = () => props.issues.filter((i) => i.level === 'error');

// Install under another name, for example to keep a bundled Blueprint.
const installName = ref(props.name);
const nameValid = computed(() => /^[a-z0-9]([-a-z0-9]{0,251}[a-z0-9])?$/.test(installName.value));
/** The YAML with the Blueprint's metadata.name changed. Other documents and formatting stay. */
function renamed(yaml: string, name: string): string {
  if (name === props.name) return yaml;
  const docs = parseAllDocuments(yaml);
  if (!Array.isArray(docs)) return yaml;
  for (const d of docs) {
    if (d.get('kind') === 'Blueprint') d.setIn(['metadata', 'name'], name);
  }
  return docs.map((d) => d.toString()).join('');
}
const yamlToInstall = () => renamed(props.yaml, installName.value);

async function run() {
  phase.value = 'checking';
  error.value = '';
  check.value = undefined;
  try {
    status.value = await props.target.status();
    if (!status.value.available) {
      phase.value = 'failed';
      return;
    }
    check.value = await props.target.check(yamlToInstall());
    phase.value = 'ready';
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    phase.value = 'failed';
  }
}
onMounted(run);

async function install() {
  phase.value = 'installing';
  error.value = '';
  try {
    result.value = await props.target.apply(yamlToInstall());
    phase.value = 'done';
    emit('installed', result.value.name, result.value.created);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    phase.value = 'ready';
  }
}
const link = () => (result.value ? props.target.link?.(result.value.name) : undefined);
</script>

<template>
  <Modal :title="`Install ${displayName || name}`" @close="emit('close')">
    <div class="install">
      <p class="muted">
        Creates or updates the Blueprint ({{ displayName }} {{ version }})
        <template v-if="status?.where"> on {{ status.where }}</template>. AI Factory then lists it under Blueprints.
      </p>

      <label v-if="status?.available !== false && phase !== 'done'" class="field name">
        <span>Blueprint name</span>
        <span class="row">
          <input v-model.trim="installName" class="mono" spellcheck="false" aria-label="Blueprint name" @keydown.enter.prevent="nameValid && run()" />
          <button class="btn small" :disabled="!nameValid || phase === 'checking' || phase === 'installing'" @click="run">Check</button>
        </span>
        <small v-if="!nameValid" class="err">Lowercase letters, digits and dashes.</small>
        <small v-else-if="installName !== name" class="muted">Installs a copy named {{ installName }}; the editor keeps {{ name }}.</small>
      </label>

      <p v-if="phase === 'checking'" class="muted" role="status">Checking the cluster…</p>

      <template v-else-if="status && !status.available">
        <p class="error-box">Installing is not available here: {{ status.reason }}.</p>
        <p class="muted small">Download the blueprint instead and apply it with <code>kubectl apply -f</code> (see the README).</p>
      </template>

      <template v-else-if="check && phase !== 'done'">
        <ul class="checks">
          <li v-if="check.exists" class="warn">
            A Blueprint named <code>{{ installName }}</code> exists<template v-if="check.existingVersion"> (version {{ check.existingVersion }})</template>:
            installing replaces it. Change the name above to install a copy instead.
          </li>
          <li v-else class="ok">No Blueprint named <code>{{ installName }}</code> yet: installing creates it.</li>
          <li v-if="check.missingRepos.length" class="warn">
            Not ClusterRepos on the cluster: <code>{{ check.missingRepos.join(', ') }}</code>. AI Factory cannot install those components until a
            ClusterRepo with that name exists.
          </li>
          <li v-else class="ok">Every component's chartRepo is a ClusterRepo on the cluster.</li>
          <li v-for="e in errors()" :key="e.message" class="err">{{ e.message }}</li>
          <li v-for="e in check.errors" :key="e" class="err">The cluster rejected it: {{ e }}</li>
          <li v-if="skippedRepos" class="muted">
            The file also has {{ skippedRepos }} ClusterRepo document{{ skippedRepos === 1 ? '' : 's' }}; only the Blueprint is installed.
          </li>
        </ul>
      </template>

      <template v-if="phase === 'done' && result">
        <p class="ok-box">
          {{ result.created ? 'Created' : 'Updated' }} Blueprint <code>{{ result.name }}</code>.
          <a v-if="link()" :href="link()" target="_blank" rel="noopener">Open it in AI Factory</a>
        </p>
      </template>
      <p v-if="error" class="error-box">{{ error }}</p>
    </div>
    <template #footer>
      <button class="btn" @click="emit('close')">{{ phase === 'done' ? 'Close' : 'Cancel' }}</button>
      <button v-if="phase === 'failed' && status?.available" class="btn" @click="run">Check again</button>
      <button
        v-if="phase === 'ready' || phase === 'installing'"
        class="btn primary"
        :disabled="phase === 'installing' || !nameValid || !!check?.errors.length || errors().length > 0"
        @click="install"
      >
        {{ phase === 'installing' ? 'Installing…' : check?.exists ? 'Replace Blueprint' : 'Install Blueprint' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.install {
  display: grid;
  gap: 10px;
}
.install p {
  margin: 0;
}
.checks {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 6px;
  font-size: 13px;
}
.checks .ok::marker {
  content: '✓  ';
  color: var(--rqg-accent);
}
.checks .warn {
  color: var(--rqg-warning);
}
.checks .err {
  color: var(--rqg-error);
}
.ok-box {
  padding: 8px 10px;
  border-radius: var(--rqg-radius);
  background: var(--rqg-selected);
}
.small {
  font-size: 12.5px;
}
.name {
  margin: 0;
  display: grid;
  gap: 4px;
}
.row {
  display: flex;
  gap: 6px;
}
.row input {
  flex: 1;
  min-width: 0;
}
.err {
  color: var(--rqg-error);
}
code {
  font-family: var(--rqg-mono);
}
</style>
