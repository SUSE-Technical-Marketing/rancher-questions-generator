// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { chartFromFolder, findChartDirs, findFolderChart, isBlueprintCandidate, isChartFile, listFolderBlueprints, listFolderCharts, type FolderFile } from './folder';

function folder(entries: Record<string, string>): Map<string, FolderFile> {
  return new Map(Object.entries(entries).map(([path, body]) => [path, { path, size: body.length, text: async () => body }]));
}

const chart = (name: string, version = '1.0.0') => `apiVersion: v2\nname: ${name}\nversion: ${version}\n`;

describe('local folders', () => {
  const files = folder({
    'Chart.yaml': chart('root'),
    'values.yaml': 'a: 1\n',
    'charts/sub/Chart.yaml': chart('vendored-subchart'),
    'catalog/components/app/Chart.yaml': chart('app', '0.2.0'),
    'catalog/components/app/values.yaml': '# Replicas\nreplicaCount: 2\n',
    'catalog/components/app/questions.yml': 'questions: []\n',
    'catalog/components/app/app-readme.md': 'Hello',
    'node_modules/x/Chart.yaml': chart('ignored'),
    '.git/Chart.yaml': chart('ignored'),
    'broken/Chart.yaml': 'name: [oops',
  });

  it('finds charts but not vendored subcharts or skipped directories', () => {
    expect(findChartDirs(files.keys())).toEqual(['', 'broken', 'catalog/components/app']);
    expect(isChartFile('node_modules/x/Chart.yaml')).toBe(false);
    expect(isChartFile('templates/deployment.yaml')).toBe(false);
  });

  it('lists readable charts', async () => {
    const list = await listFolderCharts(files);
    expect(list.map((c) => `${c.path}:${c.name}@${c.version}`)).toEqual([':root@1.0.0', 'catalog/components/app:app@0.2.0']);
  });

  it('loads a chart directory like the server does', async () => {
    const c = await chartFromFolder(files, 'catalog/components/app');
    expect(c.metadata).toMatchObject({ name: 'app', version: '0.2.0' });
    expect(c.valuesYaml).toContain('replicaCount');
    expect(c.questionsYaml).toBe('questions: []\n');
    expect(c.appReadme).toBe('Hello');
    expect(c.readme).toBeUndefined();
  });

  it('explains what is wrong', async () => {
    await expect(chartFromFolder(files, 'nope')).rejects.toThrow('No Chart.yaml in nope');
    await expect(chartFromFolder(files, 'broken')).rejects.toThrow('not valid YAML');
  });
});

describe('blueprint folders', () => {
  const bp = `apiVersion: ai-factory.suse.com/v1alpha1
kind: Blueprint
metadata:
  name: helpdesk-1-1-0
spec:
  displayName: Helpdesk
  version: 1.1.0
  components:
    - chartName: ollama
      chartRepo: ai-labs
      chartVersion: 1.95.0
      questions:
        questions: []
    - chartName: open-webui
      chartRepo: ai-labs
      chartVersion: 18.4.0
`;
  const files = folder({
    'blueprints/helpdesk-1-1-0.yaml': bp,
    'blueprints/catalog.yaml': 'apiVersion: ai-factory.suse.com/v1alpha1\nkind: BlueprintCatalog\nmetadata: {name: x}\n',
    'charts/ollama/1.94.0/Chart.yaml': chart('ollama', '1.94.0'),
    'charts/ollama/1.95.0/Chart.yaml': chart('ollama', '1.95.0'),
    'charts/ollama/1.95.0/templates/x.yaml': 'kind: Blueprint\n',
    'charts/ollama/1.95.0/values.local.yaml': 'kind: Blueprint\n',
  });

  it('reads YAML outside chart templates and values', () => {
    expect(isBlueprintCandidate('blueprints/a.yaml')).toBe(true);
    expect(isBlueprintCandidate('charts/x/templates/a.yaml')).toBe(false);
    expect(isBlueprintCandidate('charts/x/values.local.yaml')).toBe(false);
    expect(isBlueprintCandidate('charts/x/Chart.yaml')).toBe(false);
  });

  it('lists the blueprints', async () => {
    const list = await listFolderBlueprints(files);
    expect(list).toEqual([
      expect.objectContaining({ path: 'blueprints/helpdesk-1-1-0.yaml', displayName: 'Helpdesk', version: '1.1.0', charts: ['ollama 1.95.0', 'open-webui 18.4.0'], questions: 1 }),
    ]);
  });

  it('finds a component chart by name and version', async () => {
    expect(await findFolderChart(files, 'ollama', '1.95.0')).toEqual({ path: 'charts/ollama/1.95.0', versions: ['1.95.0'] });
    expect(await findFolderChart(files, 'ollama', '2.0.0')).toEqual({ versions: ['1.94.0', '1.95.0'] });
    expect(await findFolderChart(files, 'open-webui', '18.4.0')).toEqual({ versions: [] });
  });
});
