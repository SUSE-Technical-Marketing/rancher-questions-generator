import { computed, reactive, ref, watch } from 'vue';
import {
  BLUEPRINT_NAME_LABEL,
  BLUEPRINT_VERSION_LABEL,
  DEFAULT_SECTIONS,
  aiWorkloadFor,
  allVariables,
  applyTemplate,
  blueprintResourceName,
  blueprintSlug,
  componentDefaults,
  componentFor,
  componentMode,
  componentQuestions,
  componentValuesFor,
  chartFromFolder,
  findFolderChart,
  initialAnswers,
  mergeQuestions,
  newBlueprint,
  newProject,
  valuesToYaml,
  overlayValues,
  parseBlueprintFile,
  parseProject,
  parseQuestionsYaml,
  parseValues,
  questionsForPick,
  serializeBlueprint,
  serializeProject,
  flattenSubquestions,
  setupLabel,
  setupQuestions,
  splitSetupVariable,
  toSetupQuestions,
  withComponentLabels,
  setupValues,
  suggestQuestions,
  toQuestionsYaml,
  validateBlueprint,
  validateQuestions,
  validateSetupQuestions,
  withComponentQuestions,
  withSetupQuestions,
  withConventionalNames,
  type Answers,
  type Blueprint,
  type BlueprintComponentState,
  type BlueprintOrigin,
  type BlueprintProject,
  type BlueprintValues,
  type ChartRef,
  type LoadedChart,
  type NewBlueprintOptions,
  type Project,
  type Question,
  type QuestionsDoc,
  type QuestionsMode,
  type RepositoryInfo,
  type Template,
} from '@rqg/core';
import {
  effectiveSections,
  initialSections,
  linkedCopies,
  locate,
  moveSection as moveSectionIn,
  newId,
  orderBySections,
  pinToTop,
  pinGroupToTop,
  unpinGroupFromTop,
  dependentsOf,
  headOf,
  moveGroup,
  relink,
  renameSection as renameSectionIn,
  sectionOf,
  stripIds,
  syncLinked as syncLinkedIn,
  unpinFromTop,
  withIds,
  type EditQuestion,
} from '@rqg/ui';
import type { Platform } from './platform';
import type { PickedFolder } from './localFolder';

const STORAGE_KEY = 'rqg.project.v1';

