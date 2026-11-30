import { computed, reactive, ref, watch } from 'vue';
import {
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
import { locate, newId, stripIds, withIds, type EditQuestion } from '@rqg/ui';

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
    questions: withIds(saved?.doc.questions ?? []) as EditQuestion[],
    answers: (saved?.answers ?? {}) as Answers,
    selected: undefined as string | undefined,
    /** Set when a chart was loaded on top of existing questions. */
    pendingChartQuestions: undefined as EditQuestion[] | undefined,
  });

  const values = computed(() => parseValues(state.chart?.valuesYaml ?? ''));
  const plainQuestions = computed(() => stripIds(state.questions));
  const issues = computed(() => (state.chart ? validateQuestions(plainQuestions.value, values.value.data) : []));
  const yaml = computed(() => toQuestionsYaml({ questions: plainQuestions.value, extra: state.extra }));
  const used = computed(() => new Set(allVariables(plainQuestions.value)));

  // Undo history of question lists.
  const history: string[] = [];
  const future: string[] = [];
  let last = JSON.stringify(state.questions);
  let restoring = false;
  const canUndo = ref(false);
  const canRedo = ref(false);
  watch(
    () => JSON.stringify(state.questions),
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
    state.questions = JSON.parse(snap);
    canUndo.value = history.length > 0;
    canRedo.value = future.length > 0;
  }
  const undo = () => restore(history, future);
  const redo = () => restore(future, history);

  // Autosave to this browser (best effort; private windows may refuse).
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lastSaved = ref<Date>();
  watch(
    () => [state.name, state.source, state.chart, state.questions, state.answers, state.extra],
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
    if (!fromChart.length) fromChart = withIds(suggestQuestions(parseValues(chart.valuesYaml), chart.valuesSchema));
    if (state.questions.length) {
      state.pendingChartQuestions = fromChart;
    } else {
      state.questions = fromChart;
      state.extra = extra;
      state.pendingChartQuestions = undefined;
    }
    state.selected = undefined;
    resetAnswers();
  }

  function acceptChartQuestions() {
    if (state.pendingChartQuestions) state.questions = state.pendingChartQuestions;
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
    const q: EditQuestion = { _id: newId(), variable: '', label: 'New question', type: 'string', group: 'General' };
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
      questions: withIds(p.doc.questions),
      answers: p.answers ?? {},
      selected: undefined,
      pendingChartQuestions: undefined,
    });
    if (!p.answers) resetAnswers();
  }

  function importQuestionsYaml(text: string) {
    const doc = parseQuestionsYaml(text);
    state.questions = withIds(doc.questions);
    state.extra = doc.extra;
    resetAnswers();
  }

  return {
    state,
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
