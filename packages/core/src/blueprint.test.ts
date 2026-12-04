// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  flattenSubquestions,
  qualifyShowIf,
  setupLabel,
  toSetupQuestions,
  withComponentLabels,
  aiWorkloadFor,
  blueprintResourceName,
  blueprintSlug,
  componentFor,
  componentMode,
  componentQuestions,
  componentValuesFor,
  newBlueprint,
  overlayValues,
  parseBlueprintFile,
  parseValues,
  serializeBlueprint,
  setupQuestions,
  splitSetupVariable,
  validateBlueprint,
  validateSetupQuestions,
  withComponentQuestions,
  withSetupQuestions,
  type Question,
} from './index';

const fx = (n: string) => readFileSync(new URL(`./__fixtures__/${n}`, import.meta.url), 'utf8');
const TEXT = fx('chatbot-blueprint.yaml');

describe('blueprint parsing', () => {
  it('finds the blueprint and the ClusterRepos next to it', () => {
    const f = parseBlueprintFile(TEXT);
    expect(f.blueprints).toHaveLength(1);
    expect(f.blueprints[0].docIndex).toBe(1);
    const bp = f.blueprints[0].blueprint;
    expect(bp.spec.displayName).toBe('Simple Chatbot');
    expect(bp.spec.components.map((c) => c.chartName)).toEqual(['ollama', 'webui']);
    expect(f.clusterRepos).toEqual([{ name: 'partner-charts', url: 'https://charts.partner.example', gitRepo: undefined, gitBranch: undefined }]);
  });

  it('reports what is wrong with files that are not blueprints', () => {
    expect(() => parseBlueprintFile('kind: ConfigMap\n')).toThrow(/No SUSE AI Factory Blueprint/);
    expect(() => parseBlueprintFile('a: [\n')).toThrow(/Invalid YAML/);
    expect(() => parseBlueprintFile('apiVersion: ai-factory.suse.com/v1alpha1\nkind: Blueprint\nspec: {components: []}\n')).toThrow(/no spec.components/);
  });

  it('reads the question mode of each component', () => {
    const [ollama, webui] = parseBlueprintFile(TEXT).blueprints[0].blueprint.spec.components;
    expect(componentMode(ollama)).toBe('chart');
    expect(componentMode(webui)).toBe('blueprint');
    expect(componentMode({ ...webui, questions: { questions: [] } })).toBe('yaml');
    expect(componentQuestions(webui).questions).toEqual([{ variable: 'ingress.host', label: 'Hostname', type: 'hostname', group: 'Networking' }]);
  });
});

describe('naming', () => {
  it('follows the AI Factory convention', () => {
    expect(blueprintSlug('RAG Chatbot (GPU)!')).toBe('rag-chatbot-gpu');
    expect(blueprintResourceName('RAG Chatbot', '1.2.0+build.5')).toBe('rag-chatbot-1-2-0');
    const bp = newBlueprint({ displayName: 'My Ollama', version: '1.0.0', source: 'Custom' });
    expect(bp.metadata.name).toBe('my-ollama-1-0-0');
    expect(bp.metadata.labels).toEqual({ 'ai-factory.suse.com/blueprint-name': 'my-ollama', 'ai-factory.suse.com/blueprint-version': '1.0.0' });
  });

  it('validates what the CRD would reject', () => {
    const bp = newBlueprint({ displayName: 'X', version: '1.0' }, [{ chartRepo: '', chartName: 'a', chartVersion: '1' }, { chartRepo: 'r', chartName: 'a', chartVersion: '1' }]);
    const msgs = validateBlueprint(bp).map((i) => i.message).join('\n');
    expect(msgs).toMatch(/not semver/);
    expect(msgs).toMatch(/appears twice/);
    expect(msgs).toMatch(/chartRepo/);
    expect(validateBlueprint(newBlueprint({ displayName: 'Ok', version: '1.0.0' }, [{ chartRepo: 'r', chartName: 'a', chartVersion: '1' }]))).toEqual([]);
  });
});

