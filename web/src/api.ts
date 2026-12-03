import type { ChartRef, ChartSource, ChartSummary, ClusterRepoInfo, GitChart, LoadedChart, RepositoryInfo } from '@rqg/core';

/**
 * ChartSource backed by the Go server. Paths are relative ("api/…") so the app
 * works at any base path: behind Rancher's service proxy, an ingress subpath,
 * or at the root.
 */
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`api/${path}`, init);
  } catch {
    throw new Error('Could not reach the Questions Generator server.');
  }
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`The server returned an unexpected response (HTTP ${res.status}). Is the app behind a proxy that rewrites paths?`);
  }
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Request failed (HTTP ${res.status})`);
  return body as T;
}

const post = <T>(path: string, body: unknown) =>
  call<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const httpSource: Required<ChartSource> = {
  async listRepositories() {
    return restoreSecretPicks((await call<{ repositories: RepositoryInfo[] }>('repositories')).repositories);
  },
  async listCharts(repo) {
    return (await post<{ charts: ChartSummary[] }>('repositories/charts', repo)).charts;
  },
  async chartVersions(repo, chart) {
    return (await post<{ versions: string[] }>('charts/versions', { ...repo, chart })).versions;
  },
  async listGitCharts(url, ref) {
    return (await post<{ charts: GitChart[] }>('git/charts', { url, ref: ref || undefined })).charts;
  },
  load(ref: Exclude<ChartRef, { kind: 'upload' } | { kind: 'folder' }>) {
    switch (ref.kind) {
      case 'url':
        return post<LoadedChart>('charts/load', { url: ref.url });
      case 'repo':
        return post<LoadedChart>('charts/load', { repository: ref.repository, repositoryUrl: ref.repositoryUrl, chart: ref.chart, version: ref.version });
      case 'git':
        return post<LoadedChart>('charts/load', { git: { url: ref.url, ref: ref.ref, path: ref.path } });
    }
  },
  upload(file: File) {
    const form = new FormData();
    form.append('chart', file);
    return call<LoadedChart>('charts/upload', { method: 'POST', body: form });
  },
};

export async function serverVersion(): Promise<string | undefined> {
  try {
    return (await call<{ version: string }>('health')).version;
  } catch {
    return undefined;
  }
}

/** A blueprint found in a Git repository. */
export interface GitBlueprint {
  path: string;
  name?: string;
  displayName: string;
  version: string;
  description?: string;
  source?: string;
  charts: string[];
  /** How many components embed questions. */
  questions: number;
}

export async function listGitBlueprints(url: string, ref?: string): Promise<{ blueprints: GitBlueprint[]; clusterRepos: ClusterRepoInfo[] }> {
  return post('git/blueprints', { url, ref: ref || undefined });
}

/** Raw blueprint YAML from a URL or a file in a Git repository. */
export async function loadBlueprintText(src: { url: string } | { git: { url: string; ref?: string; path: string } }): Promise<string> {
  return (await post<{ yaml: string }>('blueprints/load', src)).yaml;
}

// Kubernetes Secrets for repository credentials --------------------------------

/** A Secret that can hold registry credentials (the server never sends its contents). */
export interface SecretInfo {
  namespace: string;
  name: string;
  type: string;
  /** Registries an image pull Secret has entries for. */
  registries?: string[];
}
export interface SecretList {
  available: boolean;
  reason?: string;
  /** Where the server looked: "every namespace" or a list. */
  where?: string;
  cluster?: string;
  secrets?: SecretInfo[];
  problems?: string[];
}
export type SecretRef = { namespace: string; name: string };

export const listSecrets = () => call<SecretList>('secrets');

const PICKS_KEY = 'rqg.secret-picks.v1';
function readPicks(): Record<string, SecretRef> {
  try {
    return JSON.parse(localStorage.getItem(PICKS_KEY) ?? '{}') as Record<string, SecretRef>;
  } catch {
    return {};
  }
}
function writePicks(p: Record<string, SecretRef>) {
  try {
    localStorage.setItem(PICKS_KEY, JSON.stringify(p));
  } catch {
    /* storage unavailable */
  }
}

/** Use a Secret's credentials for a repository (null: stop). Remembered in this browser. */
export async function useSecret(repository: string, ref: SecretRef | null): Promise<RepositoryInfo> {
  const res = await post<{ repository: RepositoryInfo }>('repositories/secret', { repository, ...(ref ?? {}) });
  const picks = readPicks();
  if (ref) picks[repository] = ref;
  else delete picks[repository];
  writePicks(picks);
  return res.repository;
}

/**
 * The server forgets picked Secrets when it restarts: pick them again for
 * repositories that need credentials. Returns the repositories, updated.
 */
export async function restoreSecretPicks(repos: RepositoryInfo[]): Promise<RepositoryInfo[]> {
  const picks = readPicks();
  return Promise.all(
    repos.map(async (r) => {
      const ref = picks[r.name];
      if (!ref || r.secretRef || !r.needsCredentials) return r;
      try {
        return (await post<{ repository: RepositoryInfo }>('repositories/secret', { repository: r.name, ...ref })).repository;
      } catch {
        return r;
      }
    }),
  );
}

/** Registry host of a repository URL. */
export const hostOf = (url: string) => url.replace(/^(oci|https?):\/\//, '').split('/')[0].toLowerCase();
