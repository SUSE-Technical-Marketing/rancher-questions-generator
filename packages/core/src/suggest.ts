import { parseSchema, questionFor } from './infer';
import type { LoadedChart, Question } from './types';
import { parseValues, type ParsedValues } from './values';

/**
 * Paths worth asking about in almost any chart, matched as suffixes so they
 * also apply inside umbrella charts (e.g. "ollama.persistentVolume.size").
 * `toggle` paths become boolean questions with the following entries as subquestions.
 */
interface Rule {
  /** One suffix, or alternative spellings of the same setting (the shallowest match wins). */
  suffix: string | string[];
  label?: string;
  toggle?: boolean;
  /** Subquestion paths; an inner list holds alternative spellings (the first the chart has wins). */
  sub?: (string | string[])[];
}

/** Ingress settings asked when the ingress is enabled; the first spelling a chart has wins. */
const INGRESS_SUBS = ['ingress.className', ['ingress.host', 'ingress.hostname', 'ingress.hosts[0].host'], 'ingress.tls'];

/**
 * Fields that depend on the Service type, shown with show_if. Each entry lists
 * spellings of one setting; the types it applies to; and its label.
 */
const SERVICE_EXTRAS: { paths: string[]; types: string[]; label: string }[] = [
  // Each type asks only what matters for it: the port for ClusterIP, the node port for
  // NodePort, the load balancer fields for LoadBalancer. Hidden fields keep their defaults.
  { paths: ['service.port', 'service.ports.http'], types: ['ClusterIP'], label: 'Service Port' },
  { paths: ['service.nodePort', 'service.nodePorts.http', 'service.nodePorts.https'], types: ['NodePort'], label: 'Node Port' },
  { paths: ['service.loadBalancerIP'], types: ['LoadBalancer'], label: 'Load Balancer IP' },
  { paths: ['service.loadBalancerClass'], types: ['LoadBalancer'], label: 'Load Balancer Class' },
];

const RULES: Rule[] = [
  { suffix: 'replicaCount', label: 'Replicas' },
  { suffix: 'image.tag', label: 'Image Tag' },
  { suffix: 'service.type', label: 'Service Type' },
  { suffix: ['service.port', 'service.ports.http'], label: 'Service Port' },
  { suffix: 'ingress.enabled', label: 'Enable Ingress', toggle: true, sub: INGRESS_SUBS },
  { suffix: 'persistence.enabled', label: 'Enable Persistent Storage', toggle: true, sub: ['persistence.size', 'persistence.storageClass'] },
  { suffix: 'persistentVolume.enabled', label: 'Enable Persistent Storage', toggle: true, sub: ['persistentVolume.size', 'persistentVolume.storageClass'] },
  { suffix: 'gpu.enabled', label: 'Enable GPU', toggle: true, sub: ['gpu.type', 'gpu.number', 'gpu.count'] },
  { suffix: 'resources.requests.cpu', label: 'CPU Request' },
  { suffix: 'resources.requests.memory', label: 'Memory Request' },
  { suffix: 'resources.limits.cpu', label: 'CPU Limit' },
  { suffix: 'resources.limits.memory', label: 'Memory Limit' },
  { suffix: 'autoscaling.enabled', label: 'Enable Autoscaling', toggle: true, sub: ['autoscaling.minReplicas', 'autoscaling.maxReplicas'] },
];

function matches(path: string, suffix: string): string | undefined {
  if (path === suffix) return '';
  if (path.endsWith('.' + suffix)) return path.slice(0, -suffix.length);
  return undefined;
}

/** Suggest questions for a chart. Existing questions.yaml entries are kept and win on conflicts. */
export function suggestQuestions(values: ParsedValues, schemaText?: string, maxDepth = 3): Question[] {
  const schema = parseSchema(schemaText);
  const out: Question[] = [];
  const used = new Set<string>();
  const paths = [...values.byPath.keys()].filter((p) => p.split('.').length <= maxDepth + 3);

  for (const rule of RULES) {
    // Only the outermost match: "image.tag", not "metrics.image.tag" as well.
    const suffixes = Array.isArray(rule.suffix) ? rule.suffix : [rule.suffix];
    const found = paths
      .flatMap((path) => suffixes.map((suffix) => ({ path, prefix: matches(path, suffix) })))
      .filter((m): m is { path: string; prefix: string } => m.prefix !== undefined)
      .filter((m) => m.prefix.split('.').filter(Boolean).length <= maxDepth)
      .filter((m) => {
        const n = values.byPath.get(m.path)!;
        return n.kind !== 'object' && n.kind !== 'array';
      });
    const depth = Math.min(...found.map((m) => m.prefix.split('.').filter(Boolean).length));
    // The outermost depth is decided before skipping paths already asked (for example a
    // Service port added with its Service type), so nested copies are never picked instead.
    for (const { path, prefix } of found.filter((m) => m.prefix.split('.').filter(Boolean).length === depth && !used.has(m.path))) {
      const q = questionFor(values, path, schema);
      if (rule.label) q.label = rule.label;
      used.add(path);
      out.push(...withCompanions(values, q, prefix, rule, used, schema));
    }
  }
  return out;
}

