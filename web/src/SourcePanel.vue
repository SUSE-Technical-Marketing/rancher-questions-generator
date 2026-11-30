<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import type { ChartRef, ChartSummary, GitChart, LoadedChart, RepositoryInfo } from '@rqg/core';
import { httpSource as source } from './api';

const emit = defineEmits<{ loaded: [chart: LoadedChart, ref: ChartRef] }>();

type Tab = 'repo' | 'url' | 'git' | 'upload';
const tab = ref<Tab>('url');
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

async function load(ref: Exclude<ChartRef, { kind: 'upload' }>) {
  await run(async () => emit('loaded', await source.load(ref), ref));
}

// Direct URL
const url = ref('');

// Repository
const repos = ref<RepositoryInfo[]>([]);
const repo = ref('');
const repoUrl = ref('');
const charts = ref<ChartSummary[]>([]);
const chartFilter = ref('');
const chart = ref('');
const versions = ref<string[]>([]);
const version = ref('');
const repoRef = computed(() => (repo.value === '__url' ? { repositoryUrl: repoUrl.value } : { repository: repo.value }));
const filteredCharts = computed(() => {
  const f = chartFilter.value.toLowerCase();
  return charts.value.filter((c) => !f || c.name.toLowerCase().includes(f) || c.description?.toLowerCase().includes(f)).slice(0, 200);
});

onMounted(() =>
  run(async () => {
    repos.value = await source.listRepositories();
  }),
);

async function browse() {
  charts.value = [];
  chart.value = '';
  versions.value = [];
  await run(async () => {
    charts.value = await source.listCharts(repoRef.value);
  });
}
watch(repo, (r) => {
  if (r && r !== '__url') browse();
});

async function pickChart(name: string) {
  chart.value = name;
  versions.value = charts.value.find((c) => c.name === name)?.versions ?? [];
  version.value = versions.value[0] ?? '';
  if (!versions.value.length) {
    await run(async () => {
      versions.value = await source.chartVersions(repoRef.value, name);
      version.value = versions.value[0] ?? '';
    });
  }
}

// Git
const gitUrl = ref('');
const gitRef = ref('');
const gitCharts = ref<GitChart[]>();
async function findGitCharts() {
  gitCharts.value = undefined;
  await run(async () => {
    gitCharts.value = await source.listGitCharts(gitUrl.value, gitRef.value);
  });
}

// Upload
async function upload(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  await run(async () => emit('loaded', await source.upload(file), { kind: 'upload', fileName: file.name }));
  (e.target as HTMLInputElement).value = '';
}

const TABS: [Tab, string][] = [
  ['url', 'URL'],
  ['repo', 'Repository'],
  ['git', 'Git'],
  ['upload', 'Upload'],
];
</script>

<template>
  <section class="source-panel" :aria-busy="busy">
    <div class="tabs" role="tablist" aria-label="Chart source">
      <button v-for="[id, label] in TABS" :key="id" role="tab" :aria-selected="tab === id" :class="{ active: tab === id }" @click="tab = id">
        {{ label }}
      </button>
    </div>

    <form v-if="tab === 'url'" @submit.prevent="load({ kind: 'url', url })">
      <label class="field">
        <span>Chart URL</span>
        <input v-model.trim="url" placeholder="https://…/chart-1.0.0.tgz or oci://registry/chart:1.0.0" required />
      </label>
      <small class="muted">A .tgz link, a GitHub file link, an <code>oci://</code> reference, or a GitHub/GitLab folder link.</small>
      <button class="btn primary" :disabled="busy || !url">Load chart</button>
    </form>

    <div v-else-if="tab === 'repo'" class="repo">
      <label class="field">
        <span>Repository</span>
        <select v-model="repo">
          <option value="" disabled>Choose a repository…</option>
          <option v-for="r in repos" :key="r.name" :value="r.name" :disabled="r.needsCredentials">
            {{ r.name }}{{ r.needsCredentials ? ' (needs credentials)' : r.authenticated ? ' 🔒' : '' }}
          </option>
          <option value="__url">Another Helm repository URL…</option>
        </select>
      </label>
      <form v-if="repo === '__url'" class="inline" @submit.prevent="browse">
        <input v-model.trim="repoUrl" placeholder="https://charts.example.com" aria-label="Helm repository URL" required />
        <button class="btn" :disabled="busy || !repoUrl">Browse</button>
      </form>
      <template v-if="charts.length">
        <input v-model="chartFilter" type="search" placeholder="Filter charts…" aria-label="Filter charts" />
        <ul class="charts">
          <li v-for="c in filteredCharts" :key="c.name">
            <button :class="{ active: chart === c.name }" @click="pickChart(c.name)">
              <strong>{{ c.name }}</strong>
              <span v-if="c.description" class="muted">{{ c.description }}</span>
            </button>
          </li>
        </ul>
      </template>
      <form v-if="chart" class="inline" @submit.prevent="load({ kind: 'repo', ...repoRef, chart, version })">
        <select v-model="version" aria-label="Chart version">
          <option v-for="v in versions" :key="v" :value="v">{{ v }}</option>
        </select>
        <button class="btn primary" :disabled="busy">Load {{ chart }}</button>
      </form>
    </div>

    <div v-else-if="tab === 'git'">
      <form @submit.prevent="findGitCharts">
        <label class="field">
          <span>Git repository</span>
          <input v-model.trim="gitUrl" placeholder="https://github.com/org/repo" required />
        </label>
        <label class="field">
          <span>Branch or tag <span class="muted">(optional)</span></span>
          <input v-model.trim="gitRef" placeholder="main" />
        </label>
        <button class="btn" :disabled="busy || !gitUrl">Find charts</button>
      </form>
      <p v-if="gitCharts && !gitCharts.length" class="muted">No charts found in this repository.</p>
      <ul v-if="gitCharts?.length" class="charts">
        <li v-for="c in gitCharts" :key="c.path">
          <button @click="load({ kind: 'git', url: gitUrl, ref: gitRef, path: c.path })">
            <strong>{{ c.name }} <span class="muted">{{ c.version }}</span></strong>
            <span class="muted mono">{{ c.path }}</span>
          </button>
        </li>
      </ul>
    </div>

    <div v-else class="upload">
      <label class="btn">
        Choose a chart archive (.tgz)…
        <input type="file" accept=".tgz,.tar.gz,application/gzip" class="sr-only" @change="upload" />
      </label>
    </div>

    <p v-if="busy" class="muted" role="status">Loading…</p>
    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.source-panel {
  display: grid;
  gap: 10px;
}
.tabs {
  display: flex;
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
form {
  display: grid;
  gap: 8px;
}
form .field {
  margin: 0;
}
.inline {
  grid-template-columns: 1fr auto;
}
.repo {
  display: grid;
  gap: 8px;
}
.charts {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 240px;
  overflow: auto;
  border: 1px solid var(--rqg-border);
  border-radius: var(--rqg-radius);
}
.charts button {
  display: grid;
  width: 100%;
  text-align: left;
  border: 0;
  border-bottom: 1px solid var(--rqg-border);
  background: none;
  padding: 6px 8px;
  cursor: pointer;
  gap: 2px;
}
.charts button span {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.charts button:hover,
.charts button.active {
  background: var(--rqg-selected);
}
.upload {
  padding: 16px 0;
}
code {
  font-family: var(--rqg-mono);
}
</style>
