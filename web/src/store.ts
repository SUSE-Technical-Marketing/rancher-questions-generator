import { computed, reactive, ref, watch } from 'vue';
import {
  DEFAULT_SECTIONS,
  allVariables,
  applyTemplate,
  initialAnswers,
  mergeQuestions,
  newProject,
  parseProject,
  parseQuestionsYaml,
  parseValues,
  questionFor,
  serializeProject,
  suggestQuestions,
  toQuestionsYaml,
  validateQuestions,
  type Answers,
  type ChartRef,
  type LoadedChart,
  type Project,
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
  relink,
  renameSection as renameSectionIn,
  sectionOf,
  stripIds,
  syncLinked as syncLinkedIn,
  unpinFromTop,
  withIds,
  type EditQuestion,
} from '@rqg/ui';

const STORAGE_KEY = 'rqg.project.v1';

function readSaved(): Project | undefined {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? parseProject(raw) : undefined;
  } catch {
    return undefined;
  }
}

/** Application state for one editing session. */
export function createStore() {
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
  });

  const values = computed(() => parseValues(state.chart?.valuesYaml ?? ''));
  /** Section order including empty sections; the first is the top page. */
  const sections = computed(() => effectiveSections(state.questions, state.sections));
  const top = computed(() => sections.value[0]);
  const plainQuestions = computed(() => stripIds(orderBySections(state.questions, sections.value)));
  const issues = computed(() => (state.chart ? validateQuestions(plainQuestions.value, values.value.data) : []));
  const yaml = computed(() => toQuestionsYaml({ questions: plainQuestions.value, extra: state.extra }));
  const used = computed(() => new Set(allVariables(plainQuestions.value)));

  // Undo history of question lists.
  const history: string[] = [];
  const future: string[] = [];
  const snapshot = () => JSON.stringify({ q: state.questions, s: state.sections });
  let last = snapshot();
  let restoring = false;
  const canUndo = ref(false);
  const canRedo = ref(false);
  watch(
    snapshot,
    (now) => {
      if (restoring) {
        restoring = false;
        last = now;
        return;
      }
      history.push(last);
      if (history.length > 100) history.shift();
      future.length = 0;
      last = now;
      canUndo.value = true;
      canRedo.value = false;
    },
  );
  function restore(from: string[], to: string[]) {
    const snap = from.pop();
    if (snap === undefined) return;
    to.push(last);
    restoring = true;
    const parsed = JSON.parse(snap) as { q: EditQuestion[]; s: string[] };
    state.questions = parsed.q;
    state.sections = parsed.s;
    canUndo.value = history.length > 0;
    canRedo.value = future.length > 0;
  }
  const undo = () => restore(history, future);
  const redo = () => restore(future, history);

  // Autosave to this browser (best effort; private windows may refuse).
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lastSaved = ref<Date>();
  watch(
    () => [state.name, state.source, state.chart, state.questions, state.sections, state.answers, state.extra],
    () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          localStorage.setItem(STORAGE_KEY, serializeProject(toProject()));
          lastSaved.value = new Date();
        } catch {
          /* storage unavailable */
        }
      }, 400);
    },
    { deep: true },
  );

  function toProject(): Project {
    return {
      ...newProject(state.name),
      source: state.source,
      chart: state.chart,
      doc: { questions: plainQuestions.value, extra: state.extra },
      sections: sections.value,
      answers: state.answers,
    };
  }

  function resetAnswers() {
    state.answers = initialAnswers(plainQuestions.value, values.value.data);
  }

  /** Use a freshly loaded chart. Existing questions are kept unless there are none. */
  function setChart(chart: LoadedChart, source: ChartRef) {
    state.chart = chart;
    state.source = source;
    if (state.name === 'Untitled') state.name = chart.metadata.name;
    let fromChart: EditQuestion[] = [];
    let extra: Record<string, unknown> | undefined;
    try {
      const doc = parseQuestionsYaml(chart.questionsYaml);
      fromChart = withIds(doc.questions);
      extra = doc.extra;
    } catch {
      /* invalid questions.yaml in the chart: start from suggestions */
    }
    const hadChartQuestions = fromChart.length > 0;
    if (!hadChartQuestions) fromChart = withIds(suggestQuestions(parseValues(chart.valuesYaml), chart.valuesSchema));
    relink(fromChart);
    const chartSections = initialSections(fromChart, hadChartQuestions);
    if (!hadChartQuestions) pinCommon(fromChart, chartSections[0]);
    if (state.questions.length) {
      state.pendingChartQuestions = { questions: fromChart, sections: chartSections };
    } else {
      state.questions = fromChart;
      state.sections = chartSections;
      state.extra = extra;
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

  function addPath(path: string) {
    const q = { ...questionFor(values.value, path), _id: newId() } as EditQuestion;
    state.questions.push(q);
    state.selected = q._id;
    if (state.answers[path] === undefined) state.answers = { ...state.answers, [path]: q.default };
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
    const added = merged.length - state.questions.length;
    state.questions = [...state.questions, ...withIds(merged.slice(state.questions.length))];
    resetAnswers();
    return added;
  }

  function addTemplate(t: Template) {
    const have = used.value;
    const qs = applyTemplate(t, values.value).filter((q) => !have.has(q.variable));
    const ids = withIds(qs);
    state.questions.push(...ids);
    if (ids[0]) state.selected = ids[0]._id;
    resetAnswers();
    return ids.length;
  }

  /** Put the most commonly changed settings on the top page of a fresh chart. */
  function pinCommon(qs: EditQuestion[], topName: string) {
    const all = qs.flatMap((q) => [q, ...(q.subquestions ?? [])]);
    const picks = [all.find((q) => /(^|\.)service\.type$/.test(q.variable)), all.find((q) => q.type === 'storageclass')];
    for (const p of picks) if (p) pinToTop(qs, p._id, topName);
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
    const copy = pinToTop(state.questions, id, top.value);
    if (copy) resetAnswersKeep();
    return copy;
  }
  function unpin(id: string) {
    const loc = locate(state.questions, id);
    const wasSelected = loc && state.selected === id && sectionOf(loc.list[loc.index]) === top.value && !loc.parent;
    unpinFromTop(state.questions, id, top.value);
    if (wasSelected && !locate(state.questions, id)) state.selected = undefined;
  }
  function syncLinked(id: string) {
    syncLinkedIn(state.questions, id);
  }

  function remove(id: string) {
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

  function newSession() {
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
    });
  }

  function openProject(text: string) {
    const p = parseProject(text);
    Object.assign(state, {
      name: p.name,
      source: p.source,
      chart: p.chart,
      extra: p.doc.extra,
      questions: relink(withIds(p.doc.questions)),
      answers: p.answers ?? {},
      selected: undefined,
      pendingChartQuestions: undefined,
    });
    state.sections = p.sections ?? initialSections(state.questions, true);
    if (!p.answers) resetAnswers();
  }

  function importQuestionsYaml(text: string) {
    const doc = parseQuestionsYaml(text);
    state.questions = relink(withIds(doc.questions));
    state.sections = initialSections(state.questions, true);
    state.extra = doc.extra;
    resetAnswers();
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
  };
}

export type Store = ReturnType<typeof createStore>;