describe('values overlay', () => {
  const chartValues = '# Ollama settings\nollama:\n  gpu:\n    # Turn on GPUs\n    enabled: true\n    number: 1\n  models:\n    pull: [llama3]\nservice:\n  type: ClusterIP\n';

  it('merges maps, replaces lists and keeps chart comments', () => {
    const { yaml, paths } = overlayValues(chartValues, { ollama: { gpu: { enabled: false }, models: { pull: ['qwen2.5:3b'] } }, fullnameOverride: 'ollama' });
    const v = parseValues(yaml);
    expect(v.data).toEqual({ ollama: { gpu: { enabled: false, number: 1 }, models: { pull: ['qwen2.5:3b'] } }, service: { type: 'ClusterIP' }, fullnameOverride: 'ollama' });
    expect(v.byPath.get('ollama.gpu.enabled')?.comment).toBe('Turn on GPUs');
    expect(paths.sort()).toEqual(['fullnameOverride', 'ollama.gpu.enabled', 'ollama.models.pull']);
  });

  it('copies question values for a new blueprint', () => {
    const data = parseValues(chartValues).data;
    const qs: Question[] = [{ variable: 'ollama.gpu.enabled', type: 'boolean', subquestions: [{ variable: 'ollama.gpu.number', type: 'int' }] }];
    expect(componentValuesFor(data, qs, 'questions')).toEqual({ ollama: { gpu: { enabled: true, number: 1 } } });
    expect(componentValuesFor(data, qs, 'none')).toBeUndefined();
    expect(componentValuesFor(data, qs, 'all')).toEqual(data);
  });
});

describe('serialization', () => {
  it('embeds questions and keeps comments, other documents and list style', () => {
    const f = parseBlueprintFile(TEXT);
    const bp = f.blueprints[0].blueprint;
    const qs = { questions: [{ variable: 'ollama.gpu.enabled', type: 'boolean', label: 'GPU', group: 'Inference' }] as Question[] };
    bp.spec.components[0] = withComponentQuestions(bp.spec.components[0], 'blueprint', qs);
    bp.spec.components[1] = withComponentQuestions(bp.spec.components[1], 'chart');
    const out = serializeBlueprint(bp, { text: TEXT, docIndex: 1 });

    expect(out).toContain('# Repository for the web UI chart.');
    expect(out).toContain('# Pin the service name so the web UI can find it.');
    expect(out).toContain('kind: ClusterRepo');
    expect(out).toContain('\n  components:\n  - chartName: ollama\n'); // flush sequences kept
    expect(out).toContain('description: |\n    A simple chatbot.');
    const again = parseBlueprintFile(out).blueprints[0].blueprint;
    expect(again.spec.components[0].questions).toEqual({ questions: [{ variable: 'ollama.gpu.enabled', label: 'GPU', type: 'boolean', group: 'Inference' }] });
    expect(again.spec.components[1].questions).toBeUndefined();
    expect(again.spec.components[0].values).toEqual(bp.spec.components[0].values);
  });

  it('is unchanged when nothing changed', () => {
    const f = parseBlueprintFile(TEXT);
    expect(serializeBlueprint(f.blueprints[0].blueprint, { text: TEXT, docIndex: 1 })).toBe(TEXT);
  });

  it('keeps component comments when components are reordered or removed', () => {
    const bp = parseBlueprintFile(TEXT).blueprints[0].blueprint;
    bp.spec.components.reverse();
    let out = serializeBlueprint(bp, { text: TEXT, docIndex: 1 });
    expect(out.indexOf('chartName: webui')).toBeLessThan(out.indexOf('chartName: ollama'));
    expect(out).toContain('# Pin the service name');
    bp.spec.components = bp.spec.components.filter((c) => c.chartName === 'webui');
    out = serializeBlueprint(bp, { text: TEXT, docIndex: 1 });
    expect(out).not.toContain('ollama');
  });

  it('writes a new blueprint for a chart in conventional order', () => {
    const chart = { metadata: { name: 'ollama', version: '1.55.0' }, valuesYaml: 'replicaCount: 1\n' };
    const qs = { questions: [{ variable: 'replicaCount', type: 'int', label: 'Replicas' }] as Question[] };
    const c = withComponentQuestions(componentFor(chart, 'application-collection', { replicaCount: 1 }), 'blueprint', qs);
    const bp = newBlueprint({ displayName: 'Ollama', version: '1.0.0', description: 'Local LLMs', source: 'Custom' }, [c]);
    const out = serializeBlueprint(bp);
    const raw = parse(out);
    expect(Object.keys(raw)).toEqual(['apiVersion', 'kind', 'metadata', 'spec']);
    expect(Object.keys(raw.spec)).toEqual(['displayName', 'version', 'description', 'source', 'components']);
    expect(Object.keys(raw.spec.components[0])).toEqual(['chartRepo', 'chartName', 'chartVersion', 'values', 'questions']);
    expect(raw.metadata.name).toBe('ollama-1-0-0');
    expect(validateBlueprint(bp)).toEqual([]);
  });
});

