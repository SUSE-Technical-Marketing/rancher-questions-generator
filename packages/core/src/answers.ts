import type { Question } from './types';
import { getPath, setPath } from './values';

export type Answers = Record<string, string | number | boolean | undefined>;

function same(a: unknown, b: unknown): boolean {
  return String(a ?? '') === String(b ?? '');
}

/**
 * Evaluate a Rancher show_if expression such as
 * "ingress.enabled=true&&service.type=LoadBalancer||mode!=simple".
 * `||` binds looser than `&&`, matching Rancher's behaviour.
 */
export function evalShowIf(expr: string | undefined, answers: Answers): boolean {
  if (!expr || !expr.trim()) return true;
  return expr.split('||').some((clause) =>
    clause.split('&&').every((term) => {
      const t = term.trim();
      const ne = t.indexOf('!=');
      if (ne > 0) return !same(answers[t.slice(0, ne).trim()], t.slice(ne + 2).trim());
      const eq = t.indexOf('=');
      if (eq > 0) return same(answers[t.slice(0, eq).trim()], t.slice(eq + 1).trim());
      return false;
    }),
  );
}

/** Variables referenced by a show_if expression. */
export function showIfVariables(expr: string | undefined): string[] {
  if (!expr) return [];
  return expr
    .split(/\|\||&&/)
    .map((t) => t.trim().split(/!?=/)[0]?.trim())
    .filter((v): v is string => !!v);
}

/** Whether a question's subquestions are visible for the given answers. */
export function subquestionsVisible(q: Question, answers: Answers): boolean {
  if (!q.subquestions?.length) return false;
  if (q.show_subquestion_if === undefined) return true;
  return same(answers[q.variable], q.show_subquestion_if);
}

/** Starting answers: the chart's current value, else the question default. */
export function initialAnswers(questions: Question[], values: Record<string, unknown>): Answers {
  const out: Answers = {};
  const visit = (q: Question) => {
    const v = getPath(values, q.variable);
    out[q.variable] = (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : undefined) ?? q.default;
    q.subquestions?.forEach(visit);
  };
  questions.forEach(visit);
  return out;
}

function coerce(q: Question, v: Answers[string]): unknown {
  if (v === undefined || v === '') return undefined;
  if (q.type === 'int') return Number.parseInt(String(v), 10);
  if (q.type === 'float') return Number.parseFloat(String(v));
  if (q.type === 'boolean') return v === true || v === 'true';
  return v;
}

/**
 * The values an install would override: answers to visible questions that
 * differ from the chart's values.
 */
export function answersToValues(questions: Question[], answers: Answers, chartValues: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const visit = (q: Question) => {
    if (!evalShowIf(q.show_if, answers)) return;
    const v = coerce(q, answers[q.variable]);
    if (v !== undefined && !Number.isNaN(v) && !same(v, getPath(chartValues, q.variable))) setPath(out, q.variable, v);
    if (subquestionsVisible(q, answers)) q.subquestions!.forEach(visit);
  };
  questions.forEach(visit);
  return out;
}
