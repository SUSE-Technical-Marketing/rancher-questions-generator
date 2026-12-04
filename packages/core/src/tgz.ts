/**
 * Read the chart files of a Helm chart archive (.tgz) in the browser, so a
 * chart downloaded through Rancher's ClusterRepo API loads like a folder.
 */
import { chartFromFolder, findChartDirs, isChartFile, MAX_CHART_FILE, type FolderFile } from './folder';
import type { LoadedChart } from './types';

async function gunzip(data: ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const field = (b: Uint8Array, start: number, len: number) => text(b.subarray(start, start + len)).replace(/\0.*$/s, '');

/** Files in a tar archive that pass the filter (regular files only; PAX/GNU long names supported). */
export function untar(tar: Uint8Array, want: (path: string) => boolean): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  let off = 0;
  let longName: string | undefined;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    let name = field(h, 0, 100);
    const prefix = field(h, 345, 155);
    if (prefix) name = `${prefix}/${name}`;
    const size = parseInt(field(h, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    const body = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = text(body).replace(/\0.*$/s, '');
      continue;
    }
    if (type === 'x') {
      const m = text(body).match(/\d+ path=([^\n]*)\n/);
      if (m) longName = m[1];
      continue;
    }
    if (longName) {
      name = longName;
      longName = undefined;
    }
    if ((type === '0' || type === '\0') && want(name)) out.set(name.replace(/^\.\//, ''), body.slice());
  }
  return out;
}

/** The chart files (Chart.yaml, values, questions, schema, readmes) in a .tgz archive. */
export async function filesFromTgz(data: ArrayBuffer | Uint8Array): Promise<Map<string, FolderFile>> {
  const entries = untar(await gunzip(data), isChartFile);
  const files = new Map<string, FolderFile>();
  for (const [path, bytes] of entries) {
    if (bytes.length > MAX_CHART_FILE) continue;
    files.set(path, { path, size: bytes.length, text: async () => text(bytes) });
  }
  return files;
}

/** Load the (top-level) chart in a .tgz archive. */
export async function chartFromTgz(data: ArrayBuffer | Uint8Array): Promise<LoadedChart> {
  const files = await filesFromTgz(data);
  const [dir] = findChartDirs(files.keys());
  if (dir === undefined) throw new Error('The chart archive has no Chart.yaml.');
  return chartFromFolder(files, dir);
}
