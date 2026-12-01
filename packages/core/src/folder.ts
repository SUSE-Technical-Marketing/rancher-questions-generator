/**
 * Read charts from a local folder in the browser (no upload). Works with any
 * file source: the File System Access API or an <input webkitdirectory>.
 */
import { parse } from 'yaml';
import type { ChartMetadata, GitChart, LoadedChart } from './types';

/** A file inside the chosen folder; `path` is relative to the folder, with "/" separators. */
export interface FolderFile {
  path: string;
  size: number;
  text(): Promise<string>;
}

/** Files the editor reads from a chart directory (lower-cased). */
export const CHART_FILES = new Set([
  'chart.yaml',
  'values.yaml',
  'values.yml',
  'values.schema.json',
  'questions.yaml',
  'questions.yml',
  'app-readme.md',
  'readme.md',
]);

/** Directories never searched for charts. */
export const SKIP_DIRS = new Set(['.git', 'node_modules', '.github', 'dist', 'vendor']);

export const MAX_CHART_FILE = 4 << 20;

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** Whether a path should be read at all (a chart file outside skipped directories). */
export function isChartFile(path: string): boolean {
  if (path.split('/').some((seg) => SKIP_DIRS.has(seg))) return false;
  return CHART_FILES.has(baseOf(path).toLowerCase());
}

/**
 * Chart directories among the given paths: every directory with a Chart.yaml,
 * except subcharts vendored under another chart's charts/ folder.
 */
export function findChartDirs(paths: Iterable<string>): string[] {
  const dirs = new Set<string>();
  for (const p of paths) {
    if (baseOf(p) === 'Chart.yaml' && isChartFile(p)) dirs.add(dirOf(p));
  }
  const all = [...dirs];
  return all
    .filter((d) => !all.some((parent) => parent !== d && d.startsWith(join(parent, 'charts/'))))
    .sort((a, b) => a.localeCompare(b));
}

function pick(files: Map<string, FolderFile>, dir: string, ...names: string[]): FolderFile | undefined {
  for (const n of names) {
    for (const [p, f] of files) if (dirOf(p) === dir && baseOf(p).toLowerCase() === n) return f;
  }
  return undefined;
}

async function read(f: FolderFile | undefined): Promise<string | undefined> {
  if (!f || f.size > MAX_CHART_FILE) return undefined;
  return f.text();
}

/** Load one chart directory into the same shape the server returns. */
export async function chartFromFolder(files: Map<string, FolderFile>, dir: string): Promise<LoadedChart> {
  const chartYaml = await read(pick(files, dir, 'chart.yaml'));
  if (!chartYaml) throw new Error(`No Chart.yaml in ${dir || 'the chosen folder'}.`);
  let metadata: ChartMetadata;
  try {
    metadata = parse(chartYaml) as ChartMetadata;
  } catch (e) {
    throw new Error(`Chart.yaml in ${dir || 'the chosen folder'} is not valid YAML: ${(e as Error).message}`);
  }
  if (!metadata?.name) throw new Error(`Chart.yaml in ${dir || 'the chosen folder'} has no name.`);
  return {
    metadata: { ...metadata, version: String(metadata.version ?? ''), appVersion: metadata.appVersion === undefined ? undefined : String(metadata.appVersion) },
    valuesYaml: (await read(pick(files, dir, 'values.yaml', 'values.yml'))) ?? '',
    valuesSchema: await read(pick(files, dir, 'values.schema.json')),
    questionsYaml: await read(pick(files, dir, 'questions.yaml', 'questions.yml')),
    appReadme: await read(pick(files, dir, 'app-readme.md')),
    readme: await read(pick(files, dir, 'readme.md')),
  };
}

/** Summaries of every chart in the folder, for a picker. Unreadable charts are skipped. */
export async function listFolderCharts(files: Map<string, FolderFile>): Promise<GitChart[]> {
  const out: GitChart[] = [];
  for (const dir of findChartDirs(files.keys())) {
    try {
      const meta = parse((await read(pick(files, dir, 'chart.yaml'))) ?? '') as ChartMetadata;
      if (meta?.name) out.push({ path: dir, name: meta.name, version: String(meta.version ?? ''), description: meta.description });
    } catch {
      /* skip */
    }
  }
  return out;
}
