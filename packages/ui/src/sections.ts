/**
 * Section (tab) and linked-copy operations on the editor's question list.
 *
 * Sections are Rancher question groups. The first section is the top page:
 * Rancher shows tabs in order of first appearance, so questions are written
 * out in section order. A question can also appear on the top page as a
 * linked copy (same variable, kept in sync); Rancher supports the same
 * variable in two groups.
 */
import { NETWORKING_SECTION, TOP_SECTION } from '@rqg/core';
import { locate, newId, type EditQuestion } from './model';

export const sectionOf = (q: { group?: string }) => q.group || 'General';

/** Saved section order plus any section used by a question, without duplicates. */
export function effectiveSections(qs: EditQuestion[], saved: string[]): string[] {
  const out = saved.filter((s, i) => s && saved.indexOf(s) === i);
  for (const q of qs) if (!out.includes(sectionOf(q))) out.push(sectionOf(q));
  return out;
}

/** Sections for a freshly loaded question list: chart order, with the top page first and Networking present. */
export function initialSections(qs: EditQuestion[], hadChartQuestions: boolean): string[] {
  const used = effectiveSections(qs, []);
  if (hadChartQuestions) return used.includes(NETWORKING_SECTION) ? used : [...used, NETWORKING_SECTION];
  return effectiveSections(qs, [TOP_SECTION, NETWORKING_SECTION]);
}

/** Questions in output order: grouped by section order, stable within a section. */
export function orderBySections(qs: EditQuestion[], sections: string[]): EditQuestion[] {
  const order = effectiveSections(qs, sections);
  return groupOrder([...qs].sort((a, b) => order.indexOf(sectionOf(a)) - order.indexOf(sectionOf(b))));
}

// Groups -----------------------------------------------------------------------
//
// A question and the questions in its section that are shown only through it
// (every show_if condition tests its variable) form a group: a Service type
// with its node port and load balancer fields, or an Ingress switch with its
// host when subquestions cannot be used. Groups move, star and delete together.

/** Variables a show_if expression tests. */
export function showIfVariables(expr: string | undefined): string[] {
  if (!expr) return [];
  return expr
    .split(/&&|\|\|/)
    .map((t) => t.trim().match(/^([^=!\s]+)\s*!?=/)?.[1])
    .filter((v): v is string => !!v);
}

/** The questions in q's section that are shown only through q. */
export function dependentsOf(qs: EditQuestion[], q: EditQuestion): EditQuestion[] {
  if (!q.variable || !qs.includes(q)) return [];
  const section = sectionOf(q);
  return qs.filter((x) => {
    if (x === q || sectionOf(x) !== section) return false;
    const vars = showIfVariables(x.show_if);
    return vars.length > 0 && vars.every((v) => v === q.variable);
  });
}

/** The question in the same section that q is shown through, if any. */
export function headOf(qs: EditQuestion[], q: EditQuestion): EditQuestion | undefined {
  if (!qs.includes(q)) return undefined;
  const vars = showIfVariables(q.show_if);
  if (!vars.length || vars.some((v) => v !== vars[0])) return undefined;
  return qs.find((x) => x !== q && x.variable === vars[0] && sectionOf(x) === sectionOf(q) && !headOf(qs, x));
}

/** Keep each group together: its dependents right after the question they depend on. */
export function groupOrder(qs: EditQuestion[]): EditQuestion[] {
  const out: EditQuestion[] = [];
  const placed = new Set<EditQuestion>();
  for (const q of qs) {
    if (placed.has(q) || headOf(qs, q)) continue;
    out.push(q);
    placed.add(q);
    for (const d of dependentsOf(qs, q)) {
      if (!placed.has(d)) {
        out.push(d);
        placed.add(d);
      }
    }
  }
  // Dependents whose question is gone or elsewhere keep their place at the end.
  for (const q of qs) if (!placed.has(q)) out.push(q);
  return out;
}

/** Move a question and its group up or down past the neighbouring group in its section. */
export function moveGroup(qs: EditQuestion[], id: string, delta: number): boolean {
  const q = qs.find((x) => x._id === id);
  if (!q) return false;
  const section = sectionOf(q);
  const heads = qs.filter((x) => sectionOf(x) === section && !headOf(qs, x));
  const i = heads.indexOf(q);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= heads.length) return false;
  const block = (h: EditQuestion) => [h, ...dependentsOf(qs, h)];
  const [a, b] = delta < 0 ? [heads[j], q] : [q, heads[j]];
  const blockA = block(a);
  const blockB = block(b);
  const start = Math.min(...[...blockA, ...blockB].map((x) => qs.indexOf(x)));
  const rest = qs.filter((x) => !blockA.includes(x) && !blockB.includes(x));
  const before = qs.slice(0, start).filter((x) => rest.includes(x));
  const after = rest.filter((x) => !before.includes(x));
  qs.splice(0, qs.length, ...before, ...blockB, ...blockA, ...after);
  return true;
}

