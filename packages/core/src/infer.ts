import type { Question, QuestionType } from './types';
import { type ParsedValues, type ValueNode } from './values';

const ACRONYMS = new Map(
  ['api', 'cpu', 'dns', 'gpu', 'http', 'https', 'id', 'ip', 'llm', 'oci', 'pvc', 'tls', 'ui', 'url', 'uri', 'ssl', 'sso', 'db', 'dra', 'nfs', 'cidr', 'mtu', 's3'].map((a) => [a, a.toUpperCase()]),
);

/** "persistentVolume.storageClassName" → "Storage Class Name". */
export function humanize(path: string): string {
  const last = path.split('.').pop()!.replace(/\[\d+\]/g, '');
  return last
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((w) => ACRONYMS.get(w.toLowerCase()) ?? w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** The section every chart starts with: the first page of the install form, for the most-changed settings. */
export const TOP_SECTION = 'Quick Start';
/** Predefined section that holds Service questions (type, ports, load balancer). */
export const NETWORKING_SECTION = 'Networking';
/** Section for Ingress (and Gateway API) questions. */
export const INGRESS_SECTION = 'Ingress';
/** Sections a new project starts with, in order. */
export const DEFAULT_SECTIONS = [TOP_SECTION, NETWORKING_SECTION];

/** Map well-known top-level areas to friendly group names. */
const GROUP_RULES: [RegExp, string][] = [
  [/(^|\.)(image|images|imagePullSecrets|registry)(\.|$)/i, 'Image'],
  [/(^|\.)(ingress|gateway|httpRoute|route)(\.|$)/i, INGRESS_SECTION],
  [/(^|\.)(service|services)(\.|$)/i, NETWORKING_SECTION],
  [/(^|\.)(persistence|persistentVolume|storage|pvc|volume)s?(\.|$)/i, 'Storage'],
  [/(^|\.)(resources|limits|requests|autoscaling|hpa)(\.|$)/i, 'Resources'],
  [/(^|\.)(gpu|nvidia|runtimeClassName)(\.|$)/i, 'GPU'],
  [/(^|\.)(models?|llm|ollama\.models)(\.|$)/i, 'Models'],
  [/(^|\.)(auth|security|securityContext|rbac|serviceAccount|tls|certificate)s?(\.|$)/i, 'Security'],
  [/(^|\.)(metrics|monitoring|serviceMonitor|prometheus)(\.|$)/i, 'Monitoring'],
];

export function groupFor(path: string): string {
  for (const [re, name] of GROUP_RULES) if (re.test(path)) return name;
  return 'General';
}

const SECRET_RE = /(password|passwd|secret|token|apikey|api_key|privatekey|private_key|credential)s?$/i;

/** Pick a Rancher question type from a values node and its path. */
export function inferType(node: Pick<ValueNode, 'kind' | 'value' | 'path'>): QuestionType {
  const key = node.path.split('.').pop() ?? '';
  if (node.kind === 'boolean') return 'boolean';
  if (node.kind === 'number') return Number.isInteger(node.value) ? 'int' : 'float';
  if (/storageclass(name)?$/i.test(key)) return 'storageclass';
  if (/existing(claim|pvc)$/i.test(key)) return 'pvc';
  if (/existingsecret(name)?$/i.test(key)) return 'secret';
  if (SECRET_RE.test(key) && !/(name|ref|key)$/i.test(key.replace(SECRET_RE, ''))) return 'password';
  if (/^(host|hostname|fqdn|domain)$/i.test(key)) return 'hostname';
  if (typeof node.value === 'string' && node.value.includes('\n')) return 'multiline';
  return 'string';
}

const KNOWN_ENUMS: [RegExp, string[]][] = [
  [/(^|\.)service\.type$/i, ['ClusterIP', 'NodePort', 'LoadBalancer']],
  [/pullPolicy$/i, ['IfNotPresent', 'Always', 'Never']],
  [/accessMode$/i, ['ReadWriteOnce', 'ReadOnlyMany', 'ReadWriteMany', 'ReadWriteOncePod']],
  [/(^|\.)ingress\.pathType$/i, ['Prefix', 'Exact', 'ImplementationSpecific']],
  [/logLevel$/i, ['debug', 'info', 'warn', 'error']],
];

/** Schema fragment from values.schema.json for a single property. */
interface SchemaProp {
  type?: string | string[];
  enum?: unknown[];
  description?: string;
  title?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  default?: unknown;
  properties?: Record<string, SchemaProp>;
  required?: string[];
}

export function schemaFor(schema: SchemaProp | undefined, path: string): { prop?: SchemaProp; required: boolean } {
  let cur = schema;
  let required = false;
  for (const seg of path.split('.')) {
    if (!cur?.properties || /\[\d+\]/.test(seg)) return { required: false };
    required = !!cur.required?.includes(seg);
    cur = cur.properties[seg];
  }
  return { prop: cur, required };
}

function asDefault(v: unknown): Question['default'] {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  return undefined;
}

/** Build a question for one values path. */
export function questionFor(values: ParsedValues, path: string, schema?: SchemaProp): Question {
  const node = values.byPath.get(path) ?? { path, key: path, kind: 'string' as const, value: undefined };
  const { prop, required } = schemaFor(schema, path);
  let type = inferType(node);
  let options: string[] | undefined;

  const schemaType = Array.isArray(prop?.type) ? prop?.type.find((t) => t !== 'null') : prop?.type;
  if (schemaType === 'integer') type = 'int';
  else if (schemaType === 'number') type = Number.isInteger(node.value) ? 'int' : 'float';
  else if (schemaType === 'boolean') type = 'boolean';

  if (prop?.enum?.length) {
    type = 'enum';
    options = prop.enum.filter((v) => v !== null).map(String);
  } else if (type === 'string') {
    const known = KNOWN_ENUMS.find(([re]) => re.test(path));
    if (known) {
      type = 'enum';
      options = [...known[1]];
    }
  }

  const q: Question = {
    variable: path,
    label: prop?.title ?? humanize(path),
    type,
    group: groupFor(path),
  };
  const description = prop?.description ?? node.comment;
  if (description) q.description = description;
  const def = asDefault(node.value ?? prop?.default);
  if (def !== undefined && def !== '' && type !== 'password') q.default = def;
  if (options) {
    if (q.default !== undefined && !options.includes(String(q.default))) options.unshift(String(q.default));
    q.options = options;
  }
  if (required) q.required = true;
  if (prop?.minimum !== undefined) q.min = prop.minimum;
  if (prop?.maximum !== undefined) q.max = prop.maximum;
  if (prop?.minLength !== undefined) q.min_length = prop.minLength;
  if (prop?.maxLength !== undefined) q.max_length = prop.maxLength;
  return q;
}

/** Whether a values node can become a question (scalars only; Rancher has no list/map editors). */
export function isQuestionable(node: ValueNode): boolean {
  return node.kind !== 'object' && node.kind !== 'array';
}

export function parseSchema(text?: string): SchemaProp | undefined {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as SchemaProp;
  } catch {
    return undefined;
  }
}
