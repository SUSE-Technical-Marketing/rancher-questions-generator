<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue';
import { humanize, parseBlueprintFile, serializeProject, TEMPLATES, type RepositoryInfo, type ChartRef, type LoadedChart, type NewBlueprintOptions, type BlueprintValues } from '@rqg/core';
import { FormPreview, QuestionEditor, QuestionList, ValuesTree, linkedCopies, locate, sectionOf, stripIds } from '@rqg/ui';
import SourcePanel from './SourcePanel.vue';
import BlueprintSource, { type ImportOrigin } from './BlueprintSource.vue';
import BlueprintBar from './BlueprintBar.vue';
import BlueprintDialog from './BlueprintDialog.vue';
import ComponentPanel from './ComponentPanel.vue';
import SetupPanel from './SetupPanel.vue';
import InstallDialog from './InstallDialog.vue';
import logo from './assets/suse-logo-dark.svg';
import { usePlatform } from './platform';
import { createStore } from './store';
import {
  canSaveFiles,
  canWriteFolders,
  chartDir,
  chooseSaveFile,
  ensureWritable,
  existingQuestionsFile,
  pickFolder,
  recallBlueprintHandles,
  recallChartDir,
  rememberBlueprintHandles,
  rememberChartDir,
  writeQuestions,
  writeYamlFile,
  type ChartDirHandle,
  type PickedFolder,
  type YamlFileHandle,
} from './localFolder';

const platform = usePlatform();
const store = createStore(platform);
const { state } = store;

type RightTab = 'edit' | 'preview' | 'yaml' | 'workload';
const rightTab = ref<RightTab>('edit');
const sourceOpen = ref(!state.chart && !state.bp);
/** What the load card loads: a single chart or an AI Factory blueprint. */
const loadKind = ref<'chart' | 'blueprint'>('chart');
/** Adding a chart as a new blueprint component. */
const adding = ref(false);
const bpDialog = ref<'create' | 'edit'>();
const blueprintFile = shallowRef<YamlFileHandle>();
const repoInfos = ref<RepositoryInfo[]>([]);
const repoNames = computed(() => repoInfos.value.map((r) => r.name));
const bpSource = ref<InstanceType<typeof BlueprintSource>>();
const isBlueprint = computed(() => !!state.bp);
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
/** The selected question, for the preview to show: its variable and the section it is in. */
const previewFocus = computed(() => {
  const q = selectedQ.value;
  if (!q?.variable) return undefined;
  return { variable: q.variable, group: sectionOf(selected.value?.parent ?? q) };
});

// The chart folder questions.yaml is saved into (Chrome/Edge only), remembered across reloads.
const chartFolder = shallowRef<ChartDirHandle>();
const confirmReplace = ref<string>();
const fromFolder = computed(() => state.source?.kind === 'folder');
/** The blueprint component in the editor was read from a local chart folder. */
const localComp = computed(() => (state.bp && !store.isSetup.value ? store.activeComponent.value?.local : undefined));
const folderLabel = computed(() => {
  if (state.bp) return localComp.value ? [localComp.value.folder, localComp.value.path].filter(Boolean).join('/') : '';
  return state.source?.kind === 'folder' ? [state.source.folder, state.source.path].filter(Boolean).join('/') : '';
});

// Folders remembered from before a reload (their files are not read again; they are only written to).
const savedFolders = shallowRef<{ name: string; root: ChartDirHandle }[]>([]);
function persistHandles() {
  const bp = state.bp;
  if (!bp) return void rememberBlueprintHandles(undefined);
  const folders = [...store.folderRoots()];
  for (const f of savedFolders.value) if (!folders.some((x) => x.name === f.name)) folders.push(f);
  void rememberBlueprintHandles({ origin: bp.origin ?? '', file: blueprintFile.value, folders });
}
const anyFolderRoot = () => store.folderRoots()[0]?.root ?? savedFolders.value[0]?.root;

/** The active blueprint component's chart directory; asks for the folder again only if it was never remembered. */
async function componentChartDir(): Promise<ChartDirHandle | undefined> {
  const loc = localComp.value!;
  const root = store.folderFor(loc.folder)?.root ?? savedFolders.value.find((f) => f.name === loc.folder)?.root;
  if (root) return chartDir(root, loc.path);
  const picked = await pickFolder('charts');
  if (!picked?.root) return undefined;
  if (picked.name === loc.folder) return chartDir(picked.root, loc.path);
  if (picked.files.has('Chart.yaml')) return picked.root;
  say(`Choose the ${loc.folder} folder, or the folder that contains ${store.activeComponent.value?.spec.chartName}'s Chart.yaml.`);
  return undefined;
}

