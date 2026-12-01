// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { validateQuestions, type Question } from '@rqg/core';
import { stripIds, withIds, type EditQuestion } from './model';
import {
  effectiveSections,
  initialSections,
  isTopPageCopy,
  moveQuestion,
  moveSection,
  onTopPage,
  orderBySections,
  pinToTop,
  relink,
  renameSection,
  syncLinked,
  unpinFromTop,
} from './sections';

const TOP = 'Quick Start';

function sample(): EditQuestion[] {
  return withIds([
    { variable: 'service.type', type: 'enum', options: ['ClusterIP', 'NodePort'], group: 'Service', label: 'Service Type' },
    {
      variable: 'ingress.enabled',
      type: 'boolean',
      group: 'Ingress',
      label: 'Enable Ingress',
      show_subquestion_if: true,
      subquestions: [
        { variable: 'ingress.host', type: 'hostname', label: 'Host' },
        { variable: 'ingress.className', type: 'string', label: 'Class' },
      ],
    },
    {
      variable: 'persistence.enabled',
      type: 'boolean',
      group: 'Storage',
      label: 'Persistence',
      show_subquestion_if: true,
      subquestions: [{ variable: 'persistence.storageClass', type: 'storageclass', label: 'Storage Class' }],
    },
  ] as Question[]);
}
const vars = (qs: EditQuestion[]) => qs.map((q) => `${q.group}:${q.variable}`);
const byVar = (qs: EditQuestion[], v: string) => qs.flatMap((q) => [q, ...(q.subquestions ?? [])]).find((q) => q.variable === v)!;

describe('sections', () => {
  it('starts new projects with the top page and Networking', () => {
    expect(initialSections(withIds([{ variable: 'a', type: 'string', group: 'Storage' }]), false)).toEqual([TOP, 'Networking', 'Storage']);
    expect(initialSections(withIds([{ variable: 'a', type: 'string', group: 'Image' }]), true)).toEqual(['Image', 'Networking']);
  });

  it('keeps empty sections and orders output by section', () => {
    const qs = sample();
    const sections = effectiveSections(qs, [TOP, 'Networking', 'Storage']);
    expect(sections).toEqual([TOP, 'Networking', 'Storage', 'Service', 'Ingress']);
    expect(vars(orderBySections(qs, ['Storage', 'Ingress', 'Service']))).toEqual(['Storage:persistence.enabled', 'Ingress:ingress.enabled', 'Service:service.type']);
  });

  it('renames a section on every question and merges into an existing name', () => {
    const qs = sample();
    let s = renameSection(qs, [TOP, 'Service', 'Ingress'], 'Service', 'Networking');
    expect(s).toEqual([TOP, 'Networking', 'Ingress', 'Storage']);
    s = renameSection(qs, s, 'Ingress', 'Networking');
    expect(s).toEqual([TOP, 'Networking', 'Storage']);
    expect(qs.filter((q) => q.group === 'Networking')).toHaveLength(2);
    expect(renameSection(qs, s, 'Storage', '  ')).toBe(s);
  });

  it('keeps the top page first when moving sections', () => {
    expect(moveSection([TOP, 'A', 'B'], 'B', -1)).toEqual([TOP, 'B', 'A']);
    expect(moveSection([TOP, 'A', 'B'], 'A', -1)).toEqual([TOP, 'A', 'B']);
    expect(moveSection([TOP, 'A', 'B'], TOP, 1)).toEqual([TOP, 'A', 'B']);
  });
});

