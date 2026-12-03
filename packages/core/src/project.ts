import type { Answers } from './answers';
import type { Blueprint, BlueprintComponent, ClusterRepoInfo, QuestionsMode } from './blueprint';
import type { ChartRef, LoadedChart, QuestionsDoc } from './types';

/** One blueprint component while it is being edited. */
export interface BlueprintComponentState {
  /** The component as written in the blueprint, without its questions. */
  spec: BlueprintComponent;
  /** Where the install form comes from. */
  mode: QuestionsMode;
  /** The questions being edited for this component. */
  doc: QuestionsDoc;
  sections?: string[];
  answers?: Answers;
  /** The chart as downloaded (before the blueprint's values are applied). */
  chart?: LoadedChart;
  /** Repository URL to use when chartRepo is not a known repository name. */
  repositoryUrl?: string;
  /** The chart was read from a local folder: the folder's name and the chart directory inside it. */
  local?: { folder: string; path: string };
}

/** A SUSE AI Factory Blueprint being edited. */
export interface BlueprintProject {
  /** Metadata and spec; spec.components is rebuilt from `components` on save. */
  blueprint: Blueprint;
  components: BlueprintComponentState[];
  /** The shared setup form (spec.questions); variables qualified as "<chartName>.<path>". */
  setup?: { doc: QuestionsDoc; sections?: string[]; answers?: Answers };
  /** The component in the editor, or SETUP (-1) for the setup form. */
  active: number;
  /** The imported file, so saving keeps its comments and formatting. */
  original?: { text: string; docIndex: number; fileName?: string };
  /** ClusterRepos found next to the blueprint (name -> URL). */
  clusterRepos?: ClusterRepoInfo[];
  /** Where it was imported from, for display. */
  origin?: string;
}

/** A saved editing session. Stored as JSON in the browser and in project files. */
export interface Project {
  format: 'rancher-questions-generator/project';
  version: 1;
  name: string;
  source?: ChartRef;
  /** The chart as loaded, so a project opens without network access. */
  chart?: LoadedChart;
  doc: QuestionsDoc;
  /** Section (tab) order, including empty sections. The first is the top page. */
  sections?: string[];
  answers?: Answers;
  /** Set when editing an AI Factory blueprint instead of a single chart. */
  blueprint?: BlueprintProject;
  updatedAt: string;
}

export function newProject(name = 'Untitled'): Project {
  return { format: 'rancher-questions-generator/project', version: 1, name, doc: { questions: [] }, updatedAt: new Date().toISOString() };
}

/** Parse a project file, rejecting anything that is not one. */
export function parseProject(text: string): Project {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  const p = raw as Partial<Project>;
  if (p?.format !== 'rancher-questions-generator/project') throw new Error('This file is not a Questions Generator project.');
  if (p.version !== 1) throw new Error(`Unsupported project version ${String(p.version)}.`);
  if (!p.doc || !Array.isArray(p.doc.questions)) throw new Error('The project has no questions list.');
  return { ...newProject(), ...p } as Project;
}

export function serializeProject(p: Project): string {
  return JSON.stringify({ ...p, updatedAt: new Date().toISOString() }, null, 2);
}
