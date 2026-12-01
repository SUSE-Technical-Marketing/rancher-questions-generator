import { NETWORKING_SECTION, questionFor } from './infer';
import type { Question, QuestionType } from './types';
import type { ParsedValues } from './values';

/** A field in a quick-add template; `path` is matched as a suffix of a values path. */
interface Field {
  path: string;
  label: string;
  type?: QuestionType;
  options?: string[];
  default?: Question['default'];
  description?: string;
}

export interface Template {
  id: string;
  name: string;
  description: string;
  group: string;
  /** When set, the first field is a boolean toggle and the rest are its subquestions. */
  toggle?: boolean;
  fields: Field[];
}

export const TEMPLATES: Template[] = [
  {
    id: 'service',
    name: 'Service',
    description: 'Service type and port',
    group: NETWORKING_SECTION,
    fields: [
      { path: 'service.type', label: 'Service Type', type: 'enum', options: ['ClusterIP', 'NodePort', 'LoadBalancer'], default: 'ClusterIP' },
      { path: 'service.port', label: 'Service Port', type: 'int' },
    ],
  },
  {
    id: 'ingress',
    name: 'Ingress',
    description: 'Expose the app with an Ingress and hostname',
    group: NETWORKING_SECTION,
    toggle: true,
    fields: [
      { path: 'ingress.enabled', label: 'Enable Ingress', type: 'boolean', default: false },
      { path: 'ingress.className', label: 'Ingress Class' },
      { path: 'ingress.hosts[0].host', label: 'Hostname', type: 'hostname' },
    ],
  },
  {
    id: 'storage',
    name: 'Persistent storage',
    description: 'Enable a PVC, its size and storage class',
    group: 'Storage',
    toggle: true,
    fields: [
      { path: 'persistence.enabled', label: 'Enable Persistent Storage', type: 'boolean', default: true },
      { path: 'persistence.size', label: 'Volume Size', default: '10Gi' },
      { path: 'persistence.storageClass', label: 'Storage Class', type: 'storageclass' },
    ],
  },
  {
    id: 'resources',
    name: 'Resources',
    description: 'CPU and memory requests and limits',
    group: 'Resources',
    fields: [
      { path: 'resources.requests.cpu', label: 'CPU Request' },
      { path: 'resources.requests.memory', label: 'Memory Request' },
      { path: 'resources.limits.cpu', label: 'CPU Limit' },
      { path: 'resources.limits.memory', label: 'Memory Limit' },
    ],
  },
  {
    id: 'gpu',
    name: 'GPU',
    description: 'Run on NVIDIA GPUs',
    group: 'GPU',
    toggle: true,
    fields: [
      { path: 'gpu.enabled', label: 'Enable GPU', type: 'boolean', default: false },
      { path: 'gpu.type', label: 'GPU Type', type: 'enum', options: ['nvidia', 'amd'], default: 'nvidia' },
      { path: 'gpu.number', label: 'Number of GPUs', type: 'int', default: 1 },
    ],
  },
  {
    id: 'ollama-models',
    name: 'Ollama model',
    description: 'Model to pull and run at startup',
    group: 'Models',
    fields: [
      { path: 'ollama.models.pull[0]', label: 'Model to Pull', default: 'qwen2.5:0.5b', description: 'Ollama model name, e.g. llama3.2:1b' },
      { path: 'ollama.models.run[0]', label: 'Model to Run', default: 'qwen2.5:0.5b' },
    ],
  },
];

/** Find the values path that best matches a template suffix (shortest prefix wins). */
export function resolveField(values: ParsedValues, suffix: string): string | undefined {
  if (values.byPath.has(suffix)) return suffix;
  const base = suffix.replace(/\[\d+\].*$/, '');
  let best: string | undefined;
  for (const path of values.byPath.keys()) {
    if (path.endsWith('.' + base) && (!best || path.length < best.length)) best = path;
  }
  return best ? best.slice(0, best.length - base.length) + suffix : undefined;
}

/** Build questions for a template against the loaded values. */
export function applyTemplate(t: Template, values: ParsedValues): Question[] {
  const qs = t.fields.map((f) => {
    const path = resolveField(values, f.path) ?? f.path;
    const inferred = values.byPath.has(path) ? questionFor(values, path) : ({ variable: path, type: 'string' } as Question);
    const q: Question = { ...inferred, label: f.label, group: t.group };
    if (f.type) q.type = f.type;
    if (f.options) q.options = [...f.options];
    if (q.default === undefined && f.default !== undefined) q.default = f.default;
    if (f.description && !q.description) q.description = f.description;
    if (q.type !== 'enum') delete q.options;
    return q;
  });
  if (!t.toggle) return qs;
  const [head, ...rest] = qs;
  return [{ ...head, show_subquestion_if: true, subquestions: rest.map(({ group: _g, ...q }) => q as Question) }];
}
