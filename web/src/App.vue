<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { serializeProject, TEMPLATES, type ChartRef, type LoadedChart } from '@rqg/core';
import { FormPreview, QuestionEditor, QuestionList, ValuesTree, linkedCopies, locate, sectionOf, stripIds } from '@rqg/ui';
import SourcePanel from './SourcePanel.vue';
import logo from './assets/suse-logo-dark.svg';
import { serverVersion } from './api';
import { createStore } from './store';
import {
  canWriteFolders,
  chartDir,
  ensureWritable,
  existingQuestionsFile,
  pickFolder,
  recallChartDir,
  rememberChartDir,
  writeQuestions,
  type ChartDirHandle,
} from './localFolder';

const store = createStore();
const { state } = store;

const rightTab = ref<'edit' | 'preview' | 'yaml'>('edit');
const sourceOpen = ref(!state.chart);
const toast = ref('');
const version = ref<string>();
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function say(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 3500);
}

const selected = computed(() => (state.selected ? locate(state.questions, state.selected) : undefined));
const selectedQ = computed(() => (selected.value ? selected.value.list[selected.value.index] : undefined));
const selectedIssues = computed(() => store.issues.value.filter((i) => selectedQ.value && i.variable === selectedQ.value.variable));
const errorCount = computed(() => store.issues.value.filter((i) => i.level === 'error').length);
const warningCount = computed(() => store.issues.value.filter((i) => i.level === 'warning').length);
const groups = computed(() => store.sections.value);
const editSection = ref<{ name: string; seq: number }>();
let editSeq = 0;
function addSection() {
  editSection.value = { name: store.addSection(), seq: ++editSeq };
}
const linkedSections = computed(() => {
  const q = selectedQ.value;
  if (!q) return [];
  return [...new Set(linkedCopies(state.questions, q).map((c) => {
    const loc = locate(state.questions, c._id);
    return loc?.parent ? sectionOf(loc.parent) : sectionOf(c);
  }))];
});
function pin(id: string) {
  if (store.pin(id)) say(`Also shown on ${store.top.value}. Edits stay in sync.`);
}
const variables = computed(() => [...store.values.value.byPath.keys()]);
const parents = computed(() =>
  state.questions.filter((q) => q._id !== state.selected).map((q) => ({ id: q._id, label: `${q.label || q.variable} (${q.variable})` })),
);
const plain = computed(() => stripIds(state.questions));

// The chart folder questions.yaml is saved into (Chrome/Edge only), remembered across reloads.
const chartFolder = shallowRef<ChartDirHandle>();
const confirmReplace = ref<string>();
const fromFolder = computed(() => state.source?.kind === 'folder');
const folderLabel = computed(() => (state.source?.kind === 'folder' ? [state.source.folder, state.source.path].filter(Boolean).join('/') : ''));

