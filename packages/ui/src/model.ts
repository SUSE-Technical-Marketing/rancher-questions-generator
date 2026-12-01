import type { Question } from '@rqg/core';

/** A question being edited: same shape as questions.yaml plus a stable id for lists and drag-and-drop. */
export type EditQuestion = Omit<Question, 'subquestions'> & {
  _id: string;
  /** Shared by linked copies of the same question (e.g. on the top page and in its own section). */
  _link?: string;
  subquestions?: EditQuestion[];
};

let counter = 0;
export const newId = () => `q${Date.now().toString(36)}${(counter++).toString(36)}`;

export function withIds(qs: Question[]): EditQuestion[] {
  return qs.map((q) => ({ ...q, _id: newId(), subquestions: q.subquestions ? withIds(q.subquestions) : undefined }));
}

export function stripIds(qs: EditQuestion[]): Question[] {
  return qs.map(({ _id, _link, subquestions, ...q }) => {
    const out = { ...q } as Question;
    if (subquestions?.length) out.subquestions = stripIds(subquestions);
    else delete out.subquestions;
    return out;
  });
}

/** Find a question (top level or subquestion) and its containing list. */
export function locate(qs: EditQuestion[], id: string): { list: EditQuestion[]; index: number; parent?: EditQuestion } | undefined {
  for (let i = 0; i < qs.length; i++) {
    if (qs[i]._id === id) return { list: qs, index: i };
    const subs = qs[i].subquestions;
    if (subs) {
      const j = subs.findIndex((s) => s._id === id);
      if (j >= 0) return { list: subs, index: j, parent: qs[i] };
    }
  }
  return undefined;
}

/** Group order as Rancher renders tabs: by first appearance. */
export function groupsOf(qs: Question[]): string[] {
  const out: string[] = [];
  for (const q of qs) {
    const g = q.group || 'General';
    if (!out.includes(g)) out.push(g);
  }
  return out;
}
