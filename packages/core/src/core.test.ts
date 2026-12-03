// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  questionsForPick,
  answersToValues,
  applyTemplate,
  evalShowIf,
  humanize,
  initialAnswers,
  mergeQuestions,
  parseProject,
  parseQuestionsYaml,
  parseValues,
  questionFor,
  serializeProject,
  newProject,
  setPath,
  suggestQuestions,
  TEMPLATES,
  toQuestionsYaml,
  validateQuestions,
  type Question,
} from './index';

const fx = (n: string) => readFileSync(new URL(`./__fixtures__/${n}`, import.meta.url), 'utf8');

describe('values', () => {
  it('keeps comments as descriptions, including the first key of a nested map', () => {
    const v = parseValues(`# Number of pods\nreplicaCount: 2\nservice:\n  # How the app is exposed\n  type: ClusterIP\n  port: 80 # http port\n`);
    expect(v.byPath.get('replicaCount')?.comment).toBe('Number of pods');
    expect(v.byPath.get('service.type')?.comment).toBe('How the app is exposed');
    expect(v.byPath.get('service.port')?.comment).toBe('http port');
    expect(v.data).toEqual({ replicaCount: 2, service: { type: 'ClusterIP', port: 80 } });
  });

  it('strips helm-docs and readme-generator comment markers', () => {
    const v = parseValues(`# -- Image tag\ntag: x\n## @param size Volume size\nsize: 1Gi\n`);
    expect(v.byPath.get('tag')?.comment).toBe('Image tag');
    expect(v.byPath.get('size')?.comment).toBe('Volume size');
  });

  it('sets array paths', () => {
    expect(setPath({}, 'ingress.hosts[0].host', 'a.example.com')).toEqual({ ingress: { hosts: [{ host: 'a.example.com' }] } });
  });
});

describe('inference', () => {
  const v = parseValues(`db:\n  password: ""\n  existingSecret: ""\npersistence:\n  storageClass: ""\nservice:\n  type: NodePort\nimage:\n  pullPolicy: Always\nratio: 0.5\n`);
  it.each([
    ['db.password', 'password'],
    ['db.existingSecret', 'secret'],
    ['persistence.storageClass', 'storageclass'],
    ['service.type', 'enum'],
    ['ratio', 'float'],
  ])('%s → %s', (path, type) => expect(questionFor(v, path).type).toBe(type));

  it('uses values.schema.json types, enums and required', () => {
    const s = parseValues('mode: a\ncount: 1\n');
    const schema = { properties: { mode: { type: 'string', enum: ['a', 'b'], description: 'The mode' }, count: { type: 'integer', minimum: 1 } }, required: ['mode'] };
    const q = questionFor(s, 'mode', schema);
    expect(q).toMatchObject({ type: 'enum', options: ['a', 'b'], description: 'The mode', required: true });
    expect(questionFor(s, 'count', schema)).toMatchObject({ type: 'int', min: 1 });
  });

  it('humanizes labels', () => {
    expect(humanize('ollama.gpu.enabled')).toBe('Enabled');
    expect(humanize('persistentVolume.storageClassName')).toBe('Storage Class Name');
    expect(humanize('apiURL')).toBe('API URL');
  });
});

describe('suggestions on the real ollama-suse chart', () => {
  const values = parseValues(fx('ollama-values.yaml'));
  const qs = suggestQuestions(values);
  const vars = qs.map((q) => q.variable);

  it('finds umbrella-chart paths and nests toggles', () => {
    expect(vars).toContain('ollama.service.type');
    const pv = qs.find((q) => q.variable === 'ollama.persistentVolume.enabled');
    expect(pv?.subquestions?.map((s) => s.variable)).toEqual(['ollama.persistentVolume.size', 'ollama.persistentVolume.storageClass']);
    expect(pv?.subquestions?.[1].type).toBe('storageclass');
    expect(pv?.show_subquestion_if).toBe(true);
  });

  it('merges without duplicating existing questions', () => {
    const existing = parseQuestionsYaml(fx('ollama-questions.yaml')).questions;
    const merged = mergeQuestions(existing, qs);
    const count = (v: string) => merged.filter((q) => q.variable === v).length;
    expect(count('ollama.service.type')).toBe(existing.filter((q) => q.variable === 'ollama.service.type').length);
  });

  it('round-trips the chart questions.yaml', () => {
    const doc = parseQuestionsYaml(fx('ollama-questions.yaml'));
    expect(doc.questions.length).toBeGreaterThan(20);
    const again = parseQuestionsYaml(toQuestionsYaml(doc));
    expect(again).toEqual(doc);
  });

  it('validates the real questions without errors', () => {
    const doc = parseQuestionsYaml(fx('ollama-questions.yaml'));
    const errors = validateQuestions(doc.questions, values.data).filter((i) => i.level === 'error');
    expect(errors).toEqual([]);
  });
});

