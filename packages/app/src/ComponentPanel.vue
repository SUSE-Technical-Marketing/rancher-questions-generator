<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { parseValuesMap, valuesToYaml, type QuestionsMode, type RepositoryInfo } from '@rqg/core';
import Modal from './Modal.vue';
import SecretPicker from './SecretPicker.vue';
import { usePlatform } from './platform';
import { canWriteFolders, folderFromInput, pickFolder, type PickedFolder } from './localFolder';
import type { ComponentSlot } from './store';

const props = defineProps<{
  comp: ComponentSlot;
  index: number;
  total: number;
  /** Repository names this server knows. */
  repoNames: string[];
  /** Number of values the blueprint sets for this component. */
  valueCount: number;
  /** Local folders the blueprint's charts are read from. */
  folders: string[];
  /** This server's repository named by the component's chartRepo, if any. */
  repo?: RepositoryInfo;
}>();
const emit = defineEmits<{
  source: [patch: { chartRepo?: string; chartVersion?: string; repositoryUrl?: string }];
  mode: [mode: QuestionsMode];
  values: [values: Record<string, unknown> | undefined];
  retry: [];
  move: [delta: number];
  remove: [];
  chartQuestions: [];
  addFolder: [folder: PickedFolder];
  removeFolder: [name: string];
  repoChanged: [repo: RepositoryInfo];
}>();
/** The download failed for lack of credentials, or a Secret was picked for them. */
const canPickSecrets = !!usePlatform().secrets;
const credsNeeded = computed(() => canPickSecrets && !!props.repo && !props.comp.repositoryUrl?.trim() && (props.repo.needsCredentials || (props.comp.status === 'error' && !!props.repo.secretRef)));

// A local folder with charts (often not the blueprint's own folder).
const folderError = ref('');
async function useFolder(folder: PickedFolder | undefined) {
  folderError.value = '';
  if (folder) emit('addFolder', folder);
}
async function chooseFolder() {
  try {
    await useFolder(await pickFolder('charts'));
  } catch (e) {
    folderError.value = e instanceof Error ? e.message : String(e);
  }
}
function folderInput(e: Event) {
  const input = e.target as HTMLInputElement;
  const folder = input.files ? folderFromInput(input.files, 'charts') : undefined;
  input.value = '';
  void useFolder(folder);
}
const localLabel = computed(() => (props.comp.local ? [props.comp.local.folder, props.comp.local.path].filter(Boolean).join('/') : ''));

const meta = computed(() => props.comp.chart?.metadata);
const repoKnown = computed(() => props.repoNames.includes(props.comp.spec.chartRepo));

// Source fields, applied on change.
const chartRepo = ref('');
const chartVersion = ref('');
const repositoryUrl = ref('');
const sourceOpen = ref(false);
watch(
  () => [props.comp.spec.chartRepo, props.comp.spec.chartVersion, props.comp.repositoryUrl, props.comp.status],
  () => {
    chartRepo.value = props.comp.spec.chartRepo;
    chartVersion.value = props.comp.spec.chartVersion;
    repositoryUrl.value = props.comp.repositoryUrl ?? '';
    if (props.comp.status === 'error' || !props.comp.spec.chartRepo) sourceOpen.value = true;
  },
  { immediate: true },
);
function applySource() {
  const patch: { chartRepo?: string; chartVersion?: string; repositoryUrl?: string } = {};
  if (chartRepo.value.trim() !== props.comp.spec.chartRepo) patch.chartRepo = chartRepo.value;
  if (chartVersion.value.trim() !== props.comp.spec.chartVersion) patch.chartVersion = chartVersion.value;
  if (repositoryUrl.value.trim() !== (props.comp.repositoryUrl ?? '')) patch.repositoryUrl = repositoryUrl.value;
  if (Object.keys(patch).length) emit('source', patch);
}

const MODES: { id: QuestionsMode; label: string; help: string }[] = [
  { id: 'blueprint', label: 'Blueprint questions', help: 'The questions below are embedded in the blueprint and replace the chart’s own.' },
  { id: 'chart', label: 'Chart’s questions', help: 'Nothing is embedded: AI Factory shows the chart’s questions.yaml, or YAML only if it has none.' },
  { id: 'yaml', label: 'YAML only', help: 'An empty questions list: AI Factory shows only the YAML editor for this component.' },
];
const modeHelp = computed(() => MODES.find((m) => m.id === props.comp.mode)?.help);

// Blueprint values editor.
const valuesOpen = ref(false);
const valuesText = ref('');
const valuesError = ref('');
function openValues() {
  valuesText.value = valuesToYaml(props.comp.spec.values);
  valuesError.value = '';
  valuesOpen.value = true;
}
function saveValues() {
  try {
    emit('values', parseValuesMap(valuesText.value));
    valuesOpen.value = false;
  } catch (e) {
    valuesError.value = e instanceof Error ? e.message : String(e);
  }
}
const confirmRemove = ref(false);
</script>