describe('install preview', () => {
  it('saves only answers that differ from the blueprint defaults', () => {
    const bp = parseBlueprintFile(TEXT).blueprints[0].blueprint;
    const values = { ollama: { gpu: { enabled: false, number: 1 } } };
    const questions: Question[] = [
      { variable: 'ollama.gpu.enabled', type: 'boolean', show_subquestion_if: true, subquestions: [{ variable: 'ollama.gpu.number', type: 'int' }] },
    ];
    const out = parse(
      aiWorkloadFor(bp, [
        { chartName: 'ollama', questions, values, answers: { 'ollama.gpu.enabled': true, 'ollama.gpu.number': 2 } },
        { chartName: 'webui', questions: [], values: {}, answers: {} },
      ]),
    );
    expect(out.spec.source).toEqual({ sourceType: 'Blueprint', blueprint: { name: 'simple-chatbot', version: '1.0.0' } });
    expect(out.spec.componentValues).toEqual([{ componentName: 'ollama', values: { ollama: { gpu: { enabled: true, number: 2 } } } }]);
  });
});

describe('setup questions (spec.questions)', () => {
  const SETUP = `apiVersion: ai-factory.suse.com/v1alpha1
kind: Blueprint
metadata:
  name: stack-1-0-0
spec:
  displayName: Stack
  version: 1.0.0
  questions:
    questions:
      - component: backend
        variable: replicaCount
        label: Backend replicas
        type: int
        default: 2
      - component: open-webui
        variable: ingress.enabled
        type: boolean
        show_subquestion_if: true
        subquestions:
          - component: open-webui
            variable: ingress.host
            type: hostname
  components:
    - chartRepo: r
      chartName: backend
      chartVersion: 1.0.0
    - chartRepo: r
      chartName: open-webui
      chartVersion: 1.0.0
`;

  it('qualifies variables with the component and strips component', () => {
    const bp = parseBlueprintFile(SETUP).blueprints[0].blueprint;
    const doc = setupQuestions(bp);
    expect(doc.questions.map((q) => q.variable)).toEqual(['backend.replicaCount', 'open-webui.ingress.enabled']);
    expect(doc.questions[1].subquestions?.[0].variable).toBe('open-webui.ingress.host');
    expect('component' in doc.questions[0]).toBe(false);
  });

  it('round-trips byte for byte when unchanged', () => {
    const bp = parseBlueprintFile(SETUP).blueprints[0].blueprint;
    const again = withSetupQuestions(bp, setupQuestions(bp));
    expect(serializeBlueprint(again, { text: SETUP, docIndex: 0 })).toBe(SETUP);
  });

  it('splits on the longest component name', () => {
    expect(splitSetupVariable('open-webui.x.y', ['open', 'open-webui'])).toEqual({ component: 'open-webui', variable: 'x.y' });
    expect(splitSetupVariable('nope.x', ['open'])).toEqual({ variable: 'nope.x' });
  });

  it('writes component first, inserts before components, and removes when empty', () => {
    const text = SETUP.replace(/  questions:\n[\s\S]*?(?=  components:)/, '');
    const bp = parseBlueprintFile(text).blueprints[0].blueprint;
    const withQ = withSetupQuestions(bp, { questions: [{ variable: 'backend.service.type', type: 'enum', options: ['ClusterIP', 'LoadBalancer'], label: 'Service' }] });
    const out = serializeBlueprint(withQ, { text, docIndex: 0 });
    const raw = parse(out);
    expect(Object.keys(raw.spec)).toEqual(['displayName', 'version', 'questions', 'components']);
    expect(Object.keys(raw.spec.questions.questions[0])).toEqual(['component', 'variable', 'label', 'type', 'options']);
    expect(raw.spec.questions.questions[0]).toMatchObject({ component: 'backend', variable: 'service.type' });
    expect(serializeBlueprint(withSetupQuestions(withQ, { questions: [] }), { text: out, docIndex: 0 })).toBe(text);
  });

  it('flags questions that do not target a component', () => {
    const issues = validateSetupQuestions({ questions: [{ variable: 'replicaCount', type: 'int' }] }, ['backend']);
    expect(issues).toHaveLength(1);
    expect(issues[0].level).toBe('error');
  });

  it('turns setup answers into component overrides in the AIWorkload', () => {
    const bp = parseBlueprintFile(SETUP).blueprints[0].blueprint;
    const doc = setupQuestions(bp);
    const out = parse(
      aiWorkloadFor(
        bp,
        [
          { chartName: 'backend', questions: [], values: { replicaCount: 1 }, answers: {} },
          { chartName: 'open-webui', questions: [], values: { ingress: { enabled: false, host: '' } }, answers: {} },
        ],
        undefined,
        { questions: doc.questions, answers: { 'backend.replicaCount': 3, 'open-webui.ingress.enabled': true, 'open-webui.ingress.host': 'chat.example.com' } },
      ),
    );
    expect(out.spec.componentValues).toEqual([
      { componentName: 'backend', values: { replicaCount: 3 } },
      { componentName: 'open-webui', values: { ingress: { enabled: true, host: 'chat.example.com' } } },
    ]);
  });
});