function readSaved(): Project | undefined {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? parseProject(raw) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Editing Blueprint details once copied the dialog's chartRepo and values
 * options into spec, which the Blueprint CRD rejects. Drop them.
 */
function withoutStrayFields<T extends { blueprint: Blueprint } | undefined>(bp: T): T {
  const spec = bp?.blueprint.spec as (Record<string, unknown> & Blueprint['spec']) | undefined;
  if (!bp || !spec || (typeof spec.values !== 'string' && typeof spec.chartRepo !== 'string')) return bp;
  const { values: _v, chartRepo: _r, ...rest } = spec;
  return { ...bp, blueprint: { ...bp.blueprint, spec: typeof _v === 'string' || typeof _r === 'string' ? (rest as Blueprint['spec']) : spec } };
}

/** A blueprint component while editing, with its download status. */
export type ComponentSlot = BlueprintComponentState & {
  status?: 'loading' | 'ready' | 'error';
  error?: string;
  /** How the imported file set this component's questions (to restore it after saving them into the chart). */
  importedMode?: QuestionsMode;
};
export type BlueprintState = Omit<BlueprintProject, 'components'> & { components: ComponentSlot[] };

/** Options for turning the current chart into a blueprint. */
export interface CreateBlueprintOptions extends NewBlueprintOptions {
  chartRepo: string;
  values: BlueprintValues;
}

/** Where an imported blueprint came from. */
export interface BlueprintOriginInfo {
  label: string;
  fileName?: string;
}

/** `bp.active` while the shared setup form is in the editor. */
export const SETUP = -1;
const SETUP_KEY = '\u0000setup';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Application state for one editing session. */
export function createStore(platform: Platform) {
  const httpSource = platform.charts;
  const saved = readSaved();
  const state = reactive({
    name: saved?.name ?? 'Untitled',
    source: saved?.source as ChartRef | undefined,
    chart: saved?.chart as LoadedChart | undefined,
    extra: saved?.doc.extra,
    questions: relink(withIds(saved?.doc.questions ?? [])) as EditQuestion[],
    sections: (saved?.sections ?? [...DEFAULT_SECTIONS]) as string[],
    answers: (saved?.answers ?? {}) as Answers,
    selected: undefined as string | undefined,
    /** Set when a chart was loaded on top of existing questions. */
    pendingChartQuestions: undefined as { questions: EditQuestion[]; sections: string[] } | undefined,
    /** Set while editing an AI Factory blueprint; the editor shows its active component. */
    bp: withoutStrayFields(saved?.blueprint as BlueprintState | undefined),
  });

  const values = computed(() => parseValues(state.chart?.valuesYaml ?? ''));
  /** Section order including empty sections; the first is the top page. */
  const sections = computed(() => effectiveSections(state.questions, state.sections));
  const top = computed(() => sections.value[0]);
  const plainQuestions = computed(() => stripIds(orderBySections(state.questions, sections.value)));
  const issues = computed(() => {
    if (!state.chart) return [];
    const list = validateQuestions(plainQuestions.value, values.value.data);
    if (state.bp?.active === SETUP) list.unshift(...validateSetupQuestions(liveDoc(), componentNames()));
    return list;
  });
  const yaml = computed(() => toQuestionsYaml({ questions: plainQuestions.value, extra: state.extra }));
  const used = computed(() => new Set(allVariables(plainQuestions.value)));
  const liveDoc = (): QuestionsDoc => ({ questions: plainQuestions.value, extra: state.extra });

  // Blueprint helpers ---------------------------------------------------------
  const activeSlot = (): ComponentSlot | undefined => state.bp?.components[state.bp.active];
  const activeComponent = computed(() => activeSlot());
  const isSetup = computed(() => state.bp?.active === SETUP);
  const componentNames = () => state.bp?.components.map((c) => c.spec.chartName) ?? [];
  /** Value paths the active component's blueprint values set (shown in the values tree). */
  const blueprintPaths = computed(() => {
    if (state.bp?.active === SETUP) {
      return state.bp.components.flatMap((c) => (c.chart ? overlayValues(c.chart.valuesYaml, c.spec.values).paths.map((p) => `${c.spec.chartName}.${p}`) : []));
    }
    const s = activeSlot();
    return s?.chart ? overlayValues(s.chart.valuesYaml, s.spec.values).paths : [];
  });

  // Undo history, kept per blueprint component.
  let history: string[] = [];
  let future: string[] = [];
  const histories = new Map<string, { history: string[]; future: string[] }>();
  const snapshot = () => JSON.stringify({ q: state.questions, s: state.sections });
  let last = snapshot();
  /** A programmatic change that must not turn chart questions into blueprint questions. */
  let quiet: string | undefined;
  const canUndo = ref(false);
  const canRedo = ref(false);
  watch(snapshot, (now) => {
    if (now === last) return;
    history.push(last);
    if (history.length > 100) history.shift();
    future.length = 0;
    last = now;
    canUndo.value = true;
    canRedo.value = false;
    // Editing a component's questions makes them the blueprint's questions.
    const s = activeSlot();
    if (s && s.mode !== 'blueprint' && now !== quiet) s.mode = 'blueprint';
  });
  function restore(from: string[], to: string[]) {
    const snap = from.pop();
    if (snap === undefined) return;
    to.push(last);
    const parsed = JSON.parse(snap) as { q: EditQuestion[]; s: string[] };
    state.questions = parsed.q;
    state.sections = parsed.s;
    last = snapshot();
    canUndo.value = history.length > 0;
    canRedo.value = future.length > 0;
  }
  const undo = () => restore(history, future);
  const redo = () => restore(future, history);

  // Autosave to this browser (best effort; private windows may refuse).
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lastSaved = ref<Date>();
  const saveError = ref(false);
  watch(
    () => [state.name, state.source, state.chart, state.questions, state.sections, state.answers, state.extra, state.bp],
    () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          localStorage.setItem(STORAGE_KEY, serializeProject(toProject()));
          lastSaved.value = new Date();
          saveError.value = false;
        } catch {
          saveError.value = true; /* storage full or unavailable */
        }
      }, 400);
    },
    { deep: true },
  );

  function toProject(): Project {
    const bp = state.bp;
    return {
      ...newProject(state.name),
      source: bp ? undefined : state.source,
      chart: bp ? undefined : state.chart,
      doc: bp ? { questions: [] } : liveDoc(),
      sections: bp ? undefined : sections.value,
      answers: bp ? undefined : state.answers,
      blueprint: bp ? blueprintProject(true) : undefined,
    };
  }

  /** The blueprint project with the active component's live edits. */
  function blueprintProject(compact = false): BlueprintProject {
    const bp = state.bp!;
    const setupLive = bp.active === SETUP;
    return {
      blueprint: bp.blueprint,
      active: bp.active,
      setup: setupLive ? { doc: liveDoc(), sections: sections.value, answers: state.answers } : bp.setup,
      original: bp.original,
      clusterRepos: bp.clusterRepos,
      origin: bp.origin,
      components: bp.components.map((s, i) => {
        const live = i === bp.active;
        return {
          spec: s.spec,
          mode: s.mode,
          doc: live ? liveDoc() : s.doc,
          sections: live ? sections.value : s.sections,
          answers: live ? state.answers : s.answers,
          // Long READMEs are not needed to edit questions; keep saved projects small.
          chart: s.chart && compact ? { ...s.chart, readme: undefined } : s.chart,
          repositoryUrl: s.repositoryUrl,
          local: s.local,
        };
      }),
    };
  }

  function resetAnswers() {
    state.answers = initialAnswers(plainQuestions.value, values.value.data);
  }

  /** Questions to start a chart with: its own questions.yaml, else suggestions with common settings starred. */
  function questionsForChart(chart: LoadedChart) {
    let qs: EditQuestion[] = [];
    let extra: Record<string, unknown> | undefined;
    try {
      const doc = parseQuestionsYaml(chart.questionsYaml);
      qs = withIds(doc.questions);
      extra = doc.extra;
    } catch {
      /* invalid questions.yaml in the chart: start from suggestions */
    }
    const fromChart = qs.length > 0;
    if (!fromChart) qs = withIds(suggestQuestions(parseValues(chart.valuesYaml), chart.valuesSchema));
    relink(qs);
    const secs = initialSections(qs, fromChart);
    if (!fromChart) pinCommon(qs, secs[0]);
    return { questions: qs, sections: secs, extra, fromChart };
  }

  /** Use a freshly loaded chart. Existing questions are kept unless there are none. */
  function setChart(chart: LoadedChart, source: ChartRef) {
    state.chart = chart;
    state.source = source;
    if (state.name === 'Untitled') state.name = chart.metadata.name;
    const start = questionsForChart(chart);
    if (state.questions.length) {
      state.pendingChartQuestions = { questions: start.questions, sections: start.sections };
    } else {
      state.questions = start.questions;
      state.sections = start.sections;
      state.extra = start.extra;
      state.pendingChartQuestions = undefined;
    }
    state.selected = undefined;
    resetAnswers();
  }

  function acceptChartQuestions() {
    if (state.pendingChartQuestions) {
      state.questions = state.pendingChartQuestions.questions;
      state.sections = state.pendingChartQuestions.sections;
    }
    state.pendingChartQuestions = undefined;
    resetAnswers();
  }

  /**
   * In the setup form, new questions say which component they set ("ollama:
   * Service Type") and have no subquestions (AI Factory always shows them).
   */
  function forSetup(qs: EditQuestion[]): EditQuestion[] {
    if (state.bp?.active !== SETUP) return qs;
    const flat = flattenSubquestions(qs).questions;
    labelForSetup(flat);
    return flat;
  }

  function labelForSetup(qs: EditQuestion[]) {
    if (state.bp?.active !== SETUP) return;
    const names = componentNames();
    for (const q of qs.flatMap((x) => [x, ...(x.subquestions ?? [])])) {
      const { component, variable } = splitSetupVariable(q.variable, names);
      if (component) q.label = setupLabel(component, q.label, variable);
    }
  }

  /** Add a question for a value, with the ones that belong with it (Service type: ports; Ingress: host, class, TLS). */
  function addPath(path: string) {
    const added = forSetup(withIds(questionsForPick(values.value, path, used.value, state.chart?.valuesSchema)));
    state.questions.push(...added);
    state.selected = added[0]?._id;
    const answers = { ...state.answers };
    for (const q of added.flatMap((x) => [x, ...(x.subquestions ?? [])])) {
      if (answers[q.variable] === undefined) answers[q.variable] = q.default;
    }
    state.answers = answers;
    return added.length;
  }

  function addBlank() {
    // New questions go into the selected question's section.
    const sel = state.selected ? locate(state.questions, state.selected) : undefined;
    const group = sel ? sectionOf(sel.parent ?? sel.list[sel.index]) : sections.value[1] ?? 'General';
    const q: EditQuestion = { _id: newId(), variable: '', label: 'New question', type: 'string', group };
    state.questions.push(q);
    state.selected = q._id;
  }

  function addSuggestions() {
    const merged = mergeQuestions(plainQuestions.value, suggestQuestions(values.value, state.chart?.valuesSchema));
    const before = state.questions.length;
    const fresh = forSetup(withIds(merged.slice(state.questions.length)));
    state.questions = [...state.questions, ...fresh];
    const added = fresh.length;
    if (!state.questions.length) return 0;
    if (added && !before) {
      // Started from nothing: arrange like a fresh chart.
      state.sections = initialSections(state.questions, false);
      pinCommon(state.questions, state.sections[0]);
    }
    resetAnswers();
    return added;
  }

  function addTemplate(t: Template) {
    const have = used.value;
    const qs = applyTemplate(t, values.value, used.value).filter((q) => !have.has(q.variable));
    const ids = forSetup(withIds(qs));
    state.questions.push(...ids);
    if (ids[0]) state.selected = ids[0]._id;
    resetAnswers();
    return ids.length;
  }

  /** Put the most commonly changed settings on the top page of a fresh chart. */
  function pinCommon(qs: EditQuestion[], topName: string) {
    const all = qs.flatMap((q) => [q, ...(q.subquestions ?? [])]);
    const picks = [all.find((q) => /(^|\.)service\.type$/.test(q.variable)), all.find((q) => q.type === 'storageclass')];
    for (const p of picks) if (p) pinGroupToTop(qs, p._id, topName);
  }

  // Sections
  function renameSection(from: string, to: string) {
    state.sections = renameSectionIn(state.questions, sections.value, from, to);
  }
  function moveSection(name: string, delta: number) {
    state.sections = moveSectionIn(sections.value, name, delta);
  }
  function removeSection(name: string) {
    if (state.questions.some((q) => sectionOf(q) === name)) return;
    state.sections = sections.value.filter((s) => s !== name);
  }
  function addSection(): string {
    let name = 'New section';
    for (let i = 2; sections.value.includes(name); i++) name = `New section ${i}`;
    state.sections = [...sections.value, name];
    return name;
  }

  // Top page
  function pin(id: string) {
    const copy = pinGroupToTop(state.questions, id, top.value);
    if (copy) resetAnswersKeep();
    return copy;
  }
  function unpin(id: string) {
    const loc = locate(state.questions, id);
    const wasSelected = loc && state.selected === id && sectionOf(loc.list[loc.index]) === top.value && !loc.parent;
    unpinGroupFromTop(state.questions, id, top.value);
    if (wasSelected && !locate(state.questions, id)) state.selected = undefined;
  }
  function syncLinked(id: string) {
    syncLinkedIn(state.questions, id);
  }

  /** Remove a question; a group's head takes its dependents with it. */
  function remove(id: string) {
    const loc = locate(state.questions, id);
    if (!loc) return;
    const q = loc.list[loc.index];
    if (!loc.parent) {
      for (const d of dependentsOf(state.questions, q)) removeOne(d._id);
    }
    removeOne(id);
  }

  function removeOne(id: string) {
    const loc = locate(state.questions, id);
    if (!loc) return;
    const q = loc.list[loc.index];
    const others = linkedCopies(state.questions, q);
    loc.list.splice(loc.index, 1);
    if (others.length === 1) delete others[0]._link;
    if (loc.parent && !loc.parent.subquestions?.length) {
      delete loc.parent.subquestions;
      delete loc.parent.show_subquestion_if;
    }
    if (state.selected === id) state.selected = undefined;
  }

  /** Move a question up or down within its section (or its parent's subquestions). */
  function moveWithin(id: string, delta: number) {
    const loc = locate(state.questions, id);
    if (!loc) return;
    // Top-level questions move as groups (a Service type with its ports).
    if (!loc.parent && !headOf(state.questions, loc.list[loc.index])) {
      moveGroup(state.questions, id, delta);
      return;
    }
    const list = loc.list;
    const q = list[loc.index];
    let j = loc.index + delta;
    if (!loc.parent) while (j >= 0 && j < list.length && sectionOf(list[j]) !== sectionOf(q)) j += delta;
    if (j < 0 || j >= list.length) return;
    [list[loc.index], list[j]] = [list[j], list[loc.index]];
  }

  /** Fill answers for newly added questions without disturbing existing ones. */
  function resetAnswersKeep() {
    const fresh = initialAnswers(plainQuestions.value, values.value.data);
    state.answers = { ...fresh, ...state.answers };
  }

  function nest(id: string, parentId: string) {
    const loc = locate(state.questions, id);
    const parent = state.questions.find((q) => q._id === parentId);
    if (!loc || !parent || loc.parent) return;
    const [q] = loc.list.splice(loc.index, 1);
    delete q.group;
    parent.subquestions = [...(parent.subquestions ?? []), q];
    if (parent.type === 'boolean' && parent.show_subquestion_if === undefined) parent.show_subquestion_if = true;
  }

  function unnest(id: string) {
    const loc = locate(state.questions, id);
    if (!loc?.parent) return;
    const [q] = loc.list.splice(loc.index, 1);
    q.group = loc.parent.group;
    const pi = state.questions.indexOf(loc.parent);
    state.questions.splice(pi + 1, 0, q);
    if (!loc.parent.subquestions?.length) {
      delete loc.parent.subquestions;
      delete loc.parent.show_subquestion_if;
    }
  }

  function duplicate(id: string) {
    const loc = locate(state.questions, id);
    if (!loc) return;
    const [copy] = withIds(stripIds([loc.list[loc.index]]));
    loc.list.splice(loc.index + 1, 0, copy);
    state.selected = copy._id;
  }

  function clearHistory() {
    history = [];
    future = [];
    histories.clear();
    last = snapshot();
    canUndo.value = canRedo.value = false;
  }

  function newSession() {
    folders.clear();
    syncFolderNames();
    Object.assign(state, {
      name: 'Untitled',
      source: undefined,
      chart: undefined,
      extra: undefined,
      questions: [],
      sections: [...DEFAULT_SECTIONS],
      answers: {},
      selected: undefined,
      pendingChartQuestions: undefined,
      bp: undefined,
    });
    clearHistory();
  }

  function openProject(text: string) {
    const p = parseProject(text);
    folders.clear();
    syncFolderNames();
    if (p.blueprint) {
      state.name = p.name;
      state.bp = withoutStrayFields({ ...p.blueprint, components: p.blueprint.components.map((c) => ({ ...c, status: c.chart ? 'ready' : 'loading' })) });
      histories.clear();
      show(Math.min(p.blueprint.active, p.blueprint.components.length - 1));
      void loadMissing();
      return;
    }
    Object.assign(state, {
      name: p.name,
      source: p.source,
      chart: p.chart,
      extra: p.doc.extra,
      questions: relink(withIds(p.doc.questions)),
      answers: p.answers ?? {},
      selected: undefined,
      pendingChartQuestions: undefined,
      bp: undefined,
    });
    state.sections = p.sections ?? initialSections(state.questions, true);
    if (!p.answers) resetAnswers();
    clearHistory();
  }

  function importQuestionsYaml(text: string) {
    const doc = parseQuestionsYaml(text);
    state.questions = relink(withIds(doc.questions));
    state.sections = initialSections(state.questions, true);
    state.extra = doc.extra;
    resetAnswers();
  }

  // Blueprints ----------------------------------------------------------------

  const keyOf = (s: ComponentSlot) => s.spec.chartName;

  /** Save the editor into the active component (or the setup form). */
  function stash() {
    if (state.bp?.active === SETUP) {
      state.bp.setup = { doc: liveDoc(), sections: sections.value, answers: state.answers };
      histories.set(SETUP_KEY, { history, future });
      return;
    }
    const s = activeSlot();
    if (!s) return;
    s.doc = liveDoc();
    s.sections = sections.value;
    s.answers = state.answers;
    histories.set(keyOf(s), { history, future });
  }

  /** The chart with the blueprint's values applied: what the install form starts from. */
  function mergedChart(s: ComponentSlot): LoadedChart | undefined {
    return s.chart ? { ...s.chart, valuesYaml: overlayValues(s.chart.valuesYaml, s.spec.values).yaml } : undefined;
  }

  /** Every component's effective values under its chartName: what setup questions refer to. */
  function setupChart(): LoadedChart {
    const bp = state.bp!;
    const merged = setupValues(
      bp.components.map((s) => ({ chartName: s.spec.chartName, values: s.chart ? componentDefaults(s.chart.valuesYaml, s.spec.values) : (s.spec.values ?? {}) })),
    );
    return {
      metadata: { name: bp.blueprint.spec.displayName || 'Blueprint', version: bp.blueprint.spec.version || '0.0.0' },
      valuesYaml: valuesToYaml(merged),
    };
  }

  /** Show the shared setup form in the editor. */
  function showSetup() {
    const bp = state.bp!;
    bp.active = SETUP;
    const setup = bp.setup ?? { doc: { questions: [] } };
    state.chart = setupChart();
    state.source = undefined;
    state.questions = relink(withIds(setup.doc.questions));
    state.extra = setup.doc.extra;
    state.sections = setup.sections ?? initialSections(state.questions, true);
    state.answers = setup.answers ?? initialAnswers(setup.doc.questions, values.value.data);
    state.selected = undefined;
    state.pendingChartQuestions = undefined;
    const h = histories.get(SETUP_KEY);
    history = h?.history ?? [];
    future = h?.future ?? [];
    canUndo.value = history.length > 0;
    canRedo.value = future.length > 0;
    last = snapshot();
  }

  /** Component values changed while the setup form is open: refresh its values tree. */
  function refreshSetup() {
    if (state.bp?.active !== SETUP) return;
    state.chart = setupChart();
    resetAnswersKeep();
  }

  /** Load component i (or SETUP) into the editor (without saving the current one). */
  function show(i: number) {
    const bp = state.bp!;
    if (i === SETUP) return showSetup();
    bp.active = i;
    const s = bp.components[i];
    state.chart = mergedChart(s);
    state.source = { kind: 'repo', repository: s.spec.chartRepo || undefined, repositoryUrl: s.repositoryUrl, chart: s.spec.chartName, version: s.spec.chartVersion };
    state.questions = relink(withIds(s.doc.questions));
    state.extra = s.doc.extra;
    state.sections = s.sections ?? initialSections(state.questions, true);
    state.answers = s.answers ?? (state.chart ? initialAnswers(s.doc.questions, values.value.data) : {});
    state.selected = undefined;
    state.pendingChartQuestions = undefined;
    const h = histories.get(keyOf(s));
    history = h?.history ?? [];
    future = h?.future ?? [];
    canUndo.value = history.length > 0;
    canRedo.value = future.length > 0;
    last = snapshot();
  }

  function selectComponent(i: number) {
    if (!state.bp || i === state.bp.active || (i !== SETUP && !state.bp.components[i])) return;
    stash();
    show(i);
  }

  let knownRepos: Promise<RepositoryInfo[]> | undefined;
  const isGitUrl = (u: string) => /\.git$|^https?:\/\/(github\.com|gitlab\.com)\//.test(u);

  async function gitChart(url: string, ref: string | undefined, name: string, version: string) {
    const list = await httpSource.listGitCharts(url, ref);
    const hit = list.find((c) => c.name === name && c.version === version) ?? list.find((c) => c.name === name);
    if (!hit) throw new Error(`Chart ${name} was not found in ${url}.`);
    return httpSource.load({ kind: 'git', url, ref, path: hit.path });
  }

  // Local folders opened for this blueprint (charts are read from them before any download).
  const folders = new Map<string, PickedFolder>();
  const folderNames = ref<string[]>([]);
  const syncFolderNames = () => (folderNames.value = [...folders.keys()]);

  /** The component's chart from an opened local folder, if one has that name and version. */
  async function localChart(s: ComponentSlot): Promise<{ chart: LoadedChart; local: { folder: string; path: string } } | undefined> {
    for (const [name, f] of folders) {
      const hit = await findFolderChart(f.files, s.spec.chartName, s.spec.chartVersion || undefined);
      if (hit.path !== undefined) return { chart: await chartFromFolder(f.files, hit.path), local: { folder: name, path: hit.path } };
    }
    return undefined;
  }

  /** Versions of the component's chart the local folders do have, for error messages. */
  async function localVersions(s: ComponentSlot): Promise<string[]> {
    // A version no chart has, so every version of the chart is listed.
    const all = await Promise.all([...folders.values()].map((f) => findFolderChart(f.files, s.spec.chartName, '\u0000')));
    return [...new Set(all.flatMap((r) => r.versions))];
  }

  /** Download a component's chart, resolving its chartRepo name to a repository. */
  async function fetchComponentChart(s: ComponentSlot): Promise<LoadedChart> {
    const { chartRepo, chartName, chartVersion } = s.spec;
    const version = chartVersion || undefined;
    const cr = state.bp?.clusterRepos?.find((r) => r.name === chartRepo);
    const url = s.repositoryUrl?.trim() || cr?.url;
    if (!s.repositoryUrl?.trim() && folders.size) {
      const hit = await localChart(s);
      if (hit) {
        s.local = hit.local;
        return hit.chart;
      }
    }
    if (!s.repositoryUrl?.trim() && cr?.gitRepo) return gitChart(cr.gitRepo, cr.gitBranch, chartName, chartVersion);
    if (url) {
      // A Git URL may name a branch after "#" (tree links cannot express branches with "/").
      const [base, ref] = url.split('#');
      if (isGitUrl(base)) return gitChart(base, ref?.trim() || undefined, chartName, chartVersion);
      return httpSource.load({ kind: 'repo', repositoryUrl: url, chart: chartName, version });
    }
    knownRepos ??= httpSource.listRepositories().catch(() => []);
    const repos = await knownRepos;
    if (chartRepo && repos.some((r) => r.name === chartRepo)) return httpSource.load({ kind: 'repo', repository: chartRepo, chart: chartName, version });
    const have = folders.size ? await localVersions(s) : [];
    const inFolders = folders.size
      ? have.length
        ? ` The local folders have ${chartName} ${have.join(', ')}, not ${chartVersion}.`
        : ` ${chartName} is not in the local folders either.`
      : ' Or open a local folder that holds the chart.';
    if (!chartRepo) throw new Error(`This component has no chartRepo. Set the ClusterRepo name, and a URL to download the chart from.${inFolders}`);
    throw new Error(`The repository "${chartRepo}" is not configured here. Enter its URL to download ${chartName}.${inFolders}`);
  }

  async function loadComponent(s: ComponentSlot) {
    s.status = 'loading';
    s.error = undefined;
    s.local = undefined;
    try {
      s.chart = await fetchComponentChart(s);
      s.status = 'ready';
    } catch (e) {
      s.status = 'error';
      s.error = errText(e);
      return;
    }
    // Without embedded questions, AI Factory shows the chart's own questions: show those.
    const active = activeSlot() === s;
    if (active) stash();
    if (s.mode === 'chart' && !s.doc.questions.length && s.chart.questionsYaml) {
      try {
        s.doc = parseQuestionsYaml(s.chart.questionsYaml);
        s.sections = undefined;
      } catch {
        /* the chart's questions.yaml is invalid: leave the form empty */
      }
    }
    // Answers start from the chart's values, which only now are known.
    s.answers = undefined;
    if (active) show(state.bp!.active);
    refreshSetup();
  }

  /** Download every component chart that is not loaded yet. */
  async function loadMissing() {
    const bp = state.bp;
    if (!bp) return;
    await Promise.all(bp.components.filter((s) => !s.chart).map((s) => loadComponent(s)));
  }

  /**
   * Use a local folder's charts for the blueprint's components (charts in it win
   * over downloads). Reloads the components it has. Returns how many it has.
   */
  async function addChartFolder(folder: PickedFolder): Promise<number> {
    folders.set(folder.name, folder);
    syncFolderNames();
    const bp = state.bp;
    if (!bp) return 0;
    const hits = await Promise.all(bp.components.map(async (s) => ((await findFolderChart(folder.files, s.spec.chartName, s.spec.chartVersion || undefined)).path !== undefined ? s : undefined)));
    const found = hits.filter((s): s is ComponentSlot => !!s && !s.repositoryUrl?.trim());
    await Promise.all(found.map((s) => loadComponent(s)));
    return found.length;
  }

  function removeChartFolder(name: string) {
    folders.delete(name);
    syncFolderNames();
  }

  const folderFor = (name: string) => folders.get(name);
  /** Opened folders that can be written to (Chrome, Edge), to remember across reloads. */
  const folderRoots = () => [...folders.values()].flatMap((f) => (f.root ? [{ name: f.name, root: f.root }] : []));

  /** The active component's questions were written into its chart folder's questions.yaml. */
  function chartQuestionsSaved(text: string) {
    const s = activeSlot();
    if (!s?.chart) return;
    s.chart = { ...s.chart, questionsYaml: text };
    if (state.chart) state.chart = { ...state.chart, questionsYaml: text };
    // The file did not embed questions for it: keep using the chart's questions.yaml.
    if (s.importedMode === 'chart' && s.mode === 'blueprint') {
      s.mode = 'chart';
      quiet = snapshot();
    }
  }

  /** Import a blueprint file and download all of its charts. `folder` is the local folder it came from. */
  function importBlueprint(text: string, origin: BlueprintOriginInfo, index = 0, folder?: PickedFolder) {
    const file = parseBlueprintFile(text);
    const { blueprint, docIndex } = file.blueprints[index] ?? file.blueprints[0];
    folders.clear();
    if (folder) folders.set(folder.name, folder);
    syncFolderNames();
    const components: ComponentSlot[] = blueprint.spec.components.map((c) => ({
      spec: withComponentQuestions(c, 'chart'),
      mode: componentMode(c),
      importedMode: componentMode(c),
      doc: componentQuestions(c),
      status: 'loading',
    }));
    const shared = setupQuestions(blueprint);
    const { questions: _setup, ...spec } = blueprint.spec;
    state.bp = {
      blueprint: { ...blueprint, spec: { ...spec, components: [] } },
      components,
      setup: shared.questions.length ? { doc: shared } : undefined,
      active: 0,
      original: { text, docIndex, fileName: origin.fileName },
      clusterRepos: file.clusterRepos,
      origin: origin.label,
    };
    state.name = blueprint.spec.displayName || 'Blueprint';
    histories.clear();
    show(0);
    void loadMissing();
    return { blueprints: file.blueprints.length, components: components.length };
  }

  /** Turn the chart being edited into a one-component blueprint. */
  function createBlueprint(opts: CreateBlueprintOptions) {
    const chart = state.chart;
    if (!chart) return;
    const comp = componentFor(chart, opts.chartRepo.trim(), componentValuesFor(values.value.data, plainQuestions.value, opts.values));
    const slot: ComponentSlot = {
      spec: comp,
      mode: 'blueprint',
      doc: liveDoc(),
      sections: sections.value,
      answers: state.answers,
      chart,
      status: 'ready',
      repositoryUrl: state.source?.kind === 'repo' ? state.source.repositoryUrl : undefined,
    };
    const keep = { history, future };
    state.bp = { blueprint: newBlueprint(opts), components: [slot], active: 0, origin: `Created from ${chart.metadata.name}` };
    state.name = opts.displayName;
    histories.clear();
    histories.set(keyOf(slot), keep);
    show(0);
  }

  /** Add a chart as another component of the blueprint. */
  function addComponent(chart: LoadedChart, ref: ChartRef) {
    const bp = state.bp!;
    if (bp.components.some((c) => c.spec.chartName === chart.metadata.name)) {
      throw new Error(`${chart.metadata.name} is already a component of this blueprint.`);
    }
    const start = questionsForChart(chart);
    const slot: ComponentSlot = {
      spec: componentFor(chart, ref.kind === 'repo' ? ref.repository ?? '' : ''),
      mode: 'blueprint',
      doc: { questions: stripIds(start.questions), extra: start.extra },
      sections: start.sections,
      chart,
      status: 'ready',
      // Remember where the chart came from so it can be downloaded again (Git, a repository URL, an oci:// URL).
      repositoryUrl:
        ref.kind === 'repo' ? ref.repositoryUrl : ref.kind === 'git' ? ref.url : ref.kind === 'url' && ref.url.startsWith('oci://') ? ociRepo(ref.url) : undefined,
    };
    stash();
    bp.components.push(slot);
    show(bp.components.length - 1);
  }

  /** oci://host/path/chart:1.0 -> oci://host/path */
  const ociRepo = (u: string) => u.replace(/:[^/:]+$/, '').replace(/\/[^/]+$/, '');

  function removeComponent(i: number) {
    const bp = state.bp;
    if (!bp || bp.components.length < 2) return;
    const [gone] = bp.components.splice(i, 1);
    histories.delete(keyOf(gone));
    if (i === bp.active) show(Math.min(i, bp.components.length - 1));
    else if (i < bp.active) bp.active--;
  }

  function moveComponent(i: number, delta: number) {
    const bp = state.bp;
    const j = i + delta;
    if (!bp || j < 0 || j >= bp.components.length) return;
    const list = bp.components;
    [list[i], list[j]] = [list[j], list[i]];
    if (bp.active === i) bp.active = j;
    else if (bp.active === j) bp.active = i;
  }

  function setMode(mode: QuestionsMode) {
    const s = activeSlot();
    if (s) s.mode = mode;
  }

  /** Replace the active component's questions with its chart's questions.yaml. */
  function useChartQuestions() {
    const s = activeSlot();
    if (!s?.chart) return 0;
    const doc = parseQuestionsYaml(s.chart.questionsYaml);
    state.questions = relink(withIds(doc.questions));
    state.sections = initialSections(state.questions, true);
    state.extra = doc.extra;
    s.mode = 'chart';
    quiet = snapshot();
    resetAnswers();
    return doc.questions.length;
  }

  /** Change a component's blueprint values (its defaults). */
  function setComponentValues(i: number, v: Record<string, unknown> | undefined) {
    const s = state.bp?.components[i];
    if (!s) return;
    const { values: _old, ...rest } = s.spec;
    s.spec = v && Object.keys(v).length ? { ...rest, values: v } : rest;
    if (i === state.bp!.active) {
      state.chart = mergedChart(s);
      resetAnswers();
    } else {
      s.answers = undefined;
    }
    refreshSetup();
  }

  /** Change where a component's chart comes from; downloads it again when needed. */
  function setComponentSource(i: number, patch: { chartRepo?: string; chartVersion?: string; repositoryUrl?: string; chartName?: string }) {
    const s = state.bp?.components[i];
    if (!s) return;
    const was = { ...s.spec, url: s.repositoryUrl ?? '' };
    if (patch.chartName !== undefined && patch.chartName.trim() !== s.spec.chartName) histories.delete(keyOf(s));
    s.spec = {
      ...s.spec,
      ...(patch.chartRepo !== undefined ? { chartRepo: patch.chartRepo.trim() } : {}),
      ...(patch.chartVersion !== undefined ? { chartVersion: patch.chartVersion.trim() } : {}),
      ...(patch.chartName !== undefined ? { chartName: patch.chartName.trim() } : {}),
    };
    if (patch.repositoryUrl !== undefined) s.repositoryUrl = patch.repositoryUrl.trim() || undefined;
    if (i === state.bp!.active) {
      state.source = { kind: 'repo', repository: s.spec.chartRepo || undefined, repositoryUrl: s.repositoryUrl, chart: s.spec.chartName, version: s.spec.chartVersion };
    }
    // Renaming the ClusterRepo alone keeps the downloaded chart, unless the download had failed.
    const chartChanged = was.chartName !== s.spec.chartName || was.chartVersion !== s.spec.chartVersion || was.url !== (s.repositoryUrl ?? '');
    const repoChanged = was.chartRepo !== s.spec.chartRepo;
    if (chartChanged || (repoChanged && s.status !== 'ready')) void loadComponent(s);
  }

  /** Update the blueprint's display name, version, description, source or icon. */
  function updateBlueprint(patch: Partial<NewBlueprintOptions>) {
    const bp = state.bp;
    if (!bp) return;
    const b = bp.blueprint;
    const conventional = !b.metadata.name || b.metadata.name === blueprintResourceName(b.spec.displayName, b.spec.version);
    const spec = { ...b.spec };
    // Only the blueprint's own details: the dialog also carries create-time options (chartRepo, values).
    const DETAILS = ['displayName', 'version', 'description', 'source', 'icon'] as const;
    for (const [k, v] of Object.entries(patch).filter(([k]) => (DETAILS as readonly string[]).includes(k)) as [keyof NewBlueprintOptions, string | undefined][]) {
      const t = v?.trim();
      if (k === 'displayName' || k === 'version') spec[k] = t ?? '';
      else if (t) spec[k] = t as BlueprintOrigin;
      else delete spec[k];
    }
    const next: Blueprint = { ...b, spec };
    const label = b.metadata.labels?.[BLUEPRINT_NAME_LABEL];
    const renamed = patch.displayName !== undefined && patch.displayName.trim() !== b.spec.displayName;
    if (conventional || renamed) {
      // A new display name makes a new blueprint: name it (and its version family) after it.
      bp.blueprint = withConventionalNames(next);
    } else if (label && b.metadata.name === blueprintResourceName(label, b.spec.version)) {
      // Named after the blueprint-name label: keep that family, follow the new version.
      const labels = b.metadata.labels!;
      bp.blueprint = {
        ...next,
        metadata: {
          ...b.metadata,
          name: blueprintResourceName(label, spec.version),
          labels: BLUEPRINT_VERSION_LABEL in labels ? { ...labels, [BLUEPRINT_VERSION_LABEL]: spec.version } : labels,
        },
      };
    } else {
      bp.blueprint = next;
    }
    if (patch.displayName !== undefined) state.name = patch.displayName.trim() || state.name;
  }

  /** The blueprint as it would be saved, including the active component's live questions. */
  const assembled = computed<Blueprint | undefined>(() => {
    const bp = state.bp;
    if (!bp) return undefined;
    const components = bp.components.map((s, i) => withComponentQuestions(s.spec, s.mode, i === bp.active ? liveDoc() : s.doc));
    return withSetupQuestions({ ...bp.blueprint, spec: { ...bp.blueprint.spec, components } }, liveSetup());
  });
  /** The setup form, including live edits when it is in the editor. */
  const liveSetup = () => (state.bp?.active === SETUP ? liveDoc() : state.bp?.setup?.doc);
  /** Qualified variables the setup form already asks for. */
  const setupVariables = computed(() => new Set(allVariables(liveSetup()?.questions ?? [])));
  /** Setup questions whose label does not name their component. */
  const unlabeledSetup = computed(() => (state.bp?.active === SETUP ? withComponentLabels(plainQuestions.value, componentNames()).changed : 0));
  /** Setup subquestions, which AI Factory always shows. */
  const setupSubquestions = computed(() => (state.bp?.active === SETUP ? flattenSubquestions(plainQuestions.value).changed : 0));

  /** Fix the setup form: name components in labels, make subquestions show_if questions. */
  function fixSetupQuestions() {
    const fixed = { labels: unlabeledSetup.value, subquestions: setupSubquestions.value };
    const flat = flattenSubquestions(state.questions).questions;
    labelForSetup(flat);
    state.questions = relink(flat);
    return fixed;
  }

  /**
   * Copy questions of the component in the editor (all of them, or the given
   * ids) into the setup form. Returns how many were added.
   */
  function addToSetup(ids?: string[]) {
    const bp = state.bp;
    const s = activeSlot();
    if (!bp || !s) return 0;
    const comp = s.spec.chartName;
    const picked: Question[] = [];
    if (!ids) picked.push(...plainQuestions.value);
    for (const id of ids ?? []) {
      const loc = locate(state.questions, id);
      if (!loc) continue;
      const [q] = stripIds([loc.list[loc.index]]);
      if (!loc.parent) {
        picked.push(q);
        continue;
      }
      // A subquestion on its own: it shows when its parent's condition holds.
      const cond = `${loc.parent.variable}=${String(loc.parent.show_subquestion_if ?? 'true')}`;
      picked.push({ ...q, group: q.group ?? loc.parent.group, show_if: q.show_if ? `${cond}&&${q.show_if}` : cond });
    }
    const have = setupVariables.value;
    const add = toSetupQuestions(comp, picked).filter((q, i, all) => !have.has(q.variable) && all.findIndex((x) => x.variable === q.variable) === i);
    if (!add.length) return 0;
    const setup = (bp.setup ??= { doc: { questions: [] } });
    setup.doc = { ...setup.doc, questions: [...setup.doc.questions, ...add] };
    if (setup.answers) {
      const answers = { ...setup.answers };
      for (const q of add) if (answers[q.variable] === undefined && q.default !== undefined) answers[q.variable] = q.default;
      setup.answers = answers;
    }
    return add.length;
  }
  const setupCount = computed(() => liveSetup()?.questions.length ?? 0);
  /** Setup-form issues for the component bar. */
  const setupIssues = computed(() => {
    const bp = state.bp;
    const doc = liveSetup();
    if (!bp || !doc?.questions.length) return { errors: 0, warnings: 0 };
    const list =
      bp.active === SETUP
        ? issues.value
        : [...validateSetupQuestions(doc, componentNames()), ...validateQuestions(doc.questions, parseValues(setupChart().valuesYaml).data)];
    return { errors: list.filter((x) => x.level === 'error').length, warnings: list.filter((x) => x.level === 'warning').length };
  });
  const blueprintYaml = computed(() => (assembled.value ? serializeBlueprint(assembled.value, state.bp?.original) : ''));
  const blueprintIssues = computed(() => {
    if (!assembled.value) return [];
    const list = validateBlueprint(assembled.value);
    const doc = liveSetup();
    if (doc?.questions.length) list.push(...validateSetupQuestions(doc, componentNames()).map((x) => ({ ...x, message: `Setup: ${x.message}` })));
    return list;
  });
  const blueprintFileName = computed(() => {
    const b = state.bp?.blueprint;
    if (!b) return 'blueprint.yaml';
    return state.bp?.original?.fileName ?? `${blueprintSlug(b.spec.displayName) || 'blueprint'}-${b.spec.version || '1.0.0'}.yaml`;
  });

  /** Error/warning counts per component (blueprint questions only). */
  const componentIssues = computed(() =>
    (state.bp?.components ?? []).map((s, i) => {
      if (i === state.bp!.active) {
        const list = s.mode === 'blueprint' ? issues.value : [];
        return { errors: list.filter((x) => x.level === 'error').length, warnings: list.filter((x) => x.level === 'warning').length };
      }
      if (s.mode !== 'blueprint' || !s.chart) return { errors: 0, warnings: 0 };
      const list = validateQuestions(s.doc.questions, componentDefaults(s.chart.valuesYaml, s.spec.values));
      return { errors: list.filter((x) => x.level === 'error').length, warnings: list.filter((x) => x.level === 'warning').length };
    }),
  );

  /** The AIWorkload the preview answers would create. */
  const aiWorkload = computed(() => {
    const bp = state.bp;
    if (!bp || !assembled.value) return '';
    return aiWorkloadFor(
      assembled.value,
      bp.components.map((s, i) => {
        const live = i === bp.active;
        const questions = s.mode === 'yaml' ? [] : live ? plainQuestions.value : s.doc.questions;
        const defaults = live ? values.value.data : s.chart ? componentDefaults(s.chart.valuesYaml, s.spec.values) : {};
        return { chartName: s.spec.chartName, questions, values: defaults, answers: live ? state.answers : s.answers ?? initialAnswers(questions, defaults) };
      }),
      undefined,
      setupAnswers(),
    );
  });
  function setupAnswers() {
    const bp = state.bp!;
    if (bp.active === SETUP) return { questions: plainQuestions.value, answers: state.answers };
    if (!bp.setup?.doc.questions.length) return undefined;
    const qs = bp.setup.doc.questions;
    return { questions: qs, answers: bp.setup.answers ?? initialAnswers(qs, parseValues(setupChart().valuesYaml).data) };
  }

  /** After writing the blueprint to a file, later saves are minimal edits of what was written. */
  function markSaved(text: string, fileName?: string) {
    const bp = state.bp;
    if (!bp) return;
    const docIndex = bp.original?.docIndex ?? 0;
    bp.original = { text, docIndex, fileName: fileName ?? bp.original?.fileName };
  }

  // Restore a saved blueprint session.
  if (state.bp) {
    state.bp.components.forEach((c) => (c.status = c.chart ? 'ready' : 'loading'));
    show(Math.min(state.bp.active, state.bp.components.length - 1));
    void loadMissing();
  }

  return {
    state,
    sections,
    top,
    values,
    issues,
    yaml,
    used,
    canUndo,
    canRedo,
    lastSaved,
    saveError,
    undo,
    redo,
    toProject,
    setChart,
    acceptChartQuestions,
    addPath,
    addBlank,
    addSuggestions,
    addTemplate,
    renameSection,
    moveSection,
    removeSection,
    addSection,
    pin,
    unpin,
    syncLinked,
    remove,
    moveWithin,
    nest,
    unnest,
    duplicate,
    newSession,
    openProject,
    importQuestionsYaml,
    resetAnswers,
    // blueprints
    activeComponent,
    isSetup,
    setupCount,
    setupIssues,
    blueprintPaths,
    importBlueprint,
    createBlueprint,
    addComponent,
    removeComponent,
    moveComponent,
    selectComponent,
    loadComponent,
    setupVariables,
    unlabeledSetup,
    setupSubquestions,
    fixSetupQuestions,
    addToSetup,
    folderNames,
    addChartFolder,
    removeChartFolder,
    folderFor,
    folderRoots,
    chartQuestionsSaved,
    setMode,
    useChartQuestions,
    setComponentValues,
    setComponentSource,
    updateBlueprint,
    blueprintYaml,
    blueprintIssues,
    blueprintFileName,
    componentIssues,
    aiWorkload,
    markSaved,
  };
}

export type Store = ReturnType<typeof createStore>;
