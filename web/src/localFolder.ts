/**
 * Local chart folders. Chrome and Edge use the File System Access API, which
 * can also write questions.yaml back into the chart folder; other browsers
 * fall back to <input webkitdirectory> (read-only). Files never leave the browser.
 */
import { isChartFile, SKIP_DIRS, type FolderFile } from '@rqg/core';

// The File System Access API is not in TypeScript's DOM types yet.
type Permission = 'granted' | 'denied' | 'prompt';
interface DirHandle {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<DirHandle | FileHandle>;
  getDirectoryHandle(name: string): Promise<DirHandle>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileHandle>;
  queryPermission(opts: { mode: 'read' | 'readwrite' }): Promise<Permission>;
  requestPermission(opts: { mode: 'read' | 'readwrite' }): Promise<Permission>;
}
interface FileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
}
export type ChartDirHandle = DirHandle;

declare global {
  interface Window {
    showDirectoryPicker?: (opts?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<DirHandle>;
  }
}

/** Whether this browser can write back into a chosen folder. */
export const canWriteFolders = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

export interface PickedFolder {
  name: string;
  files: Map<string, FolderFile>;
  /** Only with the File System Access API. */
  root?: DirHandle;
}

const MAX_DEPTH = 6;

async function walk(dir: DirHandle, prefix: string, depth: number, files: Map<string, FolderFile>) {
  for await (const entry of dir.values()) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === 'directory') {
      if (depth < MAX_DEPTH && !SKIP_DIRS.has(entry.name)) await walk(entry, path, depth + 1, files);
    } else if (isChartFile(path)) {
      const file = await entry.getFile();
      files.set(path, { path, size: file.size, text: () => file.text() });
    }
  }
}

/** Ask for a folder with read/write access (Chrome, Edge). Returns undefined if the user cancels. */
export async function pickFolder(): Promise<PickedFolder | undefined> {
  let root: DirHandle;
  try {
    root = await window.showDirectoryPicker!({ id: 'rqg-charts', mode: 'readwrite' });
  } catch (e) {
    if ((e as DOMException).name === 'AbortError') return undefined;
    throw e;
  }
  const files = new Map<string, FolderFile>();
  await walk(root, '', 0, files);
  return { name: root.name, files, root };
}

/** Folder chosen with <input webkitdirectory>. Paths there start with the folder name. */
export function folderFromInput(list: FileList): PickedFolder | undefined {
  const all = [...list];
  if (!all.length) return undefined;
  const name = all[0].webkitRelativePath.split('/')[0];
  const files = new Map<string, FolderFile>();
  for (const f of all) {
    const path = f.webkitRelativePath.split('/').slice(1).join('/');
    if (isChartFile(path)) files.set(path, { path, size: f.size, text: () => f.text() });
  }
  return { name, files };
}

/** The handle for a chart directory inside the chosen folder. */
export async function chartDir(root: DirHandle, path: string): Promise<DirHandle> {
  let dir = root;
  for (const seg of path.split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(seg);
  return dir;
}

/** Make sure we may write; must be called from a click. */
export async function ensureWritable(dir: DirHandle): Promise<boolean> {
  if ((await dir.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
  return (await dir.requestPermission({ mode: 'readwrite' })) === 'granted';
}

/** Name of the existing questions file in a chart directory, if any. */
export async function existingQuestionsFile(dir: DirHandle): Promise<string | undefined> {
  for (const name of ['questions.yaml', 'questions.yml']) {
    try {
      await dir.getFileHandle(name);
      return name;
    } catch {
      /* not there */
    }
  }
  return undefined;
}

/** Write questions into the chart directory, keeping a .yml name if the chart already uses one. */
export async function writeQuestions(dir: DirHandle, text: string): Promise<string> {
  const name = (await existingQuestionsFile(dir)) ?? 'questions.yaml';
  const handle = await dir.getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  await w.write(text);
  await w.close();
  return name;
}

// Remember the chart folder across reloads (handles can be stored in IndexedDB).
const DB = 'rqg';
const STORE = 'handles';
const KEY = 'chart-folder';

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function rememberChartDir(dir: DirHandle | undefined): Promise<void> {
  try {
    const d = await db();
    const tx = d.transaction(STORE, 'readwrite');
    if (dir) tx.objectStore(STORE).put(dir, KEY);
    else tx.objectStore(STORE).delete(KEY);
    await new Promise((r) => (tx.oncomplete = r));
  } catch {
    /* storage unavailable: the folder is only remembered for this page */
  }
}

export async function recallChartDir(): Promise<DirHandle | undefined> {
  try {
    const d = await db();
    const req = d.transaction(STORE).objectStore(STORE).get(KEY);
    return await new Promise((resolve) => {
      req.onsuccess = () => resolve(req.result as DirHandle | undefined);
      req.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  }
}
