import type { ChartRef, ChartSource, ChartSummary, GitChart, LoadedChart, RepositoryInfo } from '@rqg/core';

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
    return (await call<{ repositories: RepositoryInfo[] }>('repositories')).repositories;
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