describe('copying component questions into the setup form', () => {
  it('names the component in labels once', () => {
    expect(setupLabel('ollama', 'Service Type', 'service.type')).toBe('ollama: Service Type');
    expect(setupLabel('ollama', 'Ollama service type', 'service.type')).toBe('Ollama service type');
    expect(setupLabel('ollama', undefined, 'service.type')).toBe('ollama: service.type');
    const r = withComponentLabels(
      [
        { variable: 'open-webui.service.type', label: 'Service Type', type: 'enum' },
        { variable: 'ollama.x', label: 'ollama: X', type: 'string' },
        { variable: 'other', label: 'Other', type: 'string' },
      ],
      ['open-webui', 'ollama'],
    );
    expect(r.changed).toBe(1);
    expect(r.questions.map((q) => q.label)).toEqual(['open-webui: Service Type', 'ollama: X', 'Other']);
  });

  it('qualifies show_if', () => {
    expect(qualifyShowIf('service.type=NodePort||service.type!=ClusterIP&&gpu.enabled=true', 'ollama')).toBe(
      'ollama.service.type=NodePort||ollama.service.type!=ClusterIP&&ollama.gpu.enabled=true',
    );
  });

  it('flattens subquestions into show_if questions', () => {
    const qs = toSetupQuestions('ollama', [
      {
        variable: 'ingress.enabled',
        label: 'Enable Ingress',
        type: 'boolean',
        group: 'Networking',
        show_subquestion_if: true,
        subquestions: [{ variable: 'ingress.host', label: 'Host', type: 'hostname' }],
      },
      { variable: 'service.nodePort', label: 'Node port', type: 'int', show_if: 'service.type=NodePort' },
    ]);
    expect(qs).toEqual([
      { variable: 'ollama.ingress.enabled', label: 'ollama: Enable Ingress', type: 'boolean', group: 'Networking' },
      { variable: 'ollama.ingress.host', label: 'ollama: Host', type: 'hostname', group: 'Networking', show_if: 'ollama.ingress.enabled=true' },
      { variable: 'ollama.service.nodePort', label: 'ollama: Node port', type: 'int', show_if: 'ollama.service.type=NodePort' },
    ]);
  });
});

describe('flattening setup subquestions', () => {
  it('makes subquestions show_if questions after their parent, keeping extra keys', () => {
    const r = flattenSubquestions([
      { _id: 'a', variable: 'x.ingress.enabled', type: 'boolean', group: 'Net', show_subquestion_if: true, subquestions: [{ _id: 'b', variable: 'x.ingress.host', type: 'hostname' }] },
      { _id: 'c', variable: 'x.y', type: 'string' },
    ] as (Question & { _id: string })[]);
    expect(r.changed).toBe(1);
    expect(r.questions).toEqual([
      { _id: 'a', variable: 'x.ingress.enabled', type: 'boolean', group: 'Net' },
      { _id: 'b', variable: 'x.ingress.host', type: 'hostname', group: 'Net', show_if: 'x.ingress.enabled=true' },
      { _id: 'c', variable: 'x.y', type: 'string' },
    ]);
  });
});