function cleanupParent(parent: EditQuestion | undefined) {
  if (parent && !parent.subquestions?.length) {
    delete parent.subquestions;
    delete parent.show_subquestion_if;
  }
}

export type DropTarget = { beforeId: string } | { section: string };

/**
 * Move a question (with its subquestions) before another question or to the
 * end of a section. A subquestion dropped outside its parent becomes a
 * top-level question. Returns false when the move is not allowed.
 */
export function moveQuestion(qs: EditQuestion[], id: string, target: DropTarget): boolean {
  const src = locate(qs, id);
  if (!src) return false;
  const q = src.list[src.index];
  // A group moves together: its dependents follow the question they depend on.
  const deps = src.parent ? [] : dependentsOf(qs, q);
  if ('beforeId' in target && deps.some((d) => d._id === target.beforeId)) return false;
  const moved = moveOne(qs, src, q, id, target);
  if (moved && deps.length) {
    for (const d of deps) qs.splice(qs.indexOf(d), 1);
    qs.splice(qs.indexOf(q) + 1, 0, ...deps.map((d) => Object.assign(d, { group: q.group })));
  }
  return moved;
}

function moveOne(qs: EditQuestion[], src: NonNullable<ReturnType<typeof locate>>, q: EditQuestion, id: string, target: DropTarget): boolean {
  if ('beforeId' in target) {
    if (target.beforeId === id) return false;
    const dst = locate(qs, target.beforeId);
    if (!dst) return false;
    if (dst.parent) {
      // Into a subquestion list: only reorder within the same parent.
      if (dst.parent !== src.parent) return false;
      src.list.splice(src.index, 1);
      const to = locate(qs, target.beforeId)!;
      to.list.splice(to.index, 0, q);
      return true;
    }
    const targetSection = sectionOf(dst.list[dst.index]);
    src.list.splice(src.index, 1);
    cleanupParent(src.parent);
    q.group = targetSection;
    const to = qs.findIndex((x) => x._id === target.beforeId);
    qs.splice(to, 0, q);
    return true;
  }

  src.list.splice(src.index, 1);
  cleanupParent(src.parent);
  q.group = target.section;
  let last = -1;
  qs.forEach((x, i) => {
    if (sectionOf(x) === target.section) last = i;
  });
  qs.splice(last + 1, 0, q);
  return true;
}

/** Rename a section everywhere. Renaming onto an existing name merges the two. */
export function renameSection(qs: EditQuestion[], sections: string[], from: string, to: string): string[] {
  const name = to.trim();
  if (!name || name === from) return sections;
  for (const q of qs) if (sectionOf(q) === from) q.group = name;
  const out = effectiveSections(qs, sections).map((s) => (s === from ? name : s));
  return out.filter((s, i) => out.indexOf(s) === i);
}