async function saveToFolder(confirmed = false) {
  confirmReplace.value = undefined;
  try {
    let dir = state.bp ? await componentChartDir() : chartFolder.value;
    if (state.bp && !dir) return;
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
    const text = store.yaml.value;
    const name = await writeQuestions(dir, text);
    if (state.bp) {
      const embedded = store.activeComponent.value?.mode === 'blueprint';
      store.chartQuestionsSaved(text);
      const still = store.activeComponent.value?.mode === 'blueprint';
      say(`Saved ${name} to ${folderLabel.value || dir.name}.${embedded && still ? ' The blueprint still embeds these questions too.' : ''}`);
    } else {
      if (state.chart) state.chart.questionsYaml = text;
      say(`Saved ${name} to ${folderLabel.value || dir.name}.`);
    }
  } catch (e) {
    say(`Could not save to the folder: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function onLoaded(chart: LoadedChart, ref: ChartRef, dir?: ChartDirHandle) {
  if (adding.value && state.bp) {
    try {
      store.addComponent(chart, ref);
      adding.value = false;
      const s = store.activeComponent.value!;
      say(s.spec.chartRepo ? `Added ${chart.metadata.name} to the blueprint.` : `Added ${chart.metadata.name}. Set its ClusterRepo name in Chart source.`);
    } catch (e) {
      say(e instanceof Error ? e.message : String(e));
    }
    return;
  }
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

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    say(`${what} copied to the clipboard.`);
  } catch {
    say('Copy failed: your browser blocked clipboard access.');
  }
}
const copyYaml = () => copy(store.yaml.value, 'questions.yaml');

// Blueprints ------------------------------------------------------------------

const bpErrors = computed(() => store.blueprintIssues.value.filter((i) => i.level === 'error'));
const loadingCount = computed(() => state.bp?.components.filter((c) => c.status === 'loading').length ?? 0);

function onImported(text: string, origin: ImportOrigin, handle?: YamlFileHandle, folder?: PickedFolder) {
  try {
    const r = store.importBlueprint(text, origin, 0, folder);
    blueprintFile.value = handle;
    savedFolders.value = [];
    persistHandles();
    chartFolder.value = undefined;
    sourceOpen.value = false;
    adding.value = false;
    rightTab.value = 'edit';
    const extra = r.blueprints > 1 ? ` The file has ${r.blueprints} blueprints; this is the first.` : '';
    const where = folder ? ` from ${folder.name} where it has them` : '';
    say(`Imported ${state.bp!.blueprint.spec.displayName}. Loading ${r.components} chart${r.components === 1 ? '' : 's'}${where}…${extra}`);
  } catch (e) {
    bpSource.value?.setError(e instanceof Error ? e.message : String(e));
  }
}

function warnIfInvalid(action: string) {
  if (bpErrors.value.length) say(`${action}, but fix this first: ${bpErrors.value[0].message}`);
  else say(`${action}.`);
}

function downloadBlueprint() {
  download(store.blueprintFileName.value, store.blueprintYaml.value, 'application/yaml');
  warnIfInvalid(`Downloaded ${store.blueprintFileName.value}`);
}

/** Save into the opened file, or ask where to save (Chrome, Edge). */
async function saveBlueprint(saveAs = false) {
  try {
    let handle = saveAs ? undefined : blueprintFile.value;
    if (!handle) {
      handle = await chooseSaveFile(store.blueprintFileName.value, blueprintFile.value ?? anyFolderRoot());
      if (!handle) return;
    }
    const text = store.blueprintYaml.value;
    await writeYamlFile(handle, text);
    blueprintFile.value = handle;
    persistHandles();
    store.markSaved(text, handle.name);
    warnIfInvalid(`Saved ${handle.name}`);
  } catch (e) {
    say(`Could not save: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const createInitial = computed<NewBlueprintOptions & { chartRepo?: string }>(() => {
  const m = state.chart?.metadata;
  return {
    displayName: humanize(m?.name ?? 'My blueprint'),
    version: '1.0.0',
    description: m?.description ?? '',
    source: 'Custom',
    icon: m?.icon?.startsWith('https://') ? m.icon : '',
    chartRepo: state.source?.kind === 'repo' ? state.source.repository ?? '' : '',
  };
});
const editInitial = computed<NewBlueprintOptions>(() => {
  const s = state.bp!.blueprint.spec;
  return { displayName: s.displayName, version: s.version, description: s.description, source: s.source as NewBlueprintOptions['source'], icon: s.icon };
});

function submitBlueprint(opts: NewBlueprintOptions & { chartRepo: string; values: BlueprintValues }) {
  if (bpDialog.value === 'create') {
    store.createBlueprint(opts);
    blueprintFile.value = undefined;
    rightTab.value = 'yaml';
    say(`Created the ${opts.displayName} blueprint. Add more charts with “+ Add chart”.`);
  } else {
    store.updateBlueprint(opts);
  }
  bpDialog.value = undefined;
}

function addChart() {
  adding.value = true;
  loadKind.value = 'chart';
}

async function addChartFolder(folder: PickedFolder) {
  const n = await store.addChartFolder(folder);
  persistHandles();
  say(n ? `Using ${n} chart${n === 1 ? '' : 's'} from ${folder.name}.` : `${folder.name} has none of this blueprint's charts (same name and version). It stays in the list for charts you add.`);
}

/** A repository got credentials (a picked Secret): download the charts that failed for it again. */
function repoChanged(r: RepositoryInfo) {
  repoInfos.value = repoInfos.value.map((x) => (x.name === r.name ? r : x));
  const retry = state.bp?.components.filter((c) => c.status === 'error' && c.spec.chartRepo === r.name && !c.repositoryUrl) ?? [];
  for (const c of retry) void store.loadComponent(c);
  if (r.secretRef) say(`${r.name} now uses Secret ${r.secretRef.namespace}/${r.secretRef.name}.${retry.length ? ` Downloading ${retry.length} chart${retry.length === 1 ? '' : 's'} again…` : ''}`);
  else say(`${r.name} no longer uses a picked Secret.`);
}

// Install the blueprint into the cluster where AI Factory runs.
const installing = ref(false);
const installInfo = computed(() => {
  if (!installing.value) return undefined;
  const yaml = store.blueprintYaml.value;
  try {
    const file = parseBlueprintFile(yaml);
    const b = file.blueprints[0].blueprint;
    return { yaml, name: b.metadata.name ?? '', displayName: b.spec.displayName, version: b.spec.version, source: b.spec.source as string | undefined, skippedRepos: file.clusterRepos.length };
  } catch {
    return { yaml, name: '', displayName: '', version: '', source: undefined, skippedRepos: 0 };
  }
});
function onInstalled(name: string, created: boolean) {
  say(`${created ? 'Created' : 'Updated'} Blueprint ${name} in the cluster.`);
}

function addValue(path: string) {
  const n = store.addPath(path);
  if (n > 1) say(`Added ${n} questions: ${path.split('.').pop()} and the settings that go with it.`);
}

function removeChartFolder(name: string) {
  store.removeChartFolder(name);
  savedFolders.value = savedFolders.value.filter((f) => f.name !== name);
  persistHandles();
}

// Blueprint setup form: copy component questions into it, name components in labels.
const setupTarget = computed(() =>
  state.bp && !store.isSetup.value && store.activeComponent.value ? { prefix: store.activeComponent.value.spec.chartName, has: store.setupVariables.value } : undefined,
);
const notInSetup = computed(() => {
  const t = setupTarget.value;
  return t ? plain.value.filter((q) => q.variable && !t.has.has(`${t.prefix}.${q.variable}`)).length : 0;
});
function toSetup(id?: string) {
  const comp = store.activeComponent.value?.spec.chartName;
  const n = store.addToSetup(id ? [id] : undefined);
  if (!n) say('Those questions are already in the Blueprint setup form.');
  else say(`Added ${n} question${n === 1 ? '' : 's'} from ${comp} to the Blueprint setup form. Subquestions became questions with show_if.`);
}
function fixSetup() {
  const f = store.fixSetupQuestions();
  const parts = [
    f.labels ? `named the component in ${f.labels} label${f.labels === 1 ? '' : 's'}` : '',
    f.subquestions ? `made ${f.subquestions} subquestion${f.subquestions === 1 ? '' : 's'} questions with show_if` : '',
  ].filter(Boolean);
  say(`${parts.join(' and ').replace(/^./, (c) => c.toUpperCase())}. Undo with Ctrl/⌘+Z.`);
}

function selectComponent(i: number) {
  adding.value = false;
  store.selectComponent(i);
}

const activeIndex = computed(() => state.bp?.active ?? 0);
const valueCount = computed(() => store.blueprintPaths.value.length);
function setMode(mode: 'blueprint' | 'chart' | 'yaml') {
  store.setMode(mode);
  if (mode === 'chart' && state.questions.length && store.activeComponent.value?.chart?.questionsYaml !== undefined) {
    say('AI Factory will use the chart’s own questions.yaml. Load them with “Load the chart’s own questions”.');
  }
}
function chartQuestions() {
  const n = store.useChartQuestions();
  say(n ? `Loaded the chart’s ${n} questions.` : 'The chart has no questions.yaml.');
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
      sourceOpen.value = !state.chart && !state.bp;
      adding.value = false;
      blueprintFile.value = undefined;
      say(`Opened ${state.name}.`);
    }
  } catch (err) {
    say(err instanceof Error ? err.message : String(err));
  }
}

function newSession() {
  store.newSession();
  savedFolders.value = [];
  void rememberBlueprintHandles(undefined);
  sourceOpen.value = true;
  adding.value = false;
  blueprintFile.value = undefined;
  rightTab.value = 'edit';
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
    // A blueprint opened from a file saves back into it.
    if (state.bp && blueprintFile.value) void saveBlueprint();
    else saveProject();
  }
}
onMounted(async () => {
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', fitCols);
  fitCols();
  if (fromFolder.value && canWriteFolders && !state.bp) chartFolder.value = await recallChartDir();
  if (state.bp && canWriteFolders) {
    const h = await recallBlueprintHandles();
    if (h && h.origin === (state.bp.origin ?? '')) {
      blueprintFile.value = h.file;
      savedFolders.value = h.folders;
    }
  }
  version.value = await platform.version?.();
  repoInfos.value = await platform.charts.listRepositories().catch(() => []);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('resize', fitCols);
});