async function saveToFolder(confirmed = false) {
  confirmReplace.value = undefined;
  try {
    let dir = chartFolder.value;
    if (!dir) {
      // Lost after a reload without stored access: ask for the chart folder again.
      const picked = await pickFolder();
      if (!picked?.root) return;
      const src = state.source?.kind === 'folder' ? state.source : undefined;
      dir = picked.files.has('Chart.yaml') ? picked.root : src && picked.name === src.folder ? await chartDir(picked.root, src.path) : undefined;
      if (!dir) {
        say(`Choose the folder that contains ${state.chart?.metadata.name ?? 'the chart'}'s Chart.yaml.`);
        return;
      }
      chartFolder.value = dir;
      await rememberChartDir(dir);
    }
    if (!(await ensureWritable(dir))) {
      say('The browser did not allow saving to that folder.');
      return;
    }
    const existing = await existingQuestionsFile(dir);
    if (existing && !confirmed) {
      confirmReplace.value = existing;
      return;
    }
    const name = await writeQuestions(dir, store.yaml.value);
    if (state.chart) state.chart.questionsYaml = store.yaml.value;
    say(`Saved ${name} to ${folderLabel.value || dir.name}.`);
  } catch (e) {
    say(`Could not save to the folder: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function onLoaded(chart: LoadedChart, ref: ChartRef, dir?: ChartDirHandle) {
  chartFolder.value = dir;
  confirmReplace.value = undefined;
  void rememberChartDir(dir);
  const had = state.questions.length;
  store.setChart(chart, ref);
  sourceOpen.value = false;
  if (had) say(`Loaded ${chart.metadata.name} ${chart.metadata.version}. Your ${had} questions were kept.`);
  else say(`Loaded ${chart.metadata.name} ${chart.metadata.version} with ${state.questions.length} questions.`);
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const fileBase = computed(() => (state.name || 'project').replace(/[^\w.-]+/g, '-'));
const saveProject = () => download(`${fileBase.value}.rqg.json`, serializeProject(store.toProject()), 'application/json');
const downloadYaml = () => download('questions.yaml', store.yaml.value, 'application/yaml');

async function copyYaml() {
  try {
    await navigator.clipboard.writeText(store.yaml.value);
    say('questions.yaml copied to the clipboard.');
  } catch {
    say('Copy failed: your browser blocked clipboard access.');
  }
}

async function openFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const text = await file.text();
  try {
    if (/\.ya?ml$/i.test(file.name)) {
      store.importQuestionsYaml(text);
      say(`Imported ${state.questions.length} questions from ${file.name}.`);
    } else {
      store.openProject(text);
      sourceOpen.value = !state.chart;
      say(`Opened ${state.name}.`);
    }
  } catch (err) {
    say(err instanceof Error ? err.message : String(err));
  }
}

function newSession() {
  store.newSession();
  sourceOpen.value = true;
}

function suggest() {
  const n = store.addSuggestions();
  say(n ? `Added ${n} suggested question${n === 1 ? '' : 's'}.` : 'No new suggestions: the common settings already have questions.');
}

const templatesOpen = ref(false);
function addTemplate(id: string) {
  templatesOpen.value = false;
  const t = TEMPLATES.find((x) => x.id === id)!;
  const n = store.addTemplate(t);
  say(n ? `Added ${t.name}.` : `${t.name}: those values already have questions.`);
}

function onKey(e: KeyboardEvent) {
  const mod = e.metaKey || e.ctrlKey;
  const target = e.target as HTMLElement;
  const editing = target.closest('input, textarea, select');
  if (mod && e.key.toLowerCase() === 'z' && !editing) {
    e.preventDefault();
    if (e.shiftKey) store.redo();
    else store.undo();
  } else if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveProject();
  }
}
onMounted(async () => {
  window.addEventListener('keydown', onKey);
  if (fromFolder.value && canWriteFolders) chartFolder.value = await recallChartDir();
  version.value = await serverVersion();
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

const sourceLabel = computed(() => {
  const s = state.source;
  if (!s) return '';
  switch (s.kind) {
    case 'url':
      return s.url;
    case 'repo':
      return `${s.repository ?? s.repositoryUrl} / ${s.chart}`;
    case 'git':
      return `${s.url.replace(/^https?:\/\//, '').replace(/\.git$/, '')}${s.path ? '/' + s.path : ''}`;
    case 'upload':
      return s.fileName;
    case 'folder':
      return `Local folder: ${[s.folder, s.path].filter(Boolean).join('/')}`;
  }
  return '';
});
</script>

<template>
  <div class="rqg app">
    <header class="top">
      <img :src="logo" alt="SUSE" class="logo" />
      <h1>Questions generator</h1>
      <input v-model="state.name" class="project-name" aria-label="Project name" />
      <nav class="actions" aria-label="Project">
        <button class="btn small" @click="newSession">New</button>
        <label class="btn small" title="Open a saved project (.rqg.json) or import a questions.yaml">
          Open project…
          <input type="file" accept=".json,.yaml,.yml" class="sr-only" @change="openFile" />
        </label>
        <button class="btn small" title="Save project file (Ctrl/⌘+S)" @click="saveProject">Save</button>
        <span class="sep" />
        <button class="btn small" :disabled="!store.canUndo.value" title="Undo (Ctrl/⌘+Z)" @click="store.undo">Undo</button>
        <button class="btn small" :disabled="!store.canRedo.value" title="Redo (Ctrl/⌘+Shift+Z)" @click="store.redo">Redo</button>
        <span class="sep" />
        <button
          v-if="fromFolder && canWriteFolders"
          class="btn small primary-on-dark"
          :disabled="!state.questions.length"
          :title="`Write questions.yaml into ${folderLabel}`"
          @click="saveToFolder()"
        >
          Save to chart folder
        </button>
        <button class="btn small" :class="{ 'primary-on-dark': !(fromFolder && canWriteFolders) }" :disabled="!state.questions.length" @click="downloadYaml">
          Download questions.yaml
        </button>
      </nav>
    </header>

    <div v-if="confirmReplace" class="confirm" role="alertdialog" aria-label="Replace questions file">
      <span>
        Replace <strong>{{ folderLabel }}/{{ confirmReplace }}</strong> with the questions shown here?
        <template v-if="errorCount"> There {{ errorCount === 1 ? 'is 1 error' : `are ${errorCount} errors` }} to fix first.</template>
      </span>
      <button class="btn small primary" @click="saveToFolder(true)">Replace</button>
      <button class="btn small" @click="confirmReplace = undefined">Cancel</button>
    </div>

    <main class="columns">
      <aside class="col left" aria-label="Chart">
        <div class="card">
          <div v-if="state.chart && !sourceOpen" class="chart-summary">
            <img v-if="state.chart.metadata.icon" :src="state.chart.metadata.icon" alt="" class="icon" referrerpolicy="no-referrer" />
            <div class="meta">
              <strong>{{ state.chart.metadata.name }}</strong>
              <span class="muted">Chart {{ state.chart.metadata.version }}<template v-if="state.chart.metadata.appVersion"> · app {{ state.chart.metadata.appVersion }}</template></span>
              <span class="muted mono src" :title="sourceLabel">{{ sourceLabel }}</span>
            </div>
            <button class="btn small" @click="sourceOpen = true">Change</button>
          </div>
          <template v-else>
            <h2>Load a chart</h2>
            <SourcePanel @loaded="onLoaded" />
            <button v-if="state.chart" class="btn small cancel" @click="sourceOpen = false">Cancel</button>
          </template>
        </div>
        <div v-if="state.chart" class="card grow">
          <h2>Values</h2>
          <p v-if="store.values.value.errors.length" class="error-box">values.yaml has errors: {{ store.values.value.errors[0] }}</p>
          <ValuesTree :tree="store.values.value.tree" :used="store.used.value" @add="store.addPath" />
        </div>
      </aside>

      <section class="col middle" aria-label="Questions">
        <div class="card grow">
          <div class="toolbar">
            <h2>Questions <span class="muted count">{{ plain.length }}</span></h2>
            <div class="spacer" />
            <button class="btn small" :disabled="!state.chart" @click="suggest">Suggest common questions</button>
            <div class="menu">
              <button class="btn small" :aria-expanded="templatesOpen" @click="templatesOpen = !templatesOpen">Quick add ▾</button>
              <ul v-if="templatesOpen" class="menu-list" role="menu">
                <li v-for="t in TEMPLATES" :key="t.id" role="none">
                  <button role="menuitem" @click="addTemplate(t.id)">
                    <strong>{{ t.name }}</strong>
                    <span class="muted">{{ t.description }}</span>
                  </button>
                </li>
              </ul>
            </div>
            <button class="btn small" @click="store.addBlank">+ Question</button>
            <button class="btn small" @click="addSection">+ Section</button>
          </div>
          <p v-if="errorCount || warningCount" class="issue-summary">
            <span v-if="errorCount" class="err">{{ errorCount }} error{{ errorCount === 1 ? '' : 's' }}</span>
            <span v-if="warningCount" class="warn">{{ warningCount }} warning{{ warningCount === 1 ? '' : 's' }}</span>
            <span class="muted">Select a question to see details.</span>
          </p>
          <div v-if="state.pendingChartQuestions" class="banner">
            The new chart has {{ state.pendingChartQuestions.questions.length }} questions of its own. Your current questions were kept.
            <button class="btn small" @click="store.acceptChartQuestions">Use the chart's questions</button>
            <button class="btn small" @click="state.pendingChartQuestions = undefined">Dismiss</button>
          </div>
          <QuestionList
            v-model="state.questions"
            v-model:selected="state.selected"
            :issues="store.issues.value"
            :sections="store.sections.value"
            :edit-section="editSection"
            @rename="store.renameSection"
            @move-section="store.moveSection"
            @remove-section="store.removeSection"
            @pin="pin"
            @unpin="store.unpin"
            @remove="store.remove"
            @move="store.moveWithin"
          />
        </div>
      </section>

      <aside class="col right" aria-label="Details">
        <div class="card grow">
          <div class="tabs" role="tablist">
            <button role="tab" :aria-selected="rightTab === 'edit'" :class="{ active: rightTab === 'edit' }" @click="rightTab = 'edit'">Edit</button>
            <button role="tab" :aria-selected="rightTab === 'preview'" :class="{ active: rightTab === 'preview' }" @click="rightTab = 'preview'">Preview</button>
            <button role="tab" :aria-selected="rightTab === 'yaml'" :class="{ active: rightTab === 'yaml' }" @click="rightTab = 'yaml'">questions.yaml</button>
          </div>
          <div class="tab-body">
            <template v-if="rightTab === 'edit'">
              <QuestionEditor
                v-if="selectedQ"
                :key="selectedQ._id"
                :question="selectedQ"
                :is-sub="!!selected?.parent"
                :groups="groups"
                :variables="variables"
                :parents="parents"
                :issues="selectedIssues"
                :linked-sections="linkedSections"
                @changed="store.syncLinked(selectedQ!._id)"
                @nest="(p) => store.nest(selectedQ!._id, p)"
                @unnest="store.unnest(selectedQ!._id)"
                @duplicate="store.duplicate(selectedQ!._id)"
              />
              <p v-else class="muted empty">Select a question to edit it.</p>
            </template>
            <template v-else-if="rightTab === 'preview'">
              <div class="preview-head">
                <span class="muted">How Rancher shows this form at install time.</span>
                <button class="btn small" @click="store.resetAnswers">Reset answers</button>
              </div>
              <FormPreview v-model:answers="state.answers" :questions="plain" :values="store.values.value.data" />
            </template>
            <template v-else>
              <div class="preview-head">
                <span class="muted">Save this as <code>questions.yaml</code> next to Chart.yaml.</span>
                <button class="btn small" @click="copyYaml">Copy</button>
              </div>
              <pre class="mono yaml">{{ store.yaml.value }}</pre>
            </template>
          </div>
        </div>
      </aside>
    </main>

    <footer class="foot muted">
      <span v-if="store.lastSaved.value">Saved in this browser at {{ store.lastSaved.value.toLocaleTimeString() }}</span>
      <span class="spacer" />
      <span v-if="version">Server {{ version }}</span>
    </footer>
    <div v-if="toast" class="toast" role="status">{{ toast }}</div>
  </div>
</template>

<style>
html,
body,
#app {
  height: 100%;
  margin: 0;
}
body {
  background: var(--rqg-bg);
}
</style>

<style scoped>
.app {
  display: grid;
  grid-template-rows: auto auto 1fr auto;
  height: 100%;
  min-height: 0;
}
.top {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 20px;
  background: #0c322c;
  color: #efefef;
  flex-wrap: wrap;
}
.logo {
  height: 28px;
}
h1 {
  font-size: 18px;
  font-weight: 500;
  margin: 0;
  white-space: nowrap;
}
.project-name {
  max-width: 240px;
  background: transparent !important;
  border-color: #1f5a52 !important;
  color: #efefef !important;
}
.actions {
  display: flex;
  gap: 6px;
  margin-left: auto;
  align-items: center;
  flex-wrap: wrap;
}
.top .btn {
  background: transparent;
  color: #efefef;
  border-color: #1f5a52;
}
.top .btn:hover:not(:disabled) {
  border-color: #90ebcd;
}
.top .btn.primary-on-dark {
  background: #30ba78;
  color: #0c322c;
  border-color: #30ba78;
}
.sep {
  width: 1px;
  height: 20px;
  background: #1f5a52;
}
.confirm {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 12px 12px 0;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--rqg-warning-bg);
  color: var(--rqg-text);
  border: 1px solid var(--rqg-border);
}
.columns {
  display: grid;
  grid-template-columns: minmax(280px, 340px) minmax(340px, 1fr) minmax(360px, 460px);
  gap: 12px;
  padding: 12px;
  min-height: 0;
}
.col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}
.card {
  background: var(--rqg-surface);
  border: 1px solid var(--rqg-border);
  border-radius: 8px;
  padding: 12px 14px;
  box-shadow: var(--rqg-shadow);
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.card.grow {
  flex: 1;
}
h2 {
  font-size: 15px;
  font-weight: 600;
  margin: 0;
}
.count {
  font-weight: 400;
}
.chart-summary {
  display: flex;
  gap: 10px;
  align-items: center;
}
.chart-summary .icon {
  width: 36px;
  height: 36px;
  object-fit: contain;
}
.chart-summary .meta {
  flex: 1;
  display: grid;
  min-width: 0;
}
.chart-summary .src {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
}
.cancel {
  justify-self: start;
  align-self: flex-start;
}
.toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.spacer {
  flex: 1;
}
.menu {
  position: relative;
}
.menu-list {
  position: absolute;
  right: 0;
  top: calc(100% + 4px);
  z-index: 10;
  list-style: none;
  margin: 0;
  padding: 4px;
  width: 280px;
  background: var(--rqg-surface);
  border: 1px solid var(--rqg-border);
  border-radius: var(--rqg-radius);
  box-shadow: 0 6px 24px rgb(12 50 44 / 18%);
}
.menu-list button {
  display: grid;
  width: 100%;
  text-align: left;
  border: 0;
  background: none;
  padding: 6px 8px;
  border-radius: 4px;
  cursor: pointer;
}
.menu-list button:hover {
  background: var(--rqg-selected);
}
.menu-list span {
  font-size: 12px;
}
.issue-summary {
  display: flex;
  gap: 10px;
  margin: 0;
  font-size: 13px;
}
.err {
  color: var(--rqg-error);
  font-weight: 600;
}
.warn {
  color: var(--rqg-warning);
  font-weight: 600;
}
.banner {
  background: var(--rqg-selected);
  border-radius: var(--rqg-radius);
  padding: 8px 10px;
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.tabs {
  display: flex;
  border-bottom: 1px solid var(--rqg-border);
}
.tabs button {
  border: 0;
  background: none;
  padding: 6px 12px;
  border-bottom: 2px solid transparent;
  cursor: pointer;
  color: var(--rqg-muted);
}
.tabs button.active {
  border-bottom-color: var(--rqg-accent);
  color: var(--rqg-text);
  font-weight: 600;
}
.tab-body {
  overflow: auto;
  min-height: 0;
  flex: 1;
  padding-top: 8px;
}
.preview-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}
.yaml {
  margin: 0;
  white-space: pre;
  background: var(--rqg-surface-2);
  border: 1px solid var(--rqg-border);
  border-radius: var(--rqg-radius);
  padding: 12px;
  overflow: auto;
}
code {
  font-family: var(--rqg-mono);
}
.empty {
  padding: 24px 0;
  text-align: center;
}
.foot {
  display: flex;
  gap: 12px;
  padding: 4px 20px 8px;
  font-size: 12px;
}
.toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  background: #0c322c;
  color: #efefef;
  padding: 10px 16px;
  border-radius: var(--rqg-radius);
  box-shadow: 0 6px 24px rgb(0 0 0 / 25%);
  max-width: min(560px, calc(100vw - 32px));
}
@media (max-width: 1100px) {
  .app {
    height: auto;
  }
  .columns {
    grid-template-columns: 1fr;
  }
  .card.grow {
    max-height: none;
  }
}
</style>