/** Move a section up or down; the top page stays first. */
export function moveSection(sections: string[], name: string, delta: number): string[] {
  const i = sections.indexOf(name);
  const j = i + delta;
  if (i <= 0 || j <= 0 || j >= sections.length) return sections;
  const out = [...sections];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Copies that share a question's link (excluding itself), searching subquestions too. */
export function linkedCopies(qs: EditQuestion[], q: EditQuestion): EditQuestion[] {
  if (!q._link) return [];
  const all = qs.flatMap((x) => [x, ...(x.subquestions ?? [])]);
  return all.filter((x) => x !== q && x._link === q._link);
}

function cloneQuestion(q: EditQuestion, link?: string): EditQuestion {
  const copy = JSON.parse(JSON.stringify(q)) as EditQuestion;
  copy._id = newId();
  if (link) copy._link = link;
  copy.subquestions = copy.subquestions?.map((s) => ({ ...s, _id: newId() }));
  return copy;
}

const isTopLevel = (qs: EditQuestion[], q: EditQuestion) => qs.includes(q);

/** Whether a question (or a linked copy of it) is shown on the top page. */
export function onTopPage(qs: EditQuestion[], q: EditQuestion, top: string): boolean {
  return [q, ...linkedCopies(qs, q)].some((c) => isTopLevel(qs, c) && sectionOf(c) === top);
}

/** Whether this question is the top-page copy of a question that lives in another section. */
export function isTopPageCopy(qs: EditQuestion[], q: EditQuestion, top: string): boolean {
  return isTopLevel(qs, q) && sectionOf(q) === top && linkedCopies(qs, q).length > 0;
}

/**
 * Show a question on the top page as a linked copy. A subquestion's copy gets
 * a show_if on its parent so it only appears when the parent is enabled.
 */
export function pinToTop(qs: EditQuestion[], id: string, top: string): EditQuestion | undefined {
  const loc = locate(qs, id);
  if (!loc) return undefined;
  const q = loc.list[loc.index];
  if (!loc.parent && sectionOf(q) === top) return undefined;
  if (onTopPage(qs, q, top)) return undefined;
  q._link ??= newId();
  const copy = cloneQuestion(q, q._link);
  copy.group = top;
  if (loc.parent) {
    const cond = loc.parent.show_subquestion_if;
    const value = cond === undefined ? 'true' : String(cond);
    copy.show_if = [loc.parent.show_if, `${loc.parent.variable}=${value}`].filter(Boolean).join('&&');
  }
  let last = -1;
  qs.forEach((x, i) => {
    if (sectionOf(x) === top) last = i;
  });
  qs.splice(last + 1, 0, copy);
  return copy;
}

/** Show a question and its group on the top page. Returns the head's copy. */
export function pinGroupToTop(qs: EditQuestion[], id: string, top: string): EditQuestion | undefined {
  const loc = locate(qs, id);
  if (!loc) return undefined;
  const deps = loc.parent ? [] : dependentsOf(qs, loc.list[loc.index]);
  const copy = pinToTop(qs, id, top);
  for (const d of deps) pinToTop(qs, d._id, top);
  return copy;
}

/** Remove a question's top-page copy and its group's copies. */
export function unpinGroupFromTop(qs: EditQuestion[], id: string, top: string): boolean {
  const loc = locate(qs, id);
  if (!loc) return false;
  const q = loc.list[loc.index];
  const copy = isTopPageCopy(qs, q, top) ? q : linkedCopies(qs, q).find((c) => isTopLevel(qs, c) && sectionOf(c) === top);
  const deps = copy && !loc.parent ? dependentsOf(qs, copy) : [];
  const done = unpinFromTop(qs, id, top);
  for (const d of deps) if (qs.includes(d)) unpinFromTop(qs, d._id, top);
  return done;
}

/** Remove a question's top-page copy (or, if it is the copy, remove it). */
export function unpinFromTop(qs: EditQuestion[], id: string, top: string): boolean {
  const loc = locate(qs, id);
  if (!loc) return false;
  const q = loc.list[loc.index];
  const copy = isTopPageCopy(qs, q, top) ? q : linkedCopies(qs, q).find((c) => isTopLevel(qs, c) && sectionOf(c) === top);
  if (!copy) return false;
  const others = linkedCopies(qs, copy);
  qs.splice(qs.indexOf(copy), 1);
  if (others.length === 1) delete others[0]._link;
  return true;
}

const NOT_SYNCED = new Set(['_id', '_link', 'group', 'show_if', 'subquestions']);

/** Copy a question's settings to its linked copies (section and show_if stay per copy). */
export function syncLinked(qs: EditQuestion[], id: string): void {
  const loc = locate(qs, id);
  if (!loc) return;
  const src = loc.list[loc.index];
  for (const copy of linkedCopies(qs, src)) {
    for (const key of Object.keys(copy)) if (!NOT_SYNCED.has(key)) delete (copy as Record<string, unknown>)[key];
    for (const [key, value] of Object.entries(src)) {
      if (!NOT_SYNCED.has(key)) (copy as Record<string, unknown>)[key] = JSON.parse(JSON.stringify(value ?? null)) ?? undefined;
    }
    // Keep subquestions in step, reusing ids where the variable matches so selection survives.
    if (src.subquestions || copy.subquestions) {
      const byVar = new Map((copy.subquestions ?? []).map((s) => [s.variable, s._id]));
      copy.subquestions = src.subquestions?.map((s) => ({ ...JSON.parse(JSON.stringify(s)), _id: byVar.get(s.variable) ?? newId() }));
      if (!copy.subquestions?.length) delete copy.subquestions;
    }
  }
}

/** Link top-level questions that share a variable (Rancher's "same field on two tabs" idiom). */
export function relink(qs: EditQuestion[]): EditQuestion[] {
  const byVar = new Map<string, EditQuestion[]>();
  for (const q of qs.flatMap((x) => [x, ...(x.subquestions ?? [])])) {
    if (!q.variable) continue;
    byVar.set(q.variable, [...(byVar.get(q.variable) ?? []), q]);
  }
  for (const group of byVar.values()) {
    if (group.length < 2) continue;
    const link = group.find((g) => g._link)?._link ?? newId();
    for (const g of group) g._link = link;
  }
  return qs;
}
