import { isMap, isScalar, isSeq, parseDocument, type Node, type Pair } from 'yaml';

export type ValueKind = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';

/** One node of a values.yaml tree, with the comment written above it. */
export interface ValueNode {
  path: string;
  key: string;
  kind: ValueKind;
  value: unknown;
  comment?: string;
  children?: ValueNode[];
}

export interface ParsedValues {
  data: Record<string, unknown>;
  tree: ValueNode[];
  /** Flat lookup by dotted path. */
  byPath: Map<string, ValueNode>;
  errors: string[];
}

function kindOf(v: unknown): ValueKind {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'object') return 'object';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'boolean';
  return 'string';
}

/** Helm-chart comment conventions: strip "#", "--" (helm-docs) and "@param x" (readme-generator) prefixes. */
export function cleanComment(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const lines = raw
    .split('\n')
    .map((l) => l.replace(/^\s*#+\s?/, '').trim())
    .filter((l) => l && !/^[-=#*]{3,}$/.test(l) && !/^@(section|skip|extra)\b/.test(l));
  const text = lines
    .map((l) => l.replace(/^--\s*/, '').replace(/^@param\s+\S+\s*/, ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text || undefined;
}

/** Join a parent path and a key. Keys that contain dots are not addressable by Rancher, so they are kept verbatim. */
export function joinPath(parent: string, key: string): string {
  return parent ? `${parent}.${key}` : key;
}

function walk(node: Node | null | undefined, path: string, key: string, comment: string | undefined, byPath: Map<string, ValueNode>): ValueNode {
  const out: ValueNode = { path, key, kind: 'null', value: null, comment };
  if (isMap(node)) {
    out.kind = 'object';
    out.children = node.items.map((pair: Pair, i: number) => {
      const k = isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
      const keyNode = pair.key as Node | null;
      const valueNode = pair.value as Node | null;
      // A comment above the first key of a nested map is attached to the map itself.
      const c =
        cleanComment(keyNode?.commentBefore) ??
        (i === 0 ? cleanComment(node.commentBefore) : undefined) ??
        cleanComment((valueNode as { comment?: string } | null)?.comment);
      return walk(valueNode, joinPath(path, k), k, c, byPath);
    });
    out.value = undefined;
  } else if (isSeq(node)) {
    out.kind = 'array';
    out.value = node.toJSON();
  } else if (isScalar(node)) {
    out.value = node.value;
    out.kind = kindOf(node.value);
  } else if (node) {
    out.value = node.toJSON();
    out.kind = kindOf(out.value);
  }
  if (path) byPath.set(path, out);
  return out;
}

/** Parse values.yaml, keeping comments so they can become question descriptions. */
export function parseValues(text: string): ParsedValues {
  const doc = parseDocument(text ?? '', { keepSourceTokens: false });
  const errors = doc.errors.map((e) => e.message);
  const byPath = new Map<string, ValueNode>();
  const root = walk(doc.contents as Node | null, '', '', undefined, byPath);
  const data = (doc.toJSON() ?? {}) as Record<string, unknown>;
  return { data: typeof data === 'object' && !Array.isArray(data) ? data : {}, tree: root.children ?? [], byPath, errors };
}

/** Read a dotted path such as "ingress.hosts[0].host". */
export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of splitPath(path)) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[seg];
  }
  return cur;
}

/** Write a dotted path, creating objects/arrays as needed. Returns the same object. */
export function setPath(obj: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const segs = splitPath(path);
  let cur: Record<string | number, unknown> = obj;
  segs.forEach((seg, i) => {
    if (i === segs.length - 1) {
      cur[seg] = value;
      return;
    }
    const next = cur[seg];
    if (next === null || typeof next !== 'object') {
      cur[seg] = typeof segs[i + 1] === 'number' ? [] : {};
    }
    cur = cur[seg] as Record<string | number, unknown>;
  });
  return obj;
}

export function splitPath(path: string): (string | number)[] {
  const out: (string | number)[] = [];
  for (const part of path.split('.')) {
    const m = part.match(/^([^[\]]*)((?:\[\d+\])*)$/);
    if (!m) {
      out.push(part);
      continue;
    }
    if (m[1]) out.push(m[1]);
    for (const idx of m[2].matchAll(/\[(\d+)\]/g)) out.push(Number(idx[1]));
  }
  return out;
}

/** Whether a dotted path exists in the values (array indexes allowed). */
export function hasPath(obj: unknown, path: string): boolean {
  let cur: unknown = obj;
  for (const seg of splitPath(path)) {
    if (cur === null || typeof cur !== 'object' || !(seg in (cur as object))) return false;
    cur = (cur as Record<string | number, unknown>)[seg];
  }
  return true;
}
