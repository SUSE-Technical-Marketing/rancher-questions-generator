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
  sub?: string[];
}

const RULES: Rule[] = [
  { suffix: 'replicaCount', label: 'Replicas' },
  { suffix: 'image.tag', label: 'Image Tag' },
  { suffix: 'service.type', label: 'Service Type' },
  { suffix: ['service.port', 'service.ports.http'], label: 'Service Port' },
  { suffix: 'ingress.enabled', label: 'Enable Ingress', toggle: true, sub: ['ingress.className', 'ingress.hosts[0].host', 'ingress.host', 'ingress.hostname'] },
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
      .filter((m): m is { path: string; prefix: string } => m.prefix !== undefined && !used.has(m.path))
      .filter((m) => m.prefix.split('.').filter(Boolean).length <= maxDepth)
      .filter((m) => {
        const n = values.byPath.get(m.path)!;
        return n.kind !== 'object' && n.kind !== 'array';
      });
    const depth = Math.min(...found.map((m) => m.prefix.split('.').filter(Boolean).length));
    for (const { path, prefix } of found.filter((m) => m.prefix.split('.').filter(Boolean).length === depth)) {
      const q = questionFor(values, path, schema);
      if (rule.label) q.label = rule.label;
      used.add(path);
      if (rule.toggle && q.type === 'boolean') {
        const subs: Question[] = [];
        for (const s of rule.sub ?? []) {
          const sp = prefix + s;
          const sn = values.byPath.get(sp);
          if (!sn || sn.kind === 'object' || sn.kind === 'array' || used.has(sp)) continue;
          subs.push(questionFor(values, sp, schema));
          used.add(sp);
        }
        if (subs.length) {
          q.show_subquestion_if = true;
          q.subquestions = subs.map(({ group: _g, ...rest }) => rest as Question);
        }
      }
      out.push(q);
    }
  }
  return out;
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