// Resizable columns ------------------------------------------------------------

const COLS_KEY = 'rqg.columns.v1';
const DEFAULT_COLS = { left: 320, right: 420 };
const MIN_SIDE = 240;
const MIN_MIDDLE = 320;
function readCols() {
  try {
    const c = JSON.parse(localStorage.getItem(COLS_KEY) ?? 'null') as typeof DEFAULT_COLS | null;
    if (c && Number.isFinite(c.left) && Number.isFinite(c.right)) return { left: c.left, right: c.right };
  } catch {
    /* storage unavailable */
  }
  return { ...DEFAULT_COLS };
}
const cols = reactive(readCols());
const columnsEl = ref<HTMLElement>();
const resizing = ref<'left' | 'right'>();
const columnStyle = computed(() => ({ '--col-left': `${cols.left}px`, '--col-right': `${cols.right}px` }));

/** Keep both side columns and the middle at least their minimum width. */
function setCol(side: 'left' | 'right', width: number) {
  const total = columnsEl.value?.clientWidth ?? window.innerWidth;
  const other = side === 'left' ? cols.right : cols.left;
  const max = Math.max(MIN_SIDE, total - other - MIN_MIDDLE - 48);
  cols[side] = Math.round(Math.min(max, Math.max(MIN_SIDE, width)));
}
function saveCols() {
  try {
    localStorage.setItem(COLS_KEY, JSON.stringify(cols));
  } catch {
    /* storage unavailable: widths last for this page */
  }
}
function startResize(side: 'left' | 'right', e: PointerEvent) {
  if (e.button !== 0) return;
  e.preventDefault();
  const handle = e.currentTarget as HTMLElement;
  handle.setPointerCapture(e.pointerId);
  const startX = e.clientX;
  const startW = cols[side];
  resizing.value = side;
  const move = (ev: PointerEvent) => setCol(side, side === 'left' ? startW + ev.clientX - startX : startW - (ev.clientX - startX));
  const end = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('pointercancel', end);
    resizing.value = undefined;
    saveCols();
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}
function resizeKey(side: 'left' | 'right', e: KeyboardEvent) {
  const step = e.shiftKey ? 64 : 16;
  const grow = side === 'left' ? 1 : -1;
  if (e.key === 'ArrowLeft') setCol(side, cols[side] - step * grow);
  else if (e.key === 'ArrowRight') setCol(side, cols[side] + step * grow);
  else if (e.key === 'Home') cols[side] = DEFAULT_COLS[side];
  else return;
  e.preventDefault();
  saveCols();
}
function resetCol(side: 'left' | 'right') {
  cols[side] = DEFAULT_COLS[side];
  saveCols();
}
// The window got narrower: keep the middle column usable.
function fitCols() {
  setCol('left', cols.left);
  setCol('right', cols.right);
}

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
    <header class="top" :class="{ embedded: !platform.header }">
      <template v-if="platform.header">
        <img :src="logo" alt="SUSE" class="logo" />
        <h1>Questions generator</h1>
      </template>
      <input v-model="state.name" class="project-name" aria-label="Project name" />
      <nav class="actions" aria-label="Project">
        <button class="btn small" @click="newSession">New</button>
        <label class="btn small" title="Open a saved project (.rqg.json) or import a questions.yaml">
          Open project…
          <input type="file" accept=".json,.yaml,.yml" class="sr-only" @change="openFile" />
        </label>
        <button class="btn small" :title="state.bp && blueprintFile ? 'Download a project file (.rqg.json) with your editing state' : 'Download a project file (.rqg.json) (Ctrl/⌘+S)'" @click="saveProject">
          Save project
        </button>
        <span class="sep" />
        <button class="btn small" :disabled="!store.canUndo.value" title="Undo (Ctrl/⌘+Z)" @click="store.undo">Undo</button>
        <button class="btn small" :disabled="!store.canRedo.value" title="Redo (Ctrl/⌘+Shift+Z)" @click="store.redo">Redo</button>
        <span class="sep" />
        <template v-if="isBlueprint">
          <button
            v-if="localComp && canWriteFolders"
            class="btn small"
            :disabled="!plain.length || store.activeComponent.value?.mode === 'yaml'"
            :title="`Write the questions shown here into ${folderLabel}/questions.yaml`"
            @click="saveToFolder()"
          >
            Save to chart folder
          </button>
          <button
            v-if="canSaveFiles"
            class="btn small"
            :class="{ 'primary-on-dark': blueprintFile }"
            :title="blueprintFile ? `Save into ${blueprintFile.name} (Ctrl/⌘+S)` : 'Choose a file to save the blueprint to'"
            @click="saveBlueprint()"
          >
            {{ blueprintFile ? `Save ${blueprintFile.name}` : 'Save blueprint as…' }}
          </button>
          <button v-if="canSaveFiles && blueprintFile" class="btn small" title="Save the blueprint to a new file" @click="saveBlueprint(true)">Save as…</button>
          <button
            v-if="platform.cluster"
            class="btn small"
            :disabled="!!loadingCount"
            :title="loadingCount ? 'Wait for the charts to download' : 'Create or update this Blueprint in the cluster where AI Factory runs'"
            @click="installing = true"
          >
            Install to cluster…
          </button>
          <button class="btn small" :class="{ 'primary-on-dark': !blueprintFile }" :disabled="!!loadingCount" :title="loadingCount ? 'Wait for the charts to download' : ''" @click="downloadBlueprint">
            Download blueprint
          </button>
        </template>
        <template v-else>
          <button v-if="state.chart" class="btn small" title="Make a SUSE AI Factory Blueprint from this chart and its questions" @click="bpDialog = 'create'">
            Create blueprint
          </button>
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
        </template>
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

    <BlueprintBar
      v-if="state.bp"
      :bp="state.bp"
      :active-count="plain.length"
      :setup-count="store.setupCount.value"
      :setup-issues="store.setupIssues.value"
      :component-issues="store.componentIssues.value"
      :blueprint-issues="store.blueprintIssues.value"
      @select="selectComponent"
      @add="addChart"
      @details="bpDialog = 'edit'"
    />

    <main ref="columnsEl" class="columns" :class="{ resizing }" :style="columnStyle">
      <aside class="col left" aria-label="Chart">
        <div class="card">
          <!-- Blueprint: add a chart as a component -->
          <template v-if="state.bp && adding">
            <h2>Add a chart to {{ state.bp.blueprint.spec.displayName || 'the blueprint' }}</h2>
            <SourcePanel @loaded="onLoaded" />
            <button class="btn small cancel" @click="adding = false">Cancel</button>
          </template>
          <!-- Blueprint: the shared setup form -->
          <SetupPanel v-else-if="state.bp && store.isSetup.value" :bp="state.bp" :count="plain.length" @select="selectComponent" />
          <!-- Blueprint: the active component -->
          <ComponentPanel
            v-else-if="state.bp && store.activeComponent.value"
            :key="activeIndex"
            :comp="store.activeComponent.value"
            :index="activeIndex"
            :total="state.bp.components.length"
            :repo-names="repoNames"
            :value-count="valueCount"
            :folders="store.folderNames.value"
            :repo="repoInfos.find((r) => r.name === store.activeComponent.value?.spec.chartRepo)"
            @repo-changed="repoChanged"
            @add-folder="addChartFolder"
            @remove-folder="removeChartFolder"
            @source="(p) => store.setComponentSource(activeIndex, p)"
            @mode="setMode"
            @values="(v) => store.setComponentValues(activeIndex, v)"
            @retry="store.loadComponent(store.activeComponent.value!)"
            @move="(d) => store.moveComponent(activeIndex, d)"
            @remove="store.removeComponent(activeIndex)"
            @chart-questions="chartQuestions"
          />
          <!-- Single chart -->
          <div v-else-if="state.chart && !sourceOpen" class="chart-summary">
            <img v-if="state.chart.metadata.icon" :src="state.chart.metadata.icon" alt="" class="icon" referrerpolicy="no-referrer" />
            <div class="meta">
              <strong>{{ state.chart.metadata.name }}</strong>
              <span class="muted">Chart {{ state.chart.metadata.version }}<template v-if="state.chart.metadata.appVersion"> · app {{ state.chart.metadata.appVersion }}</template></span>
              <span class="muted mono src" :title="sourceLabel">{{ sourceLabel }}</span>
            </div>
            <button class="btn small" @click="sourceOpen = true">Change</button>
          </div>
          <template v-else>
            <div class="load-kind" role="radiogroup" aria-label="What to load">
              <button role="radio" :aria-checked="loadKind === 'chart'" :class="{ on: loadKind === 'chart' }" @click="loadKind = 'chart'">
                <strong>Helm chart</strong>
                <span>Write a questions.yaml</span>
              </button>
              <button role="radio" :aria-checked="loadKind === 'blueprint'" :class="{ on: loadKind === 'blueprint' }" @click="loadKind = 'blueprint'">
                <strong>AI Factory blueprint</strong>
                <span>Questions for every component</span>
              </button>
            </div>
            <SourcePanel v-if="loadKind === 'chart'" @loaded="onLoaded" />
            <BlueprintSource v-else ref="bpSource" @imported="onImported" />
            <button v-if="state.chart" class="btn small cancel" @click="sourceOpen = false">Cancel</button>
          </template>
        </div>
        <div v-if="state.chart && !adding" class="card grow">
          <h2>Values</h2>
          <p v-if="store.values.value.errors.length" class="error-box">values.yaml has errors: {{ store.values.value.errors[0] }}</p>
          <ValuesTree :tree="store.values.value.tree" :used="store.used.value" :marked="store.blueprintPaths.value" marked-label="blueprint" @add="addValue" />
        </div>
      </aside>

      <div
        class="splitter"
        :class="{ active: resizing === 'left' }"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the chart column"
        :aria-valuenow="cols.left"
        tabindex="0"
        title="Drag to resize · double-click to reset"
        @pointerdown="startResize('left', $event)"
        @keydown="resizeKey('left', $event)"
        @dblclick="resetCol('left')"
      />

      <section class="col middle" aria-label="Questions">
        <div class="card grow">
          <div v-if="!state.chart && !state.bp && !state.questions.length" class="welcome">
            <h2>Build the install form for your app</h2>
            <p class="muted">Load a Helm chart to write its Rancher <code>questions.yaml</code>, or import a SUSE AI Factory blueprint to give each of its charts an install form.</p>
            <div class="welcome-steps">
              <div><span class="step">1</span>Load a chart or blueprint on the left.</div>
              <div><span class="step">2</span>Pick values, drag questions into sections and star the important ones.</div>
              <div><span class="step">3</span>Preview the form, then download or save it back.</div>
            </div>
            <div class="welcome-actions">
              <button class="btn" :class="{ primary: loadKind === 'chart' }" @click="loadKind = 'chart'">Start from a chart</button>
              <button class="btn" :class="{ primary: loadKind === 'blueprint' }" @click="loadKind = 'blueprint'">Import a blueprint</button>
            </div>
          </div>
          <template v-else>
            <div class="toolbar">
              <h2>
                Questions <span class="muted count">{{ plain.length }}</span>
                <span v-if="state.bp" class="for muted">for {{ store.isSetup.value ? 'blueprint setup' : store.activeComponent.value?.spec.chartName }}</span>
              </h2>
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
              <button
                v-if="setupTarget"
                class="btn small"
                :disabled="!notInSetup"
                :title="notInSetup ? `Copy the ${notInSetup} questions not in the setup form yet into it` : 'Every question here is in the setup form'"
                @click="toSetup()"
              >
                + All to setup
              </button>
              <button class="btn small" @click="store.addBlank">+ Question</button>
              <button class="btn small" @click="addSection">+ Section</button>
            </div>
            <div v-if="state.bp && store.activeComponent.value?.mode === 'chart'" class="banner mode-banner">
              <template v-if="plain.length">
                <span>These are the chart’s own questions. The blueprint doesn’t embed them; editing them makes them the blueprint’s questions.</span>
              </template>
              <template v-else>
                <span>No install form: AI Factory shows only the YAML editor for {{ store.activeComponent.value.spec.chartName }}.</span>
                <button class="btn small primary" :disabled="!state.chart" @click="suggest">Suggest questions</button>
              </template>
            </div>
            <div v-else-if="state.bp && store.activeComponent.value?.mode === 'yaml'" class="banner mode-banner">
              <span>YAML only: the blueprint embeds an empty questions list<template v-if="plain.length">, so these questions are not saved</template>.</span>
              <button v-if="plain.length" class="btn small" @click="setMode('blueprint')">Use these questions</button>
            </div>
            <div v-if="store.isSetup.value && (store.unlabeledSetup.value || store.setupSubquestions.value)" class="banner mode-banner">
              <span>
                <template v-if="store.unlabeledSetup.value">
                  {{ store.unlabeledSetup.value }} label{{ store.unlabeledSetup.value === 1 ? ' does' : 's do' }} not say which component
                  {{ store.unlabeledSetup.value === 1 ? 'it sets' : 'they set' }}.
                </template>
                <template v-if="store.setupSubquestions.value">
                  {{ store.setupSubquestions.value }} subquestion{{ store.setupSubquestions.value === 1 ? '' : 's' }} would always show: AI Factory
                  ignores show_subquestion_if in this form.
                </template>
              </span>
              <button class="btn small primary" @click="fixSetup">Fix {{ store.unlabeledSetup.value && store.setupSubquestions.value ? 'both' : 'it' }}</button>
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
              :setup="setupTarget"
              @to-setup="toSetup"
            />
          </template>
        </div>
      </section>

      <div
        class="splitter"
        :class="{ active: resizing === 'right' }"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the details column"
        :aria-valuenow="cols.right"
        tabindex="0"
        title="Drag to resize · double-click to reset"
        @pointerdown="startResize('right', $event)"
        @keydown="resizeKey('right', $event)"
        @dblclick="resetCol('right')"
      />

      <aside class="col right" aria-label="Details">
        <div class="card grow">
          <div class="tabs" role="tablist">
            <button role="tab" :aria-selected="rightTab === 'edit'" :class="{ active: rightTab === 'edit' }" @click="rightTab = 'edit'">Edit</button>
            <button role="tab" :aria-selected="rightTab === 'preview'" :class="{ active: rightTab === 'preview' }" @click="rightTab = 'preview'">Preview</button>
            <button role="tab" :aria-selected="rightTab === 'yaml'" :class="{ active: rightTab === 'yaml' }" @click="rightTab = 'yaml'">
              {{ isBlueprint ? 'Blueprint' : 'questions.yaml' }}
              <span v-if="isBlueprint && bpErrors.length" class="tab-dot" :title="`${bpErrors.length} problem(s)`" />
            </button>
            <button v-if="isBlueprint" role="tab" :aria-selected="rightTab === 'workload'" :class="{ active: rightTab === 'workload' }" @click="rightTab = 'workload'">
              Install
            </button>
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
                <span class="muted">
                  <template v-if="store.isSetup.value">How AI Factory shows the Blueprint setup step at install time.</template>
                  <template v-else-if="isBlueprint">How AI Factory shows {{ store.activeComponent.value?.spec.chartName }} at install time.</template>
                  <template v-else>How Rancher shows this form at install time.</template>
                </span>
                <button class="btn small" @click="store.resetAnswers">Reset answers</button>
              </div>
              <p v-if="isBlueprint && store.activeComponent.value?.mode === 'yaml'" class="muted empty">YAML only: no form is shown for this component.</p>
              <FormPreview
                v-else
                v-model:answers="state.answers"
                :questions="plain"
                :values="store.values.value.data"
                :defaults-label="isBlueprint ? 'blueprint' : 'chart'"
                :focus="previewFocus"
              />
            </template>
            <template v-else-if="rightTab === 'yaml' && isBlueprint">
              <ul v-if="store.blueprintIssues.value.length" class="bp-issues">
                <li v-for="i in store.blueprintIssues.value" :key="i.message" :class="i.level">{{ i.message }}</li>
              </ul>
              <div class="preview-head">
                <span class="muted">
                  <code>{{ store.blueprintFileName.value }}</code>
                  <template v-if="state.bp?.original"> · only what you changed is rewritten</template>
                </span>
                <span class="row">
                  <button v-if="!store.isSetup.value" class="btn small" title="Copy the active component's questions as a chart questions.yaml" @click="copyYaml">Copy questions.yaml</button>
                  <button class="btn small" @click="copy(store.blueprintYaml.value, 'Blueprint')">Copy</button>
                </span>
              </div>
              <pre class="mono yaml">{{ store.blueprintYaml.value }}</pre>
            </template>
            <template v-else-if="rightTab === 'workload' && isBlueprint">
              <div class="preview-head">
                <span class="muted">The AIWorkload an install with the Preview answers (setup form and each component) creates. Only answers that differ from the blueprint values are saved.</span>
                <button class="btn small" @click="copy(store.aiWorkload.value, 'AIWorkload')">Copy</button>
              </div>
              <pre class="mono yaml">{{ store.aiWorkload.value }}</pre>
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
      <span v-if="store.saveError.value" class="warn">Not saved in this browser (storage is full or blocked). Use Save to keep a project file.</span>
      <span v-else-if="store.lastSaved.value">Saved in this browser at {{ store.lastSaved.value.toLocaleTimeString() }}</span>
      <span v-if="state.bp?.origin" class="origin">· {{ state.bp.origin }}</span>
      <span class="spacer" />
      <span v-if="version">{{ platform.kind === 'standalone' ? `Server ${version}` : version }}</span>
    </footer>
    <InstallDialog
      v-if="installing && installInfo && platform.cluster"
      :target="platform.cluster"
      :yaml="installInfo.yaml"
      :name="installInfo.name"
      :display-name="installInfo.displayName"
      :version="installInfo.version"
      :source="installInfo.source"
      :skipped-repos="installInfo.skippedRepos"
      :issues="store.blueprintIssues.value"
      @installed="onInstalled"
      @close="installing = false"
    />
    <BlueprintDialog
      v-if="bpDialog"
      :mode="bpDialog"
      :initial="bpDialog === 'create' ? createInitial : editInitial"
      :chart-name="state.chart?.metadata.name"
      :repo-names="repoNames"
      :question-count="plain.length"
      @close="bpDialog = undefined"
      @submit="submitBlueprint"
    />
    <div v-if="toast" class="toast" role="status">{{ toast }}</div>
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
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
/* Inside Rancher: a light toolbar under Rancher's own header. */
.top.embedded {
  background: var(--rqg-surface);
  color: var(--rqg-text);
  border-bottom: 1px solid var(--rqg-border);
  padding: 8px 12px;
}
.top.embedded .project-name {
  border-color: var(--rqg-border) !important;
  color: var(--rqg-text) !important;
}
.top.embedded .btn {
  color: var(--rqg-text);
  border-color: var(--rqg-border);
}
.top.embedded .btn:hover:not(:disabled) {
  border-color: var(--rqg-accent);
}
.top.embedded .btn.primary-on-dark {
  background: var(--rqg-primary);
  color: var(--rqg-primary-text);
  border-color: var(--rqg-primary);
}
.top.embedded .sep {
  background: var(--rqg-border);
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
  flex: 1;
  display: grid;
  grid-template-columns: var(--col-left, 320px) 12px minmax(320px, 1fr) 12px var(--col-right, 420px);
  padding: 12px;
  min-height: 0;
}
.columns > .col {
  min-width: 0;
}
.columns.resizing {
  cursor: col-resize;
  user-select: none;
}
.splitter {
  position: relative;
  cursor: col-resize;
  touch-action: none;
  outline: none;
}
.splitter::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 5px;
  width: 2px;
  border-radius: 1px;
  background: transparent;
  transition: background 0.15s;
}
.splitter:hover::after,
.splitter:focus-visible::after,
.splitter.active::after {
  background: var(--rqg-accent);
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
.foot .warn {
  color: var(--rqg-warning);
}
.origin {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.load-kind {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.load-kind button {
  display: grid;
  gap: 2px;
  min-width: 0;
  overflow-wrap: anywhere;
  text-align: left;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--rqg-border);
  background: var(--rqg-surface);
  color: var(--rqg-text);
  cursor: pointer;
}
.load-kind button span {
  font-size: 12px;
  color: var(--rqg-muted);
}
.load-kind button:hover {
  border-color: var(--rqg-accent);
}
.load-kind button.on {
  border-color: var(--rqg-accent);
  background: var(--rqg-selected);
  box-shadow: inset 0 0 0 1px var(--rqg-accent);
}
.welcome {
  margin: auto;
  max-width: 520px;
  display: grid;
  gap: 14px;
  padding: 24px 8px;
  text-align: center;
}
.welcome h2 {
  font-size: 22px;
  font-weight: 500;
  line-height: 1.1;
}
.welcome p {
  margin: 0;
}
.welcome-steps {
  display: grid;
  gap: 8px;
  text-align: left;
  margin: 4px auto;
}
.welcome-steps div {
  display: flex;
  align-items: center;
  gap: 10px;
}
.step {
  width: 24px;
  height: 24px;
  flex: none;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: #0c322c;
  color: #90ebcd;
  font-weight: 600;
  font-size: 12.5px;
}
.welcome-actions {
  display: flex;
  gap: 8px;
  justify-content: center;
  flex-wrap: wrap;
}
.for {
  font-weight: 400;
  font-size: 13px;
  margin-left: 4px;
}
.mode-banner {
  justify-content: space-between;
}
.tab-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--rqg-error);
  margin-left: 4px;
  vertical-align: middle;
}
.bp-issues {
  list-style: none;
  margin: 0 0 10px;
  padding: 0;
  display: grid;
  gap: 4px;
}
.bp-issues li {
  padding: 6px 10px;
  border-radius: var(--rqg-radius);
  font-size: 13px;
}
.bp-issues li.error {
  background: var(--rqg-error-bg);
  color: var(--rqg-error);
}
.bp-issues li.warning {
  background: var(--rqg-warning-bg);
  color: var(--rqg-warning);
}
.row {
  display: flex;
  gap: 6px;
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
    gap: 12px;
  }
  .splitter {
    display: none;
  }
  .card.grow {
    max-height: none;
  }
}
</style>