describe('suggestions pick the outermost match', () => {
  it('ignores nested copies such as metrics.image.tag', () => {
    const v = parseValues('image:\n  tag: "1"\nmetrics:\n  image:\n    tag: "2"\n  service:\n    port: 9113\nservice:\n  type: ClusterIP\n  ports:\n    http: 80\n');
    const vars = suggestQuestions(v).map((q) => `${q.group}:${q.variable}`);
    expect(vars).toContain('Image:image.tag');
    expect(vars).not.toContain('Image:metrics.image.tag');
    expect(vars).toContain('Networking:service.ports.http');
    expect(vars).not.toContain('Networking:metrics.service.port');
  });
});

describe('show_if and answers', () => {
  const qs: Question[] = [
    { variable: 'ingress.enabled', type: 'boolean', default: false, show_subquestion_if: true, subquestions: [{ variable: 'ingress.host', type: 'hostname' }] },
    { variable: 'service.type', type: 'enum', options: ['ClusterIP', 'NodePort'] },
    { variable: 'service.nodePort', type: 'int', show_if: 'service.type=NodePort' },
  ];
  it('evaluates && and || with Rancher precedence', () => {
    expect(evalShowIf('a=1&&b=2||c=3', { a: 1, b: 9, c: 3 })).toBe(true);
    expect(evalShowIf('a=1&&b=2||c=3', { a: 1, b: 9, c: 4 })).toBe(false);
    expect(evalShowIf('a!=x', { a: 'y' })).toBe(true);
    expect(evalShowIf('enabled=true', { enabled: true })).toBe(true);
  });
  it('produces only changed, visible values', () => {
    const chart = { ingress: { enabled: false, host: '' }, service: { type: 'ClusterIP', nodePort: 30000 } };
    const a = initialAnswers(qs, chart);
    expect(answersToValues(qs, a, chart)).toEqual({});
    a['ingress.host'] = 'x.example.com';
    a['service.nodePort'] = '31000';
    expect(answersToValues(qs, a, chart)).toEqual({});
    a['ingress.enabled'] = true;
    a['service.type'] = 'NodePort';
    expect(answersToValues(qs, a, chart)).toEqual({ ingress: { enabled: true, host: 'x.example.com' }, service: { type: 'NodePort', nodePort: 31000 } });
  });
});

describe('validation', () => {
  it('reports real problems', () => {
    const issues = validateQuestions(
      [
        { variable: 'a', type: 'enum', default: 'z', options: ['x'], label: 'A' },
        { variable: 'b', type: 'string', label: 'B', show_if: 'nope=1' },
        { variable: '', type: 'string' },
        { variable: 'c', type: 'int', label: 'C', min: 5, max: 1 },
      ],
      { a: 'x', b: '', c: 1 },
    );
    const msgs = issues.map((i) => `${i.level}:${i.message}`);
    expect(msgs).toContain('error:a default "z" is not one of its options');
    expect(msgs).toContain('warning:b show_if refers to nope, which is not a question');
    expect(msgs).toContain('error:A question has no variable');
    expect(msgs).toContain('error:c min is greater than max');
  });
});

