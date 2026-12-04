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
  /** spec.source: where AI Factory lists it. */
  source?: string;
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
/**
 * Labels and annotations that tie a Blueprint to whoever installed the original: the AI Factory chart's bundled
 * catalog, Helm, Fleet. A copy that keeps them is listed and cleaned up as theirs, so it can vanish on the next sync.
 */
const MANAGED = /^(ai-factory\.suse\.com\/(source|catalog)|app\.kubernetes\.io\/|helm\.sh\/|meta\.helm\.sh\/|control-plane$|objectset\.rio\.cattle\.io\/|fleet\.cattle\.io\/|kubectl\.kubernetes\.io\/)/;
const managedKeys = (yaml: string) => {
  const found = new Set<string>();
  const docs = parseAllDocuments(yaml);
  if (!Array.isArray(docs)) return [];
  for (const d of docs) {
    if (d.get('kind') !== 'Blueprint') continue;
    for (const field of ['labels', 'annotations']) {
      const m = d.getIn(['metadata', field]) as { items?: { key: { value?: unknown } }[] } | undefined;
      for (const it of m?.items ?? []) if (MANAGED.test(String(it.key?.value))) found.add(String(it.key.value));
    }
  }
  return [...found];
};
const stripped = computed(() => {
  try {
    return managedKeys(props.yaml);
  } catch {
    return [];
  }
});

/** The Blueprint as installed: under the chosen name, without another installer's labels. Formatting stays. */
function prepared(yaml: string, name: string): string {
  if (name === props.name && !stripped.value.length) return yaml;
  const docs = parseAllDocuments(yaml);
  if (!Array.isArray(docs)) return yaml;
  for (const d of docs) {
    if (d.get('kind') !== 'Blueprint') continue;
    d.setIn(['metadata', 'name'], name);
    for (const field of ['labels', 'annotations']) {
      for (const k of stripped.value) if (d.hasIn(['metadata', field, k])) d.deleteIn(['metadata', field, k]);
      const left = d.getIn(['metadata', field]) as { items?: unknown[] } | undefined;
      if (left && left.items?.length === 0) d.deleteIn(['metadata', field]);
    }
  }
  return docs.map((d) => d.toString()).join('');
}
/** a > b for semver-ish versions (numeric parts; a prerelease sorts before its release). */
function newer(a: string, b: string): boolean {
  const parse = (v: string) => {
    const [core, pre] = v.split('+')[0].split('-', 2);
    return { n: core.split('.').map((x) => Number(x) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.n[i] ?? 0) !== (y.n[i] ?? 0)) return (x.n[i] ?? 0) > (y.n[i] ?? 0);
  if (!x.pre !== !y.pre) return !x.pre;
  return (x.pre ?? '') > (y.pre ?? '');
}
/** Versions of this blueprint on the cluster that AI Factory would offer instead of this one. */
const newerVersions = computed(() => (check.value?.otherVersions ?? []).filter((o) => newer(o.version, props.version)));

const yamlToInstall = () => prepared(props.yaml, installName.value);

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
          <li v-if="newerVersions.length" class="warn">
            The cluster has a newer version of this blueprint ({{ newerVersions.map((o) => `${o.version}: ${o.name}`).join(', ') }}). AI Factory
            installs the newest version unless you pick another, so raise the version (Blueprint details, ✎) or delete the newer one.
          </li>
          <li v-if="stripped.length" class="muted">
            Leaves out labels from the original's installer (<code>{{ stripped.join(', ') }}</code>), so AI Factory, Helm and Fleet
            don't treat this Blueprint as theirs and remove it on their next sync.
          </li>
          <li v-if="source === 'SUSE' || source === 'Nvidia' || source === 'Partner'" class="muted">
            Source is {{ source }}: AI Factory lists it with the {{ source }} blueprints. Use Custom (Blueprint details, ✎) to keep your own
            blueprints apart.
          </li>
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