describe('drag and drop', () => {
  it('moves a question with its subquestions into another (even empty) section', () => {
    const qs = sample();
    const ingress = byVar(qs, 'ingress.enabled');
    expect(moveQuestion(qs, ingress._id, { section: 'Networking' })).toBe(true);
    expect(ingress.group).toBe('Networking');
    expect(ingress.subquestions?.map((s) => s.variable)).toEqual(['ingress.host', 'ingress.className']);
    expect(moveQuestion(qs, byVar(qs, 'service.type')._id, { beforeId: ingress._id })).toBe(true);
    expect(vars(orderBySections(qs, [TOP, 'Networking']))).toEqual(['Networking:service.type', 'Networking:ingress.enabled', 'Storage:persistence.enabled']);
  });

  it('reorders subquestions only within their parent, and pulls a sub out to a section', () => {
    const qs = sample();
    const cls = byVar(qs, 'ingress.className');
    expect(moveQuestion(qs, cls._id, { beforeId: byVar(qs, 'ingress.host')._id })).toBe(true);
    expect(byVar(qs, 'ingress.enabled').subquestions?.map((s) => s.variable)).toEqual(['ingress.className', 'ingress.host']);
    expect(moveQuestion(qs, cls._id, { beforeId: byVar(qs, 'persistence.storageClass')._id })).toBe(false);
    expect(moveQuestion(qs, byVar(qs, 'service.type')._id, { beforeId: byVar(qs, 'ingress.host')._id })).toBe(false);
    const sc = byVar(qs, 'persistence.storageClass');
    expect(moveQuestion(qs, sc._id, { section: 'Storage' })).toBe(true);
    const parent = byVar(qs, 'persistence.enabled');
    expect(parent.subquestions).toBeUndefined();
    expect(parent.show_subquestion_if).toBeUndefined();
    expect(sc.group).toBe('Storage');
  });
});

describe('top page', () => {
  it('pins linked copies, keeps them in sync, and validates cleanly', () => {
    const qs = sample();
    const svc = byVar(qs, 'service.type');
    const copy = pinToTop(qs, svc._id, TOP)!;
    expect(copy.group).toBe(TOP);
    expect(onTopPage(qs, svc, TOP)).toBe(true);
    expect(isTopPageCopy(qs, copy, TOP)).toBe(true);
    expect(pinToTop(qs, svc._id, TOP)).toBeUndefined(); // already pinned

    svc.label = 'How to expose';
    svc.options = ['ClusterIP', 'NodePort', 'LoadBalancer'];
    syncLinked(qs, svc._id);
    expect(copy.label).toBe('How to expose');
    expect(copy.options).toEqual(['ClusterIP', 'NodePort', 'LoadBalancer']);
    expect(copy.group).toBe(TOP);

    const sc = byVar(qs, 'persistence.storageClass');
    const scCopy = pinToTop(qs, sc._id, TOP)!;
    expect(scCopy.show_if).toBe('persistence.enabled=true');

    const plain = stripIds(orderBySections(qs, [TOP]));
    expect(plain[0].group).toBe(TOP);
    expect(JSON.stringify(plain)).not.toContain('_link');
    const issues = validateQuestions(plain, { service: { type: 'ClusterIP' }, persistence: { enabled: true, storageClass: '' }, ingress: { enabled: false, host: '', className: '' } });
    expect(issues.filter((i) => i.message.includes('more than once'))).toEqual([]);
  });

  it('pins a toggle with its subquestions and keeps the subquestions in step', () => {
    const qs = sample();
    const ingress = byVar(qs, 'ingress.enabled');
    const copy = pinToTop(qs, ingress._id, TOP)!;
    expect(copy.subquestions?.map((s) => s.variable)).toEqual(['ingress.host', 'ingress.className']);
    const keptId = copy.subquestions![0]._id;
    ingress.subquestions![0].label = 'Hostname';
    ingress.subquestions!.pop();
    syncLinked(qs, ingress._id);
    expect(copy.subquestions?.map((s) => s.label)).toEqual(['Hostname']);
    expect(copy.subquestions![0]._id).toBe(keptId);
  });

  it('unpins from either side', () => {
    const qs = sample();
    const svc = byVar(qs, 'service.type');
    const copy = pinToTop(qs, svc._id, TOP)!;
    expect(unpinFromTop(qs, svc._id, TOP)).toBe(true);
    expect(qs).not.toContain(copy);
    expect(svc._link).toBeUndefined();
    const again = pinToTop(qs, svc._id, TOP)!;
    expect(unpinFromTop(qs, again._id, TOP)).toBe(true);
    expect(onTopPage(qs, svc, TOP)).toBe(false);
  });

  it('relinks duplicate variables loaded from a chart', () => {
    const qs = relink(
      withIds([
        { variable: 'service.type', type: 'string', group: TOP },
        { variable: 'service.type', type: 'string', group: 'Networking' },
        { variable: 'other', type: 'string', group: 'Networking' },
      ]),
    );
    expect(qs[0]._link).toBeDefined();
    expect(qs[0]._link).toBe(qs[1]._link);
    expect(qs[2]._link).toBeUndefined();
  });
});