describe('templates', () => {
  it('binds to umbrella-chart paths', () => {
    const values = parseValues(fx('ollama-values.yaml'));
    const [q] = applyTemplate(TEMPLATES.find((t) => t.id === 'ingress')!, values);
    expect(q.variable).toBe('ollama.ingress.enabled');
    expect(q.subquestions?.[0].variable).toBe('ollama.ingress.className');
  });
});

describe('project files', () => {
  it('round-trips and rejects other JSON', () => {
    const p = newProject('demo');
    expect(parseProject(serializeProject(p)).name).toBe('demo');
    expect(() => parseProject('{"a":1}')).toThrow(/not a Questions Generator project/);
    expect(() => parseProject('nope')).toThrow(/not valid JSON/);
  });
});

describe('list index variables', () => {
  it('warns that Rancher forms treat [n] as a key name', () => {
    const issues = validateQuestions([{ variable: 'extraEnvVars[0].value', type: 'string', label: 'Model' }], { extraEnvVars: [{ value: 'a' }] });
    expect(issues.map((i) => i.message).join()).toContain('unused "extraEnvVars[0]" key');
  });
});

describe('questions that come with a picked value', () => {
  const values = parseValues(`
service:
  type: ClusterIP
  port: 8080
  nodePort: ""
  loadBalancerIP: ""
ingress:
  enabled: false
  className: ""
  host: chat.local
  hosts:
    - host: other.local
  tls: false
`);

  it('adds the port, node port and load balancer fields to a Service type, with show_if', () => {
    const qs = questionsForPick(values, 'service.type', new Set());
    expect(qs.map((q) => [q.variable, q.show_if ?? ''])).toEqual([
      ['service.type', ''],
      ['service.port', ''],
      ['service.nodePort', 'service.type=NodePort||service.type=LoadBalancer'],
      ['service.loadBalancerIP', 'service.type=LoadBalancer'],
    ]);
    expect(qs[0].type).toBe('enum');
  });

  it('skips fields already asked', () => {
    const qs = questionsForPick(values, 'service.type', new Set(['service.port']));
    expect(qs.map((q) => q.variable)).not.toContain('service.port');
  });

  it('puts the ingress class, host and TLS under Enable Ingress', () => {
    const [q, ...rest] = questionsForPick(values, 'ingress.enabled', new Set());
    expect(rest).toEqual([]);
    expect(q.label).toBe('Enable Ingress');
    expect(q.show_subquestion_if).toBe(true);
    expect(q.subquestions?.map((s) => s.variable)).toEqual(['ingress.className', 'ingress.host', 'ingress.tls']);
  });

  it('works inside umbrella charts', () => {
    const umbrella = parseValues('webui:\n  service:\n    type: ClusterIP\n    nodePort: 30080\n');
    const qs = questionsForPick(umbrella, 'webui.service.type', new Set());
    expect(qs[1]).toMatchObject({ variable: 'webui.service.nodePort', show_if: 'webui.service.type=NodePort||webui.service.type=LoadBalancer' });
  });
});

describe('quick-add groups', () => {
  const values = parseValues('service:\n  type: ClusterIP\n  port: 80\n  nodePort: ""\ningress:\n  enabled: false\n  host: chat.local\n  tls: false\n');
  it('adds the Service group with its node port', () => {
    const qs = applyTemplate(TEMPLATES.find((t) => t.id === 'service')!, values);
    expect(qs.map((q) => [q.variable, q.group, q.show_if ?? ''])).toEqual([
      ['service.type', 'Networking', ''],
      ['service.port', 'Networking', ''],
      ['service.nodePort', 'Networking', 'service.type=NodePort||service.type=LoadBalancer'],
    ]);
  });
  it('puts the Ingress group in its own section', () => {
    const [q] = applyTemplate(TEMPLATES.find((t) => t.id === 'ingress')!, values);
    expect(q).toMatchObject({ variable: 'ingress.enabled', group: 'Ingress', show_subquestion_if: true });
    expect(q.subquestions?.map((s) => s.variable)).toEqual(['ingress.host', 'ingress.tls']);
    expect(questionFor(values, 'ingress.host').group).toBe('Ingress');
  });
});
