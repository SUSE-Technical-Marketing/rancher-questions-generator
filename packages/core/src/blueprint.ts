/**
 * SUSE AI Factory Blueprints (ai-factory.suse.com/v1alpha1 Blueprint).
 *
 * A Blueprint lists Helm chart components. Each component may embed a Rancher
 * questions document under `questions` (the `questions:` key holds a normal
 * questions.yaml document, so the list itself sits at `questions.questions`).
 * Variables are relative to that component's own chart values.
 *
 *   questions omitted        -> the chart's own questions.yaml (or YAML only)
 *   questions.questions: []  -> YAML only
 *   questions.questions: [..] -> replaces the chart's questions
 */
import { Document, isMap, isSeq, parseAllDocuments, parseDocument, stringify, type Node, type Pair, type Scalar, type YAMLMap } from 'yaml';
import { answersToValues, type Answers } from './answers';
import { orderedQuestion, parseQuestionsYaml } from './questions';
import type { Issue, LoadedChart, Question, QuestionsDoc } from './types';
import { getPath, joinPath, parseValues, setPath } from './values';

export const BLUEPRINT_API_VERSION = 'ai-factory.suse.com/v1alpha1';
export const BLUEPRINT_ORIGINS = ['SUSE', 'Nvidia', 'Partner', 'Community', 'Custom'] as const;
export type BlueprintOrigin = (typeof BLUEPRINT_ORIGINS)[number];
export const BLUEPRINT_NAME_LABEL = 'ai-factory.suse.com/blueprint-name';
export const BLUEPRINT_VERSION_LABEL = 'ai-factory.suse.com/blueprint-version';

export interface BlueprintComponent {
  chartRepo: string;
  chartName: string;
  chartVersion: string;
  values?: Record<string, unknown>;
  questions?: { questions: unknown[]; [key: string]: unknown };
  [key: string]: unknown;
}

export interface Blueprint {
  apiVersion: string;
  kind: 'Blueprint';
  metadata: { name?: string; labels?: Record<string, string>; [key: string]: unknown };
  spec: {
    displayName: string;
    version: string;
    description?: string;
    icon?: string;
    source?: string;
    components: BlueprintComponent[];
    [key: string]: unknown;
  };
}

/** A Rancher ClusterRepo found next to a blueprint; it maps a chartRepo name to a URL. */
export interface ClusterRepoInfo {
  name: string;
  url?: string;
  gitRepo?: string;
  gitBranch?: string;
  path?: string;
}

/** Where a component's install form comes from. */
export type QuestionsMode = 'blueprint' | 'chart' | 'yaml';

