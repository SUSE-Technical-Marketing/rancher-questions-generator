import { parse, stringify } from 'yaml';
import { QUESTION_TYPES, type Question, type QuestionType, type QuestionsDoc } from './types';

const KEY_ORDER: (keyof Question)[] = [
  'variable',
  'label',
  'description',
  'type',
  'required',
  'default',
  'group',
  'options',
  'min',
  'max',
  'min_length',
  'max_length',
  'valid_chars',
  'invalid_chars',
  'show_if',
  'show_subquestion_if',
  'subquestions',
];

/** Map legacy/alias type names Rancher also accepts. */
function normalizeType(t: unknown): QuestionType {
  const s = String(t ?? 'string').toLowerCase();
  if (s === 'integer' || s === 'number') return 'int';
  if (s === 'bool') return 'boolean';
  return (QUESTION_TYPES as readonly string[]).includes(s) ? (s as QuestionType) : 'string';
}

function normalizeQuestion(raw: Record<string, unknown>): Question {
  const q = { ...raw, type: normalizeType(raw.type) } as Question & Record<string, unknown>;
  q.variable = String(raw.variable ?? '');
  if (Array.isArray(raw.options)) q.options = raw.options.map(String);
  if (Array.isArray(raw.subquestions)) q.subquestions = raw.subquestions.map((s) => normalizeQuestion(s as Record<string, unknown>));
  return q;
}

/** Parse questions.yaml. Throws with a readable message on invalid YAML. */
export function parseQuestionsYaml(text: string | undefined): QuestionsDoc {
  if (!text?.trim()) return { questions: [] };
  const raw = parse(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') return { questions: [] };
  const { questions, ...extra } = raw;
  const list = Array.isArray(questions) ? questions : [];
  return {
    questions: list.filter((q) => q && typeof q === 'object').map((q) => normalizeQuestion(q as Record<string, unknown>)),
    extra: Object.keys(extra).length ? extra : undefined,
  };
}

/** A question as a plain object with keys in conventional questions.yaml order. */
export function orderedQuestion(q: Question): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of KEY_ORDER) {
    const v = q[k];
    if (v === undefined || (v === '' && k !== 'default') || (Array.isArray(v) && !v.length)) continue;
    if (k === 'required' && v === false) continue;
    out[k] = k === 'subquestions' ? (v as Question[]).map(orderedQuestion) : v;
  }
  // Keep any keys this tool does not model (e.g. rancher-specific extensions).
  for (const [k, v] of Object.entries(q)) {
    if (!(KEY_ORDER as string[]).includes(k) && !k.startsWith('_') && v !== undefined) out[k] = v;
  }
  return out;
}

/** Serialize a questions document as Rancher questions.yaml. */
export function toQuestionsYaml(doc: QuestionsDoc): string {
  const body = { ...(doc.extra ?? {}), questions: doc.questions.map(orderedQuestion) };
  return stringify(body, { lineWidth: 0, indent: 2, defaultStringType: 'PLAIN', defaultKeyType: 'PLAIN' });
}
