/** Question types understood by Rancher's app install form. */
export const QUESTION_TYPES = [
  'string',
  'multiline',
  'password',
  'int',
  'float',
  'boolean',
  'enum',
  'hostname',
  'storageclass',
  'pvc',
  'secret',
  'cloudcredential',
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** A question as written in questions.yaml. */
export interface Question {
  variable: string;
  label?: string;
  description?: string;
  type: QuestionType;
  required?: boolean;
  default?: string | number | boolean;
  group?: string;
  options?: string[];
  min?: number;
  max?: number;
  min_length?: number;
  max_length?: number;
  valid_chars?: string;
  invalid_chars?: string;
  show_if?: string;
  show_subquestion_if?: string | boolean;
  subquestions?: Question[];
}

/** The whole questions.yaml document. Unknown top-level keys are kept in `extra`. */
export interface QuestionsDoc {
  questions: Question[];
  extra?: Record<string, unknown>;
}

/** Chart metadata from Chart.yaml. */
export interface ChartMetadata {
  apiVersion?: string;
  name: string;
  version: string;
  appVersion?: string;
  description?: string;
  icon?: string;
  keywords?: string[];
  annotations?: Record<string, string>;
}

/** A chart as returned by a ChartSource: metadata plus raw file contents. */
export interface LoadedChart {
  metadata: ChartMetadata;
  valuesYaml: string;
  valuesSchema?: string;
  questionsYaml?: string;
  appReadme?: string;
  readme?: string;
}

/** Where a chart came from, so a project can reload it. */
export type ChartRef =
  | { kind: 'url'; url: string }
  | { kind: 'repo'; repository?: string; repositoryUrl?: string; chart: string; version?: string }
  | { kind: 'git'; url: string; ref?: string; path?: string }
  | { kind: 'upload'; fileName: string }
  /** A chart read from a local folder; `path` is the chart directory inside it. */
  | { kind: 'folder'; folder: string; path: string };

export interface RepositoryInfo {
  name: string;
  url: string;
  description?: string;
  authenticated: boolean;
  needsCredentials?: boolean;
  /** The Kubernetes Secret picked in the UI for its credentials. */
  secretRef?: { namespace: string; name: string };
}

export interface ChartSummary {
  name: string;
  versions?: string[];
  appVersion?: string;
  description?: string;
  icon?: string;
  keywords?: string[];
}

export interface GitChart {
  path: string;
  name: string;
  version: string;
  description?: string;
}

/**
 * Loads charts. The standalone app implements this with the Go backend; the
 * Rancher extension implements it with Rancher's catalog API.
 */
export interface ChartSource {
  listRepositories(): Promise<RepositoryInfo[]>;
  listCharts(repo: { repository?: string; repositoryUrl?: string }): Promise<ChartSummary[]>;
  chartVersions(repo: { repository?: string; repositoryUrl?: string }, chart: string): Promise<string[]>;
  listGitCharts(url: string, ref?: string): Promise<GitChart[]>;
  load(ref: Exclude<ChartRef, { kind: 'upload' } | { kind: 'folder' }>): Promise<LoadedChart>;
  upload?(file: File): Promise<LoadedChart>;
}

/** Severity-tagged validation finding. */
export interface Issue {
  level: 'error' | 'warning';
  variable?: string;
  message: string;
}