export interface ParsedBlueprintFile {
  blueprints: { blueprint: Blueprint; docIndex: number }[];
  clusterRepos: ClusterRepoInfo[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Parse a YAML file that holds one or more Blueprints (and possibly ClusterRepos). */
export function parseBlueprintFile(text: string): ParsedBlueprintFile {
  const docs = parseAllDocuments(text);
  if (!Array.isArray(docs)) throw new Error('This file is empty.');
  const out: ParsedBlueprintFile = { blueprints: [], clusterRepos: [] };
  docs.forEach((doc, docIndex) => {
    if (doc.errors.length) throw new Error(`Invalid YAML: ${doc.errors[0].message}`);
    const raw = doc.toJSON() as Record<string, unknown> | null;
    if (!isObj(raw)) return;
    const api = String(raw.apiVersion ?? '');
    if (raw.kind === 'Blueprint' && api.startsWith('ai-factory.suse.com/')) {
      const spec = raw.spec;
      if (!isObj(spec) || !Array.isArray(spec.components) || !spec.components.length) {
        throw new Error('The Blueprint has no spec.components.');
      }
      spec.components.forEach((c, i) => {
        if (!isObj(c) || typeof c.chartName !== 'string' || !c.chartName) throw new Error(`Component ${i + 1} has no chartName.`);
      });
      const bp = raw as unknown as Blueprint;
      bp.metadata = isObj(bp.metadata) ? bp.metadata : {};
      bp.spec.displayName = String(bp.spec.displayName ?? '');
      bp.spec.version = String(bp.spec.version ?? '');
      for (const c of bp.spec.components) {
        c.chartRepo = String(c.chartRepo ?? '');
        c.chartVersion = String(c.chartVersion ?? '');
      }
      out.blueprints.push({ blueprint: bp, docIndex });
    } else if (raw.kind === 'ClusterRepo' && api.startsWith('catalog.cattle.io/')) {
      const meta = raw.metadata as { name?: string } | undefined;
      const spec = (raw.spec ?? {}) as Record<string, string>;
      if (meta?.name) out.clusterRepos.push({ name: meta.name, url: spec.url, gitRepo: spec.gitRepo, gitBranch: spec.gitBranch });
    }
  });
  if (!out.blueprints.length) {
    throw new Error('No SUSE AI Factory Blueprint in this file (expected kind: Blueprint, apiVersion: ai-factory.suse.com/v1alpha1).');
  }
  return out;
}

/** How the component's form is defined today. */
export function componentMode(c: BlueprintComponent): QuestionsMode {
  if (!c.questions) return 'chart';
  return Array.isArray(c.questions.questions) && c.questions.questions.length ? 'blueprint' : 'yaml';
}

/** The questions embedded in a component, as a questions document. */
export function componentQuestions(c: BlueprintComponent): QuestionsDoc {
  if (!c.questions) return { questions: [] };
  const { questions, ...extra } = c.questions;
  const doc = parseQuestionsYaml(JSON.stringify({ questions: Array.isArray(questions) ? questions : [] }));
  return { questions: doc.questions, extra: Object.keys(extra).length ? extra : undefined };
}

/** Embed (or drop) questions in a component according to the mode. Returns a new component. */
export function withComponentQuestions(c: BlueprintComponent, mode: QuestionsMode, doc?: QuestionsDoc): BlueprintComponent {
  const { questions: _old, ...rest } = c;
  if (mode === 'chart') return rest as BlueprintComponent;
  const list = mode === 'yaml' ? [] : (doc?.questions ?? []).map(orderedQuestion);
  return { ...rest, questions: { ...(doc?.extra ?? {}), questions: list } } as BlueprintComponent;
}

// Setup questions -------------------------------------------------------------
//
// spec.questions is one shared "Blueprint setup" form shown before the
// per-component forms. Each question names its target `component` (a
// chartName) and a `variable` within that component's values. AI Factory
// renders it with variables qualified as "<component>.<variable>" (and show_if
// uses that form), so the editor works on qualified variables too.

/** The blueprint's setup questions with variables qualified as "<component>.<variable>". */
export function setupQuestions(bp: Blueprint): QuestionsDoc {
  const raw = bp.spec.questions;
  if (!isObj(raw)) return { questions: [] };
  const { questions, ...extra } = raw;
  const qualify = (list: unknown[]): unknown[] =>
    list.filter(isObj).map((q) => {
      const { component, subquestions, ...rest } = q;
      const out: Record<string, unknown> = { ...rest, variable: component ? `${String(component)}.${String(q.variable ?? '')}` : String(q.variable ?? '') };
      if (Array.isArray(subquestions)) out.subquestions = qualify(subquestions);
      return out;
    });
  const doc = parseQuestionsYaml(JSON.stringify({ questions: Array.isArray(questions) ? qualify(questions) : [] }));
  return { questions: doc.questions, extra: Object.keys(extra).length ? extra : undefined };
}

/** The component a qualified variable targets: the longest chartName it starts with. */
export function splitSetupVariable(variable: string, components: string[]): { component?: string; variable: string } {
  const hit = components.filter((c) => variable.startsWith(`${c}.`)).sort((a, b) => b.length - a.length)[0];
  return hit ? { component: hit, variable: variable.slice(hit.length + 1) } : { variable };
}

/** Write setup questions (qualified variables) into spec.questions; none removes it. Returns a new blueprint. */
export function withSetupQuestions(bp: Blueprint, doc: QuestionsDoc | undefined): Blueprint {
  const { questions: _old, ...spec } = bp.spec;
  if (!doc?.questions.length) return { ...bp, spec: spec as Blueprint['spec'] };
  const names = bp.spec.components.map((c) => c.chartName);
  const unqualify = (q: Question): Record<string, unknown> => {
    const { component, variable } = splitSetupVariable(q.variable, names);
    const { variable: _v, subquestions, ...rest } = orderedQuestion(q);
    const out: Record<string, unknown> = { ...(component ? { component } : {}), variable, ...rest };
    if (q.subquestions?.length) out.subquestions = q.subquestions.map(unqualify);
    return out;
  };
  return { ...bp, spec: { ...spec, questions: { ...(doc.extra ?? {}), questions: doc.questions.map(unqualify) } } as Blueprint['spec'] };
}

/** A setup label that says which component it sets: "open-webui: Service Type". */
export function setupLabel(component: string, label: string | undefined, variable: string): string {
  const base = (label || variable).trim();
  const lower = base.toLowerCase();
  if (lower.startsWith(`${component.toLowerCase()}:`) || lower.startsWith(`${component.toLowerCase()} `)) return base;
  return `${component}: ${base}`;
}

/** Setup questions (and subquestions) whose labels do not name their component, with the fix applied. Returns a new list and how many changed. */
export function withComponentLabels(questions: Question[], components: string[]): { questions: Question[]; changed: number } {
  let changed = 0;
  const fix = (q: Question): Question => {
    const { component, variable } = splitSetupVariable(q.variable, components);
    let out = q;
    if (component) {
      const label = setupLabel(component, q.label, variable);
      if (label !== q.label) {
        out = { ...q, label };
        changed++;
      }
    }
    return q.subquestions?.length ? { ...out, subquestions: q.subquestions.map(fix) } : out;
  };
  return { questions: questions.map(fix), changed };
}

/** Prefix every variable in a show_if expression ("a=1&&b!=x||c=true") with the component. */
export function qualifyShowIf(expr: string, component: string): string {
  return expr
    .split(/(&&|\|\|)/)
    .map((part) => {
      if (part === '&&' || part === '||') return part;
      const m = part.match(/^(\s*)([^=!\s][^=!]*?)(\s*!?=.*)$/s);
      return m ? `${m[1]}${component}.${m[2]}${m[3]}` : part;
    })
    .join('');
}

/**
 * A component's questions as setup questions: variables and show_if qualified
 * with the component, labels naming it, and subquestions made top-level
 * questions with show_if (AI Factory always shows setup subquestions).
 */
export function toSetupQuestions(component: string, questions: Question[]): Question[] {
  const out: Question[] = [];
  const convert = (q: Question, parentIf?: string) => {
    const { subquestions, show_subquestion_if, ...rest } = q;
    const own = q.show_if ? qualifyShowIf(q.show_if, component) : undefined;
    const show_if = [parentIf, own].filter(Boolean).join('&&') || undefined;
    out.push({
      ...rest,
      variable: `${component}.${q.variable}`,
      label: setupLabel(component, q.label, q.variable),
      ...(show_if ? { show_if } : {}),
    });
    if (subquestions?.length) {
      const cond = `${component}.${q.variable}=${String(show_subquestion_if ?? 'true')}`;
      const forSubs = [parentIf, own, cond].filter(Boolean).join('&&');
      for (const sq of subquestions) convert({ ...sq, group: sq.group ?? q.group }, forSubs);
    }
  };
  questions.forEach((q) => convert(q));
  return out;
}

/**
 * Subquestions as top-level questions right after their parent, shown with
 * show_if="<parent>=<show_subquestion_if>" (AI Factory's setup form always
 * shows subquestions). Other properties, such as editor ids, are kept.
 */
export function flattenSubquestions<T extends Question>(questions: T[]): { questions: T[]; changed: number } {
  let changed = 0;
  const out: T[] = [];
  for (const q of questions) {
    if (!q.subquestions?.length) {
      out.push(q);
      continue;
    }
    const { subquestions, show_subquestion_if, ...parent } = q;
    out.push(parent as T);
    const cond = `${q.variable}=${String(show_subquestion_if ?? 'true')}`;
    for (const sub of subquestions as T[]) {
      changed++;
      const show_if = [q.show_if, cond, sub.show_if].filter(Boolean).join('&&');
      out.push({ ...sub, group: sub.group ?? q.group, show_if });
    }
  }
  return { questions: out, changed };
}

/** Problems AI Factory would reject in the setup form: questions must target a component. */
export function validateSetupQuestions(doc: QuestionsDoc, components: string[]): Issue[] {
  const issues: Issue[] = [];
  const visit = (q: Question) => {
    if (q.variable && !splitSetupVariable(q.variable, components).component) {
      issues.push({
        level: 'error',
        variable: q.variable,
        message: `${q.variable} does not start with a component name (${components.join(', ')}); setup questions set a component's values`,
      });
    }
    if (q.subquestions?.length) {
      issues.push({
        level: 'warning',
        variable: q.variable,
        message: `${q.variable}: AI Factory shows setup subquestions even when show_subquestion_if does not match; make them top-level questions with show_if="${q.variable}=${String(q.show_subquestion_if ?? 'true')}"`,
      });
    }
    q.subquestions?.forEach(visit);
  };
  doc.questions.forEach(visit);
  return issues;
}

/** Blueprint slug: the display name lowercased, non-alphanumeric runs replaced by "-". */
export function blueprintSlug(displayName: string): string {
  return displayName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** metadata.name for a Blueprint version, e.g. "RAG Chatbot" 1.2.0 -> rag-chatbot-1-2-0. */
export function blueprintResourceName(displayName: string, version: string): string {
  const v = version.split('+')[0].toLowerCase().replace(/\./g, '-');
  return [blueprintSlug(displayName), v].filter(Boolean).join('-');
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[a-zA-Z0-9.-]+)?(\+[a-zA-Z0-9.-]+)?$/;
const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const ICON = /^(data:image\/(png|gif|jpeg|webp);base64,[A-Za-z0-9+/=]+|https:\/\/[^\s"'<>]+)$/;

export const isSemver = (v: string) => SEMVER.test(v);

/** Set metadata.name and the grouping labels from the display name and version. */
export function withConventionalNames(bp: Blueprint): Blueprint {
  const slug = blueprintSlug(bp.spec.displayName);
  return {
    ...bp,
    metadata: {
      ...bp.metadata,
      name: blueprintResourceName(bp.spec.displayName, bp.spec.version),
      labels: { ...(bp.metadata.labels ?? {}), [BLUEPRINT_NAME_LABEL]: slug, [BLUEPRINT_VERSION_LABEL]: bp.spec.version },
    },
  };
}

/** Problems the operator's CRD validation or naming convention would reject. */
export function validateBlueprint(bp: Blueprint): Issue[] {
  const issues: Issue[] = [];
  const err = (message: string) => issues.push({ level: 'error', message });
  const s = bp.spec;
  if (!s.displayName?.trim()) err('The blueprint needs a display name.');
  if (!isSemver(s.version ?? '')) err(`Version "${s.version ?? ''}" is not semver (for example 1.0.0).`);
  if (s.source && !(BLUEPRINT_ORIGINS as readonly string[]).includes(s.source)) err(`Source must be one of ${BLUEPRINT_ORIGINS.join(', ')}.`);
  if (s.icon && !ICON.test(s.icon)) err('The icon must be an https URL or a base64 png/gif/jpeg/webp data: URI.');
  if (!s.components.length) err('A blueprint needs at least one component.');
  const seen = new Set<string>();
  for (const c of s.components) {
    if (seen.has(c.chartName)) err(`Component ${c.chartName} appears twice; chartName must be unique.`);
    seen.add(c.chartName);
    if (!c.chartRepo) err(`${c.chartName}: chartRepo (the Rancher ClusterRepo name) is required.`);
    if (!c.chartVersion) err(`${c.chartName}: chartVersion is required.`);
    if (typeof c.releaseName === 'string' && (c.releaseName.length > 53 || !DNS_LABEL.test(c.releaseName))) {
      err(`${c.chartName}: releaseName must be a DNS label of at most 53 characters.`);
    }
  }
  const name = bp.metadata.name ?? '';
  if (name && (name.length > 253 || !/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(name))) err(`metadata.name "${name}" is not a valid resource name.`);
  const expected = blueprintResourceName(s.displayName ?? '', s.version ?? '');
  // Some catalogs name versions after the blueprint-name label instead of the display name.
  const label = bp.metadata.labels?.[BLUEPRINT_NAME_LABEL];
  const fromLabel = label ? blueprintResourceName(label, s.version ?? '') : '';
  if (name && expected && name !== expected && name !== fromLabel) {
    issues.push({ level: 'warning', message: `metadata.name is "${name}"; the AI Factory convention for this name and version is "${expected}".` });
  }
  return issues;
}

/**
 * Overlay blueprint component values onto the chart's values.yaml, keeping the
 * chart's comments. Maps merge key by key; lists and scalars are replaced, as
 * Helm does. Returns the merged YAML and the dotted paths the blueprint sets.
 */
export function overlayValues(valuesYaml: string, overlay: Record<string, unknown> | undefined): { yaml: string; paths: string[] } {
  if (!overlay || !Object.keys(overlay).length) return { yaml: valuesYaml, paths: [] };
  const doc = parseDocument(valuesYaml?.trim() ? valuesYaml : '{}');
  if (doc.errors.length || !isMap(doc.contents)) doc.contents = doc.createNode({}) as never;
  const paths: string[] = [];
  const leaves = (dotted: string, v: unknown) => {
    if (isObj(v) && Object.keys(v).length) for (const [k, c] of Object.entries(v)) leaves(joinPath(dotted, k), c);
    else paths.push(dotted);
  };
  const apply = (keys: string[], dotted: string, value: unknown) => {
    if (isObj(value) && Object.keys(value).length) {
      const existing = keys.length ? doc.getIn(keys, true) : doc.contents;
      if (isMap(existing)) {
        for (const [k, v] of Object.entries(value)) apply([...keys, k], joinPath(dotted, k), v);
        return;
      }
    }
    doc.setIn(keys, doc.createNode(value));
    leaves(dotted, value);
  };
  apply([], '', overlay);
  return { yaml: doc.toString({ lineWidth: 0 }), paths };
}

/** Which component values to write into a new blueprint. */
export type BlueprintValues = 'none' | 'questions' | 'all';

/** Values for a new component: none, just what the questions ask about, or every chart value. */
export function componentValuesFor(chartValues: Record<string, unknown>, questions: Question[], which: BlueprintValues): Record<string, unknown> | undefined {
  if (which === 'none') return undefined;
  if (which === 'all') return structuredClone(chartValues);
  const out: Record<string, unknown> = {};
  const visit = (q: Question) => {
    const v = getPath(chartValues, q.variable);
    if (v !== undefined && q.variable) setPath(out, q.variable, structuredClone(v));
    q.subquestions?.forEach(visit);
  };
  questions.forEach(visit);
  return Object.keys(out).length ? out : undefined;
}

export interface NewBlueprintOptions {
  displayName: string;
  version: string;
  description?: string;
  source?: BlueprintOrigin;
  icon?: string;
}

/** A new, empty Blueprint following the AI Factory naming convention. */
export function newBlueprint(opts: NewBlueprintOptions, components: BlueprintComponent[] = []): Blueprint {
  const spec: Blueprint['spec'] = { displayName: opts.displayName, version: opts.version, components };
  if (opts.description?.trim()) spec.description = opts.description.trim();
  if (opts.icon?.trim()) spec.icon = opts.icon.trim();
  if (opts.source) spec.source = opts.source;
  return withConventionalNames({ apiVersion: BLUEPRINT_API_VERSION, kind: 'Blueprint', metadata: {}, spec });
}

/** A component for a chart (questions are embedded later by withComponentQuestions). */
export function componentFor(chart: LoadedChart, chartRepo: string, values?: Record<string, unknown>): BlueprintComponent {
  const c: BlueprintComponent = { chartRepo, chartName: chart.metadata.name, chartVersion: String(chart.metadata.version) };
  if (values && Object.keys(values).length) c.values = values;
  return c;
}

// Serialization ---------------------------------------------------------------

/** Many hand-written manifests put "- " level with the parent key; keep their style. */
function usesFlushSequences(text: string): boolean {
  const flush = /^( *)[^\s#-][^\n]*:[ \t]*\n\1- /m.test(text);
  const indented = /^( *)[^\s#-][^\n]*:[ \t]*\n\1  - /m.test(text);
  return flush && !indented;
}

const STRINGIFY = { lineWidth: 0 } as const;

interface Edit {
  start: number;
  end: number;
  text: string;
}

const keyOf = (p: Pair) => String((p.key as Scalar | null)?.value ?? p.key);
const startOf = (n: unknown) => (n as Node | null)?.range?.[0] ?? 0;

/**
 * Compute minimal text edits that turn the map at `map` into `next`. Unchanged
 * pairs are left byte for byte; changed block maps are patched key by key;
 * anything else (scalars, lists, flow maps) is rewritten as a whole pair.
 */
function patchMap(src: string, map: YAMLMap, next: Record<string, unknown>, flush: boolean, edits: Edit[]) {
  const col = (offset: number) => offset - src.lastIndexOf('\n', offset - 1) - 1;
  const lineStart = (offset: number) => src.lastIndexOf('\n', offset - 1) + 1;
  const lineEnd = (offset: number) => {
    const i = src.indexOf('\n', offset);
    return i < 0 ? src.length : i;
  };
  const valueEnd = (p: Pair) => {
    let end = (p.value as Node | null)?.range?.[1] ?? (p.key as Node).range![1];
    while (end > 0 && /\s/.test(src[end - 1])) end--;
    return end;
  };
  const render = (key: string, value: unknown, indent: number) =>
    stringify({ [key]: value }, { ...STRINGIFY, indentSeq: !flush })
      .replace(/\n$/, '')
      .split('\n')
      .map((l, i) => (i && l ? ' '.repeat(indent) + l : l))
      .join('\n');

  const first = map.items[0];
  const indent = first ? col(startOf(first.key)) : 0;
  const present = new Set<string>();
  for (const pair of map.items) {
    const k = keyOf(pair);
    present.add(k);
    const value = next[k];
    if (value === undefined) {
      const from = lineStart(startOf(pair.key));
      edits.push({ start: from, end: Math.min(src.length, lineEnd(valueEnd(pair)) + 1), text: '' });
      continue;
    }
    const node = pair.value as Node | null;
    const old = node && 'toJSON' in node ? (node as { toJSON(): unknown }).toJSON() : null;
    if (deepEqual(old, value)) continue;
    if (isMap(node) && !node.flow && isObj(value) && Object.keys(value).length) {
      patchMap(src, node as YAMLMap, value, flush, edits);
      continue;
    }
    if (isSeq(node) && !node.flow && node.items.length && Array.isArray(value) && value.every(isObj)) {
      const items = node.items as YAMLMap[];
      if (items.every((it) => isMap(it) && !it.flow && it.items.length)) {
        const ids = items.map((it) => (k === 'components' ? String(it.get('chartName') ?? '') : ''));
        const newIds = value.map((v) => (k === 'components' ? String((v as Record<string, unknown>).chartName ?? '') : ''));
        if (items.length === value.length && ids.every((id, i) => id === newIds[i])) {
          items.forEach((it, i) => patchMap(src, it, value[i] as Record<string, unknown>, flush, edits));
          continue;
        }
        if (k === 'components' && ids.every(Boolean) && new Set(ids).size === ids.length) {
          // Components were added, removed or reordered: move each one's original text.
          const spans = items.map((it, i) => ({
            start: lineStart(startOf(it)),
            end: i + 1 < items.length ? lineStart(startOf(items[i + 1])) : Math.min(src.length, lineEnd(valueEnd(pair)) + 1),
          }));
          const dash = ' '.repeat(Math.max(0, col(startOf(items[0])) - 2));
          const pieces = value.map((v) => {
            const i = ids.indexOf(String((v as Record<string, unknown>).chartName));
            if (i < 0) {
              const text = stringify([v], { ...STRINGIFY, indentSeq: !flush });
              return text.split('\n').map((l) => (l ? dash + l : l)).join('\n');
            }
            const span = spans[i];
            const sub: Edit[] = [];
            patchMap(src, items[i], v as Record<string, unknown>, flush, sub);
            let text = src.slice(span.start, span.end);
            for (const e of sub.filter((e) => e.start >= span.start && e.end <= span.end).sort((a, b) => b.start - a.start)) {
              text = text.slice(0, e.start - span.start) + e.text + text.slice(e.end - span.start);
            }
            return text.endsWith('\n') ? text : `${text}\n`;
          });
          const end = spans[spans.length - 1].end;
          let joined = pieces.join('');
          if (end === src.length && !src.endsWith('\n')) joined = joined.replace(/\n$/, '');
          edits.push({ start: spans[0].start, end, text: joined });
          continue;
        }
      }
    }
    edits.push({ start: startOf(pair.key), end: valueEnd(pair), text: render(k, value, col(startOf(pair.key))) });
  }
  let added = Object.entries(next).filter(([k, v]) => v !== undefined && !present.has(k));
  // A new spec.questions reads best before the components it configures.
  const comps = map.items.find((p) => keyOf(p) === 'components');
  const setup = added.find(([k]) => k === 'questions');
  if (comps && setup && isSeq(comps.value)) {
    const at = lineStart(startOf(comps.key));
    edits.push({ start: at, end: at, text: `${' '.repeat(indent)}${render('questions', setup[1], indent)}\n` });
    added = added.filter((a) => a !== setup);
  }
  if (added.length) {
    const last = map.items[map.items.length - 1];
    const at = last ? lineEnd(valueEnd(last)) : src.length;
    edits.push({ start: at, end: at, text: added.map(([k, v]) => `\n${' '.repeat(indent)}${render(k, v, indent)}`).join('') });
  }
}

/** Write a blueprint as YAML in conventional key order. */
function freshBlueprintYaml(bp: Blueprint): string {
  const { displayName, version, description, source, icon, components: _c, questions, ...otherSpec } = bp.spec;
  const ordered = {
    apiVersion: bp.apiVersion,
    kind: bp.kind,
    metadata: bp.metadata,
    spec: {
      displayName,
      version,
      ...(description ? { description } : {}),
      ...(source ? { source } : {}),
      ...(icon ? { icon } : {}),
      ...otherSpec,
      ...(questions ? { questions } : {}),
      components: bp.spec.components.map((c) => {
        const { chartRepo, chartName, chartVersion, values, questions: q, ...rest } = c;
        return { chartRepo, chartName, chartVersion, ...rest, ...(values ? { values } : {}), ...(q ? { questions: q } : {}) };
      }),
    },
  };
  return new Document(ordered).toString(STRINGIFY);
}

/**
 * Write a blueprint as YAML. With the original file, only the parts that
 * changed are rewritten: comments, formatting and other documents (such as
 * ClusterRepos) stay exactly as they were.
 */
export function serializeBlueprint(bp: Blueprint, original?: { text: string; docIndex: number }): string {
  if (original?.text) {
    const src = original.text;
    const docs = parseAllDocuments(src);
    const target = Array.isArray(docs) ? docs[original.docIndex] : undefined;
    if (target && !target.errors.length && isMap(target.contents) && !(target.contents as YAMLMap).flow) {
      const edits: Edit[] = [];
      patchMap(src, target.contents as YAMLMap, JSON.parse(JSON.stringify(bp)) as Record<string, unknown>, usesFlushSequences(src), edits);
      edits.sort((a, b) => b.start - a.start);
      let out = src;
      for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
      return out;
    }
  }
  return freshBlueprintYaml(bp);
}

// Install preview -------------------------------------------------------------

export interface ComponentAnswers {
  chartName: string;
  questions: Question[];
  answers: Answers;
  /** The component's effective defaults (chart values with blueprint values applied). */
  values: Record<string, unknown>;
}

/**
 * The AIWorkload an install with these answers would create. Like the AI
 * Factory UI, only answers that differ from the blueprint defaults are saved.
 */
export function aiWorkloadFor(
  bp: Blueprint,
  components: ComponentAnswers[],
  targetNamespace?: string,
  /** Setup form answers; variables qualified as "<component>.<variable>". */
  setup?: { questions: Question[]; answers: Answers },
): string {
  const slug = bp.metadata.labels?.[BLUEPRINT_NAME_LABEL] ?? blueprintSlug(bp.spec.displayName);
  const defaults = Object.fromEntries(components.map((c) => [c.chartName, c.values]));
  // Setup answers become component overrides; the component forms come later and win.
  const shared = setup ? answersToValues(setup.questions, setup.answers, defaults) : {};
  const componentValues = components
    .map((c) => ({
      componentName: c.chartName,
      values: mergeMaps((shared[c.chartName] as Record<string, unknown>) ?? {}, answersToValues(c.questions, c.answers, c.values)),
    }))
    .filter((c) => Object.keys(c.values).length);
  const doc = {
    apiVersion: BLUEPRINT_API_VERSION,
    kind: 'AIWorkload',
    metadata: { name: slug || 'my-workload' },
    spec: {
      displayName: bp.spec.displayName || slug,
      source: { sourceType: 'Blueprint', blueprint: { name: slug, version: bp.spec.version } },
      targetNamespace: targetNamespace || slug || 'default',
      targetClusters: ['local'],
      ...(componentValues.length ? { componentValues } : {}),
    },
  };
  return new Document(doc).toString(STRINGIFY);
}

function mergeMaps(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(a);
  for (const [k, v] of Object.entries(b)) out[k] = isObj(v) && isObj(out[k]) ? mergeMaps(out[k] as Record<string, unknown>, v) : v;
  return out;
}

/** Values for the setup form: each component's effective values under its chartName. */
export function setupValues(components: { chartName: string; values: Record<string, unknown> }[]): Record<string, unknown> {
  return Object.fromEntries(components.map((c) => [c.chartName, c.values]));
}

/** The component's effective values (chart values with blueprint values applied). */
export function componentDefaults(chartValuesYaml: string, overlay?: Record<string, unknown>): Record<string, unknown> {
  return parseValues(overlayValues(chartValuesYaml, overlay).yaml).data;
}

/** Component values as YAML text, for editing. */
export function valuesToYaml(values: Record<string, unknown> | undefined): string {
  return values && Object.keys(values).length ? stringify(values, STRINGIFY) : '';
}

/** Parse edited component values; empty text means none. Throws on anything but a map. */
export function parseValuesMap(text: string): Record<string, unknown> | undefined {
  if (!text.trim()) return undefined;
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`Invalid YAML: ${doc.errors[0].message}`);
  const v = doc.toJSON() as unknown;
  if (v === null || v === undefined) return undefined;
  if (!isObj(v)) throw new Error('Values must be a YAML map (key: value).');
  return v;
}