<template>
  <div class="component-panel">
    <div class="head">
      <img v-if="meta?.icon" :src="meta.icon" alt="" class="icon" referrerpolicy="no-referrer" />
      <span v-else class="icon glyph" aria-hidden="true">{{ comp.spec.chartName.slice(0, 1).toUpperCase() }}</span>
      <div class="meta">
        <span class="kicker">Component {{ index + 1 }} of {{ total }}</span>
        <strong>{{ comp.spec.chartName }}</strong>
        <span class="muted small">
          {{ comp.spec.chartRepo || 'no ClusterRepo' }} · chart {{ comp.spec.chartVersion }}<template v-if="meta?.appVersion"> · app {{ meta.appVersion }}</template>
        </span>
        <span v-if="comp.local && comp.status === 'ready'" class="local-tag small mono" :title="`Read from the local folder ${localLabel}`">📁 {{ localLabel }}</span>
      </div>
      <div class="order">
        <button class="btn icon" :disabled="index === 0" aria-label="Move component left" @click="emit('move', -1)">←</button>
        <button class="btn icon" :disabled="index === total - 1" aria-label="Move component right" @click="emit('move', 1)">→</button>
      </div>
    </div>

    <p v-if="comp.status === 'loading'" class="loading muted" role="status"><span class="spinner" /> Loading {{ comp.spec.chartName }} {{ comp.spec.chartVersion }}…</p>
    <div v-else-if="comp.status === 'error'" class="error-box" role="alert">
      <p>{{ comp.error }}</p>
      <div v-if="credsNeeded && repo" class="creds">
        <strong>Use credentials from a Kubernetes Secret</strong>
        <SecretPicker :repo="repo" @changed="(r) => emit('repoChanged', r)" />
      </div>
      <span class="row">
        <button class="btn small" @click="emit('retry')">Try again</button>
        <button v-if="canWriteFolders" class="btn small" @click="chooseFolder">Open a charts folder…</button>
        <label v-else class="btn small">
          Open a charts folder…
          <input type="file" webkitdirectory class="sr-only" @change="folderInput" />
        </label>
      </span>
    </div>

    <details class="source" :open="sourceOpen" @toggle="sourceOpen = ($event.target as HTMLDetailsElement).open">
      <summary>Chart source</summary>
      <form class="grid" @submit.prevent="applySource">
        <label class="field">
          <span>ClusterRepo</span>
          <input v-model.trim="chartRepo" list="cp-repos" placeholder="application-collection" @change="applySource" />
          <datalist id="cp-repos">
            <option v-for="r in repoNames" :key="r" :value="r" />
          </datalist>
        </label>
        <label class="field">
          <span>Chart version</span>
          <input v-model.trim="chartVersion" @change="applySource" />
        </label>
        <label class="field span2">
          <span>Download from <span class="muted">(optional)</span></span>
          <input v-model.trim="repositoryUrl" placeholder="https://charts.example.com, oci://registry/charts or https://github.com/org/repo.git#branch" @change="applySource" />
          <small class="muted">
            <template v-if="repoKnown && !repositoryUrl">
              Downloaded through this server's <strong>{{ comp.spec.chartRepo }}</strong> repository<template v-if="repo?.secretRef">
                with the credentials in Secret <code>{{ repo.secretRef.namespace }}/{{ repo.secretRef.name }}</code></template>.
            </template>
            <template v-else>Where this tool downloads the chart; add <code>#branch</code> to a Git URL for a branch other than the default. The blueprint keeps only the ClusterRepo name.</template>
          </small>
        </label>
      </form>
      <div class="folders">
        <span class="label-sm">Local chart folders</span>
        <ul v-if="folders.length" class="folder-list">
          <li v-for="f in folders" :key="f">
            <span class="mono">📁 {{ f }}</span>
            <button class="btn icon" :aria-label="`Stop using ${f}`" title="Stop using this folder" @click="emit('removeFolder', f)">×</button>
          </li>
        </ul>
        <small class="muted">
          Charts in these folders with the same name and version are used instead of downloading them, and you can save their
          questions.yaml back. A folder can hold one chart or many (for example <code>charts/&lt;name&gt;/&lt;version&gt;/</code>).
        </small>
        <button v-if="canWriteFolders" class="btn small" @click="chooseFolder">Add a charts folder…</button>
        <label v-else class="btn small">
          Add a charts folder…
          <input type="file" webkitdirectory class="sr-only" @change="folderInput" />
        </label>
        <p v-if="folderError" class="error-box">{{ folderError }}</p>
      </div>
    </details>

    <div class="mode-block">
      <span class="label">Install form</span>
      <div class="segmented" role="radiogroup" aria-label="Install form">
        <button v-for="m in MODES" :key="m.id" role="radio" :aria-checked="comp.mode === m.id" :class="{ on: comp.mode === m.id }" @click="emit('mode', m.id)">
          {{ m.label }}
        </button>
      </div>
      <small class="muted">{{ modeHelp }}</small>
      <button v-if="comp.chart?.questionsYaml && comp.mode !== 'chart'" class="link" @click="emit('chartQuestions')">Load the chart’s own questions instead</button>
    </div>

    <div class="values-row">
      <span>
        <strong>Blueprint values</strong>
        <span class="muted small"> · {{ valueCount ? `sets ${valueCount} value${valueCount === 1 ? '' : 's'}` : 'chart defaults' }}</span>
      </span>
      <button class="btn small" @click="openValues">Edit values</button>
    </div>

    <div class="remove-row">
      <template v-if="confirmRemove">
        <span class="muted small">Remove {{ comp.spec.chartName }} from the blueprint?</span>
        <button class="btn small danger" @click="emit('remove')">Remove</button>
        <button class="btn small" @click="confirmRemove = false">Keep</button>
      </template>
      <button v-else class="link danger-link" :disabled="total < 2" :title="total < 2 ? 'A blueprint needs at least one component' : ''" @click="confirmRemove = true">
        Remove component
      </button>
    </div>

    <Modal v-if="valuesOpen" :title="`${comp.spec.chartName} values in the blueprint`" wide @close="valuesOpen = false">
      <p class="muted small">
        These are the component's <code>values</code>: the defaults every install starts from. They are layered over the chart's values.yaml
        (maps merge, lists are replaced). Put anything a deployment needs here; questions only change what people are asked.
      </p>
      <textarea v-model="valuesText" class="mono values-text" rows="18" spellcheck="false" aria-label="Component values (YAML)" />
      <p v-if="valuesError" class="error-box">{{ valuesError }}</p>
      <template #footer>
        <button class="btn" @click="valuesOpen = false">Cancel</button>
        <button class="btn primary" @click="saveValues">Apply values</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.component-panel {
  display: grid;
  gap: 10px;
}
.head {
  display: flex;
  gap: 10px;
  align-items: center;
}
.icon {
  width: 36px;
  height: 36px;
  object-fit: contain;
  flex: none;
}
.glyph {
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: #0c322c;
  color: #90ebcd;
  font-weight: 600;
}
.meta {
  flex: 1;
  display: grid;
  min-width: 0;
}
.meta strong {
  font-size: 15px;
}
.kicker {
  font-size: 11px;
  color: var(--rqg-muted);
}
.small {
  font-size: 12px;
}
.order {
  display: flex;
}
.loading {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}
.spinner {
  width: 14px;
  height: 14px;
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
.error-box p {
  margin: 0 0 6px;
}
.source summary {
  cursor: pointer;
  font-weight: 600;
  font-size: 13.5px;
}
.grid {
  display: grid;
  grid-template-columns: 1fr 110px;
  gap: 8px;
  margin-top: 8px;
}
.grid .field {
  margin: 0;
}
.span2 {
  grid-column: span 2;
}
.mode-block {
  display: grid;
  gap: 6px;
}
.label {
  font-weight: 600;
  font-size: 13.5px;
}
.segmented {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  border: 1px solid var(--rqg-border);
  border-radius: var(--rqg-radius);
  overflow: hidden;
}
.segmented button {
  border: 0;
  border-right: 1px solid var(--rqg-border);
  background: var(--rqg-surface);
  color: var(--rqg-text);
  padding: 6px 4px;
  font-size: 12.5px;
  cursor: pointer;
}
.segmented button:last-child {
  border-right: 0;
}
.segmented button.on {
  background: var(--rqg-primary);
  color: var(--rqg-primary-text);
  font-weight: 600;
}
.link {
  border: 0;
  background: none;
  padding: 0;
  color: var(--rqg-link);
  cursor: pointer;
  justify-self: start;
  font-size: 12.5px;
}
.values-row,
.remove-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.remove-row {
  justify-content: flex-start;
}
.danger-link {
  color: var(--rqg-error);
}
.danger-link:disabled {
  color: var(--rqg-muted);
  cursor: not-allowed;
}
.btn.danger {
  border-color: var(--rqg-error);
  color: var(--rqg-error);
}
.values-text {
  width: 100%;
  font-size: 12.5px;
  resize: vertical;
}
code {
  font-family: var(--rqg-mono);
}
.creds {
  display: grid;
  gap: 6px;
  margin: 8px 0;
  padding: 8px;
  border-radius: var(--rqg-radius);
  background: var(--rqg-surface);
  color: var(--rqg-text);
  font-size: 12.5px;
}
.row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.local-tag {
  color: var(--rqg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.folders {
  display: grid;
  gap: 6px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--rqg-border);
}
.folders .btn {
  justify-self: start;
}
.label-sm {
  font-weight: 600;
  font-size: 12.5px;
}
.folder-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 2px;
  font-size: 12.5px;
}
.folder-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
</style>
