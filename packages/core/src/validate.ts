import { showIfVariables } from './answers';
import { allVariables } from './suggest';
import type { Issue, Question } from './types';
import { hasPath } from './values';

// A top-page copy of a subquestion carries a show_if its original does not need.
const strip = ({ group: _g, subquestions: _s, show_if: _i, ...rest }: Question) => rest;

/** Check a question list against the chart values and Rancher's rules. */
export function validateQuestions(questions: Question[], values: Record<string, unknown>): Issue[] {
  const issues: Issue[] = [];
  const all = allVariables(questions);
  const known = new Set(all);
  const seen = new Map<string, Question>();

  const visit = (q: Question, parent?: Question) => {
    const v = q.variable?.trim();
    if (!v) {
      issues.push({ level: 'error', message: `A question${q.label ? ` ("${q.label}")` : ''} has no variable` });
      return;
    }
    // Rancher allows the same variable in two groups (e.g. a "Quick Start" tab); the copies must match.
    const prev = seen.get(v);
    if (prev && JSON.stringify(strip(prev)) !== JSON.stringify(strip(q)))
      issues.push({ level: 'warning', variable: v, message: `${v} appears more than once with different settings` });
    seen.set(v, q);
    if (/\s/.test(v)) issues.push({ level: 'error', variable: v, message: `${v} contains spaces` });
    if (/\[\d+\]/.test(v))
      issues.push({
        level: 'warning',
        variable: v,
        message: `${v} points into a list. Rancher's install form treats "[0]" as part of a key name: it shows the default instead of the current value, and saves the answer under an unused "${v.match(/^.*?\[\d+\]/)![0]}" key`,
      });
    if (!hasPath(values, v)) issues.push({ level: 'warning', variable: v, message: `${v} is not in values.yaml; Rancher will still set it` });
    if (!q.label?.trim()) issues.push({ level: 'warning', variable: v, message: `${v} has no label` });
    if (q.type === 'enum') {
      if (!q.options?.length) issues.push({ level: 'error', variable: v, message: `${v} is an enum with no options` });
      else if (q.default !== undefined && !q.options.includes(String(q.default)))
        issues.push({ level: 'error', variable: v, message: `${v} default "${q.default}" is not one of its options` });
    }
    if ((q.type === 'int' || q.type === 'float') && q.default !== undefined && Number.isNaN(Number(q.default)))
      issues.push({ level: 'error', variable: v, message: `${v} default is not a number` });
    if (q.min !== undefined && q.max !== undefined && q.min > q.max)
      issues.push({ level: 'error', variable: v, message: `${v} min is greater than max` });
    for (const ref of showIfVariables(q.show_if)) {
      if (!known.has(ref)) issues.push({ level: 'warning', variable: v, message: `${v} show_if refers to ${ref}, which is not a question` });
      if (ref === v) issues.push({ level: 'error', variable: v, message: `${v} show_if refers to itself` });
    }
    if (q.subquestions?.length && parent)
      issues.push({ level: 'error', variable: v, message: `${v}: Rancher supports only one level of subquestions` });
    if (q.subquestions?.length && q.show_subquestion_if === undefined && q.type === 'boolean')
      issues.push({ level: 'warning', variable: v, message: `${v} has subquestions but no show_subquestion_if; they are always shown` });
    q.subquestions?.forEach((s) => visit(s, q));
  };
  questions.forEach((q) => visit(q));
  return issues;
}
