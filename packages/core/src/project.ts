import type { Answers } from './answers';
import type { ChartRef, LoadedChart, QuestionsDoc } from './types';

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
