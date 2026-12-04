<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { usePlatform, type GitBlueprint } from './platform';
import { listFolderBlueprints, listFolderCharts, type FolderBlueprint } from '@rqg/core';
import { canOpenFiles, canWriteFolders, fileIn, folderFromInput, openYamlFile, pickFolder, type PickedFolder, type YamlFileHandle } from './localFolder';

export interface ImportOrigin {
  label: string;
  fileName?: string;
}
const emit = defineEmits<{ imported: [text: string, origin: ImportOrigin, handle?: YamlFileHandle, folder?: PickedFolder] }>();

const platform = usePlatform();
const git = platform.gitBlueprints;
const inCluster = platform.clusterBlueprints;

type Tab = 'cluster' | 'catalog' | 'git' | 'url' | 'folder' | 'local';
const tab = ref<Tab>(inCluster ? 'cluster' : git ? 'catalog' : 'folder');
const busy = ref(false);
const error = ref('');

async function run(fn: () => Promise<void>) {
  busy.value = true;
  error.value = '';
  try {
    await fn();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

/** Public blueprint catalogs. */
const CATALOGS = [
  {
    id: 'suse',
    name: 'SUSE AI Factory',
    description: 'Blueprints bundled with SUSE AI Factory',
    url: 'https://github.com/SUSE/aif/tree/main/charts/aif-operator/files/blueprints',
  },
  {
    id: 'partners',
    name: 'Partner blueprints',
    description: 'Contributed by SUSE partners',
    url: 'https://github.com/suse/partner-blueprints',
  },
];

// Blueprints found in a Git repository or a local folder.
const listed = ref<{ url: string; ref?: string; blueprints: (GitBlueprint | FolderBlueprint)[]; folder?: PickedFolder; charts?: number; cluster?: boolean }>();
const catalogId = ref<string>();
const filter = ref('');

async function browse(url: string, ref?: string, id?: string) {
  catalogId.value = id;
  listed.value = undefined;
  filter.value = '';
  await run(async () => {
    const res = await git!.list(url, ref);
    listed.value = { url, ref, blueprints: res.blueprints };
  });
}

const vparts = (v: string) => v.split(/[.+-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
function newer(a: string, b: string) {
  const x = vparts(a);
  const y = vparts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (typeof x[i] === 'number' && typeof y[i] === 'number') return (y[i] as number) - (x[i] as number);
    return String(y[i] ?? '').localeCompare(String(x[i] ?? ''));
  }
  return 0;
}

/** Versions of the same blueprint shown as one card, newest first. */
const groups = computed(() => {
  const f = filter.value.trim().toLowerCase();
  const byName = new Map<string, (GitBlueprint | FolderBlueprint)[]>();
  for (const b of listed.value?.blueprints ?? []) {
    if (f && ![b.displayName, b.description, b.path, ...b.charts].some((s) => s?.toLowerCase().includes(f))) continue;
    const key = b.displayName || b.path;
    byName.set(key, [...(byName.get(key) ?? []), b]);
  }
  return [...byName.entries()].map(([name, versions]) => ({ name, versions: versions.sort((a, b) => newer(a.version, b.version)) }));
});
const selectedVersion = ref<Record<string, string>>({});
const pick = (g: { name: string; versions: (GitBlueprint | FolderBlueprint)[] }) => g.versions.find((v) => v.path === selectedVersion.value[g.name]) ?? g.versions[0];

const repoLabel = (url: string) =>
  url
    .replace(/^https?:\/\//, '')
    .replace(/\.git$/, '')
    .replace(/\/tree\/[^/]+/, '');

async function importGit(b: GitBlueprint | FolderBlueprint) {
  const l = listed.value!;
  if (l.folder) return importFromFolder(l.folder, b);
  if (l.cluster) return importFromCluster(b);
  await run(async () => {
    // The listing resolves tree links; load the file from the same repository.
    const m = l.url.match(/^(https?:\/\/(?:github|gitlab)\.com\/[^/]+\/[^/]+?)(?:\.git)?(?:\/(?:-\/)?tree\/([^/]+).*)?$/);
    const repo = m ? `${m[1]}.git` : l.url;
    const ref = l.ref || m?.[2] || undefined;
    const text = await git!.load({ git: { url: repo, ref, path: b.path } });
    emit('imported', text, { label: `${repoLabel(l.url).split('/').slice(0, 3).join('/')}/${b.path}`, fileName: b.path.split('/').pop() });
  });
}

// Git
const gitUrl = ref('');
const gitRef = ref('');

// URL
const url = ref('');
async function importUrl() {
  await run(async () => {
    const text = await git!.load({ url: url.value });
    emit('imported', text, { label: url.value, fileName: url.value.split('/').pop()?.split('?')[0] });
  });
}

// Blueprints installed in the cluster (Rancher extension).
async function browseCluster() {
  listed.value = undefined;
  filter.value = '';
  await run(async () => {
    const list = await inCluster!.list();
    listed.value = { url: 'this cluster', cluster: true, blueprints: list.map((b) => ({ ...b, path: b.name })) };
  });
}
async function importFromCluster(b: GitBlueprint | FolderBlueprint) {
  await run(async () => {
    const text = await inCluster!.load(b.path);
    emit('imported', text, { label: `Cluster: ${b.path}`, fileName: `${b.path}.yaml` });
  });
}
watch(
  tab,
  (t) => {
    if (t === 'cluster' && !listed.value?.cluster) void browseCluster();
  },
  { immediate: true },
);

// A local folder: blueprints and, often, the charts they use.
async function openFolder(folder: PickedFolder | undefined) {
  if (!folder) return;
  listed.value = undefined;
  filter.value = '';
  const [blueprints, charts] = await Promise.all([listFolderBlueprints(folder.files), listFolderCharts(folder.files)]);
  if (!blueprints.length) throw new Error(`No Blueprints (kind: Blueprint) found in ${folder.name}.`);
  listed.value = { url: `Local folder: ${folder.name}`, blueprints, folder, charts: charts.length };
}
const chooseFolder = () => run(async () => openFolder(await pickFolder('blueprints')));
const folderInput = (e: Event) =>
  run(async () => {
    const input = e.target as HTMLInputElement;
    const folder = input.files ? folderFromInput(input.files, 'blueprints') : undefined;
    input.value = '';
    await openFolder(folder);
  });
async function importFromFolder(folder: PickedFolder, b: GitBlueprint | FolderBlueprint) {
  await run(async () => {
    const text = await folder.files.get(b.path)!.text();
    const handle = folder.root ? await fileIn(folder.root, b.path) : undefined;
    emit('imported', text, { label: `Local folder: ${folder.name}/${b.path}`, fileName: b.path.split('/').pop() }, handle, folder);
  });
}

// This computer
const pasted = ref('');
async function chooseFile() {
  await run(async () => {
    const f = await openYamlFile();
    if (f) emit('imported', f.text, { label: `Local file: ${f.name}`, fileName: f.name }, f.handle);
  });
}
async function fileInput(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  await run(async () => emit('imported', await file.text(), { label: `Local file: ${file.name}`, fileName: file.name }));
}
function importPasted() {
  error.value = '';
  emit('imported', pasted.value, { label: 'Pasted YAML' });
}

const TABS = ([
  ['cluster', 'Cluster', !!inCluster],
  ['catalog', 'Catalogs', !!git],
  ['git', 'Git', !!git],
  ['url', 'URL', !!git],
  ['folder', 'Folder', true],
  ['local', 'File', true],
] as [Tab, string, boolean][]).filter(([, , on]) => on);
defineExpose({ setError: (msg: string) => (error.value = msg) });
</script>

<template>
  <section class="bp-source" :aria-busy="busy">
    <div class="tabs" role="tablist" aria-label="Blueprint source">
      <button v-for="[id, label] in TABS" :key="id" role="tab" :aria-selected="tab === id" :class="{ active: tab === id }" @click="tab = id">
        {{ label }}
      </button>
    </div>

    <div v-if="tab === 'cluster'" class="local">
      <small class="muted">Blueprints installed in AI Factory. Import one to edit its questions, then install it back.</small>
      <button class="btn small" :disabled="busy" @click="browseCluster">Refresh</button>
    </div>

    <div v-else-if="tab === 'catalog'" class="catalogs">
      <button
        v-for="c in CATALOGS"
        :key="c.id"
        class="catalog"
        :class="{ active: catalogId === c.id }"
        :disabled="busy"
        @click="browse(c.url, undefined, c.id)"
      >
        <strong>{{ c.name }}</strong>
        <span class="muted">{{ c.description }}</span>
      </button>
    </div>

    <form v-else-if="tab === 'git'" @submit.prevent="browse(gitUrl, gitRef)">
      <label class="field">
        <span>Git repository or folder</span>
        <input v-model.trim="gitUrl" placeholder="https://github.com/org/repo/tree/main/blueprints" required />
      </label>
      <label class="field">
        <span>Branch or tag <span class="muted">(optional)</span></span>
        <input v-model.trim="gitRef" placeholder="main" />
      </label>
      <button class="btn" :disabled="busy || !gitUrl">Find blueprints</button>
    </form>

    <form v-else-if="tab === 'url'" @submit.prevent="importUrl">
      <label class="field">
        <span>Blueprint URL</span>
        <input v-model.trim="url" placeholder="https://github.com/org/repo/blob/main/my-blueprint-1.0.0.yaml" required />
      </label>
      <small class="muted">A raw YAML link or a GitHub file link.</small>
      <button class="btn primary" :disabled="busy || !url">Import blueprint</button>
    </form>

    <div v-else-if="tab === 'folder'" class="local">
      <button v-if="canWriteFolders" class="btn primary" :disabled="busy" @click="chooseFolder">Open folder…</button>
      <label v-else class="btn primary">
        Open folder…
        <input type="file" webkitdirectory class="sr-only" @change="folderInput" />
      </label>
      <small class="muted">
        A folder with blueprints, such as a catalog repository. Charts in the same folder (for example a <code>charts/</code> folder
        next to <code>blueprints/</code>) are used for the components instead of downloading them. Charts somewhere else? Add their
        folder after importing. Files are read in your browser, not uploaded.
        <template v-if="canWriteFolders">You can save the blueprint and each chart's questions.yaml straight back.</template>
      </small>
    </div>

    <div v-else class="local">
      <button v-if="canOpenFiles" class="btn primary" :disabled="busy" @click="chooseFile">Open blueprint file…</button>
      <label v-else class="btn primary">
        Open blueprint file…
        <input type="file" accept=".yaml,.yml" class="sr-only" @change="fileInput" />
      </label>
      <small class="muted">
        Read in your browser, not uploaded.
        <template v-if="canOpenFiles">You can save the blueprint straight back to the file.</template>
      </small>
      <label class="field">
        <span>Or paste a Blueprint</span>
        <textarea v-model="pasted" class="mono paste" rows="6" placeholder="apiVersion: ai-factory.suse.com/v1alpha1&#10;kind: Blueprint&#10;…" />
      </label>
      <button class="btn" :disabled="!pasted.trim()" @click="importPasted">Import pasted YAML</button>
    </div>

    <template v-if="listed && (listed.folder ? tab === 'folder' : listed.cluster ? tab === 'cluster' : tab === 'catalog' || tab === 'git')">
      <div class="list-head">
        <span class="muted">
          {{ listed.blueprints.length }} blueprint{{ listed.blueprints.length === 1 ? '' : 's' }} in {{ repoLabel(listed.url) }}<template v-if="listed.folder">,
            {{ listed.charts ? `${listed.charts} chart${listed.charts === 1 ? '' : 's'}` : 'no charts' }}</template>
        </span>
        <input v-if="listed.blueprints.length > 4" v-model="filter" type="search" placeholder="Filter…" aria-label="Filter blueprints" />
      </div>
      <p v-if="!listed.blueprints.length" class="muted">No Blueprints (kind: Blueprint) found here.</p>
      <ul class="cards">
        <li v-for="g in groups" :key="g.name" class="bp-card">
          <div class="bp-title">
            <strong>{{ g.name }}</strong>
            <span v-if="pick(g).source" class="badge">{{ pick(g).source }}</span>
            <span v-if="pick(g).questions" class="badge q" :title="`${pick(g).questions} component(s) have questions`">questions</span>
          </div>
          <p v-if="pick(g).description" class="desc muted">{{ pick(g).description }}</p>
          <div class="chips">
            <span v-for="c in pick(g).charts" :key="c" class="chip mono">{{ c }}</span>
          </div>
          <div class="bp-actions">
            <select
              v-if="g.versions.length > 1"
              :value="pick(g).path"
              :aria-label="`${g.name} version`"
              @change="selectedVersion[g.name] = ($event.target as HTMLSelectElement).value"
            >
              <option v-for="v in g.versions" :key="v.path" :value="v.path">{{ v.version }}</option>
            </select>
            <span v-else class="muted mono">{{ g.versions[0].version }}</span>
            <button class="btn small primary" :disabled="busy" @click="importGit(pick(g))">Import</button>
          </div>
        </li>
      </ul>
    </template>

    <p v-if="busy" class="muted" role="status">
      {{ tab === 'folder' ? 'Reading the folder…' : 'Loading… cloning a repository can take a few seconds.' }}
    </p>
    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.bp-source {
  display: grid;
  gap: 10px;
  min-height: 0;
}
.tabs {
  display: flex;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--rqg-border);
}
.tabs button {
  border: 0;
  background: none;
  padding: 6px 10px;
  border-bottom: 2px solid transparent;
  cursor: pointer;
  color: var(--rqg-muted);
}
.tabs button.active {
  border-bottom-color: var(--rqg-accent);
  color: var(--rqg-text);
  font-weight: 600;
}
form,
.local {
  display: grid;
  gap: 8px;
}
form .field,
.local .field {
  margin: 0;
}
.local .btn {
  justify-self: start;
}
.paste {
  resize: vertical;
  font-size: 12px;
}
.catalogs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.catalog {
  display: grid;
  gap: 2px;
  text-align: left;
  padding: 10px;
  border-radius: var(--rqg-radius);
  border: 1px solid var(--rqg-border);
  background: var(--rqg-surface-2);
  cursor: pointer;
  color: var(--rqg-text);
}
.catalog span {
  font-size: 12px;
}
.catalog:hover:not(:disabled),
.catalog.active {
  border-color: var(--rqg-accent);
  background: var(--rqg-selected);
}
.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
}
.list-head input {
  max-width: 140px;
}
.cards {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
  max-height: 46vh;
  overflow: auto;
}
.bp-card {
  border: 1px solid var(--rqg-border);
  border-radius: var(--rqg-radius);
  padding: 10px;
  display: grid;
  gap: 6px;
  background: var(--rqg-surface);
}
.bp-card:hover {
  border-color: var(--rqg-accent);
}
.bp-title {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.badge.q {
  border-color: var(--rqg-accent);
}
.desc {
  margin: 0;
  font-size: 12.5px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.chip {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 10px;
  background: var(--rqg-surface-2);
  border: 1px solid var(--rqg-border);
}
.bp-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bp-actions select {
  width: auto;
}
</style>