const scalar = (values: ParsedValues, p: string) => {
  const n = values.byPath.get(p);
  return !!n && n.kind !== 'object' && n.kind !== 'array';
};

/**
 * A question plus the ones that belong with it: a toggle's settings as
 * subquestions, and for a Service type its port, node port and load balancer
 * fields with show_if on the type. `used` holds variables already asked.
 */
function withCompanions(values: ParsedValues, q: Question, prefix: string, rule: Rule | undefined, used: Set<string>, schema?: ReturnType<typeof parseSchema>): Question[] {
  const pick = (alts: string | string[]) => (Array.isArray(alts) ? alts : [alts]).map((a) => prefix + a).find((p) => scalar(values, p) && !used.has(p));
  if (rule?.toggle && q.type === 'boolean') {
    const subs: Question[] = [];
    for (const s of rule.sub ?? []) {
      const sp = pick(s);
      if (!sp) continue;
      subs.push(questionFor(values, sp, schema));
      used.add(sp);
    }
    if (subs.length) {
      q.show_subquestion_if = true;
      q.subquestions = subs.map(({ group: _g, ...rest }) => rest as Question);
    }
    return [q];
  }
  if (q.variable === `${prefix}service.type`) {
    const out = [q];
    for (const extra of SERVICE_EXTRAS) {
      const p = pick(extra.paths);
      if (!p) continue;
      const c = questionFor(values, p, schema);
      c.label = extra.label;
      c.group = q.group;
      if (extra.types.length) c.show_if = extra.types.map((t) => `${q.variable}=${t}`).join('||');
      used.add(p);
      out.push(c);
    }
    return out;
  }
  return [q];
}

/**
 * The question for a value picked in the values tree, with the questions that
 * belong with it (see withCompanions). `have` holds variables already asked.
 */
export function questionsForPick(values: ParsedValues, path: string, have: Set<string>, schemaText?: string): Question[] {
  const schema = parseSchema(schemaText);
  const q = questionFor(values, path, schema);
  for (const rule of RULES) {
    const suffixes = Array.isArray(rule.suffix) ? rule.suffix : [rule.suffix];
    for (const suffix of suffixes) {
      const prefix = matches(path, suffix);
      if (prefix === undefined) continue;
      if (rule.label) q.label = rule.label;
      return withCompanions(values, q, prefix, rule, new Set([...have, path]), schema);
    }
  }
  return [q];
}

/** Variables used anywhere in a list of questions (including subquestions). */
export function allVariables(questions: Question[]): string[] {
  return questions.flatMap((q) => [q.variable, ...allVariables(q.subquestions ?? [])]);
}

/** Merge suggestions into existing questions without duplicating variables. */
export function mergeQuestions(existing: Question[], suggested: Question[]): Question[] {
  const have = new Set(allVariables(existing));
  const extra = suggested
    .filter((q) => !have.has(q.variable))
    .map((q) => ({ ...q, subquestions: q.subquestions?.filter((s) => !have.has(s.variable)) }))
    .map((q) => (q.subquestions?.length ? q : { ...q, subquestions: undefined, show_subquestion_if: undefined }));
  return [...existing, ...extra].map(stripUndefined);
}

export function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/** Convenience: parse a loaded chart and produce its starting question list. */
export function initialQuestions(chart: LoadedChart, existing: Question[]): { values: ParsedValues; questions: Question[]; fromChart: boolean } {
  const values = parseValues(chart.valuesYaml);
  if (existing.length) return { values, questions: existing, fromChart: true };
  return { values, questions: suggestQuestions(values, chart.valuesSchema), fromChart: false };
}
