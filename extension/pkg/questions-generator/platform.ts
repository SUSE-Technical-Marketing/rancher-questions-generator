/**
 * The generator inside Rancher: charts come from ClusterRepos (Rancher holds
 * their credentials), blueprints from AI Factory, and installing uses the
 * signed-in user's permissions. Everything is read in the browser.
 */
import { parseAllDocuments, stringify } from 'yaml';
import { chartFromTgz, type ChartRef, type ChartSource, type ChartSummary, type RepositoryInfo } from '@rqg/core';
import type { BlueprintTarget, ClusterBlueprint, InstallCheck, Platform } from '@rqg/app';

const STEVE = '/v1';
/** Rancher's proxy to the local cluster's Kubernetes API (where AI Factory runs). */
const LOCAL_K8S = '/k8s/clusters/local';
const BLUEPRINTS = `${ STEVE }/ai-factory.suse.com.blueprints`;
const CLUSTER_REPOS = `${ STEVE }/catalog.cattle.io.clusterrepos`;
const FIELD_MANAGER = 'rancher-questions-generator';

function csrf(): Record<string, string> {
  const m = document.cookie.match(/(?:^|;\s*)CSRF=([^;]+)/);

  return m ? { 'X-Api-Csrf': decodeURIComponent(m[1]) } : {};
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const method = init.method ?? 'GET';
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers:     {
      Accept: 'application/json',
      ...(method === 'GET' ? {} : csrf()),
      ...(init.headers as Record<string, string> | undefined),
    },
  });

  if (!res.ok) {
    let msg = '';

    try {
      const body = await res.json();

      msg = body.message || body.error || '';
    } catch {
      /* not JSON */
    }
    throw new HttpError(res.status, msg || `${ res.status } ${ res.statusText }`);
  }

  return res;
}
const getJson = async<T>(path: string): Promise<T> => (await request(path)).json() as Promise<T>;

// Charts from ClusterRepos ------------------------------------------------------

interface IndexEntry {
  name: string;
  version: string;
  appVersion?: string;
  description?: string;
  icon?: string;
  keywords?: string[];
}
interface SteveList<T> {
  data: T[];
}
interface ClusterRepo {
  metadata: { name: string; annotations?: Record<string, string> };
  spec: { url?: string; gitRepo?: string; gitBranch?: string };
}

const indexes = new Map<string, Promise<Record<string, IndexEntry[]>>>();

function index(repo: string): Promise<Record<string, IndexEntry[]>> {
  let p = indexes.get(repo);

  if (!p) {
    p = getJson<{ entries?: Record<string, IndexEntry[]> }>(`${ CLUSTER_REPOS }/${ encodeURIComponent(repo) }?link=index`).then((i) => i.entries ?? {});
    p.catch(() => indexes.delete(repo));
    indexes.set(repo, p);
  }

  return p;
}

const needsServer = (what: string) => new Error(`${ what } needs the standalone Questions Generator server. In Rancher, add a ClusterRepo for it instead.`);

function repoName(repo: { repository?: string; repositoryUrl?: string }): string {
  if (!repo.repository) {
    throw needsServer('Downloading from a repository URL');
  }

  return repo.repository;
}

async function listRepositories(): Promise<RepositoryInfo[]> {
  const list = await getJson<SteveList<ClusterRepo>>(CLUSTER_REPOS);

  return list.data
    .map((r) => ({
      name:          r.metadata.name,
      url:           r.spec.url || r.spec.gitRepo || '',
      description:   r.metadata.annotations?.['field.cattle.io/description'],
      authenticated: true,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function listCharts(repo: { repository?: string; repositoryUrl?: string }): Promise<ChartSummary[]> {
  const entries = await index(repoName(repo));

  return Object.entries(entries)
    .map(([name, versions]) => ({
      name,
      versions:    versions.map((v) => v.version),
      appVersion:  versions[0]?.appVersion,
      description: versions[0]?.description,
      icon:        versions[0]?.icon,
      keywords:    versions[0]?.keywords,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function chartVersions(repo: { repository?: string; repositoryUrl?: string }, chart: string): Promise<string[]> {
  return ((await index(repoName(repo)))[chart] ?? []).map((v) => v.version);
}

async function load(ref: Exclude<ChartRef, { kind: 'upload' } | { kind: 'folder' }>) {
  if (ref.kind !== 'repo') {
    throw needsServer(ref.kind === 'git' ? 'Loading charts from Git' : 'Loading charts from a URL');
  }
  const repo = repoName(ref);
  let version = ref.version;

  if (!version) {
    version = ((await index(repo))[ref.chart] ?? [])[0]?.version;
    if (!version) {
      throw new Error(`Chart ${ ref.chart } was not found in ${ repo }.`);
    }
  }
  const url = `${ CLUSTER_REPOS }/${ encodeURIComponent(repo) }?link=chart&chartName=${ encodeURIComponent(ref.chart) }&version=${ encodeURIComponent(version) }`;
  let res: Response;

  try {
    res = await request(url, { headers: { Accept: 'application/gzip, application/octet-stream' } });
  } catch (e) {
    throw new Error(`Could not download ${ ref.chart } ${ version } from ${ repo }: ${ (e as Error).message }`);
  }

  return chartFromTgz(await res.arrayBuffer());
}

const charts: ChartSource = {
  listRepositories,
  listCharts,
  chartVersions,
  listGitCharts: () => Promise.reject(needsServer('Listing charts in a Git repository')),
  load,
};

// Blueprints in AI Factory --------------------------------------------------------

interface BlueprintObject {
  apiVersion: string;
  kind: string;
  metadata: { name: string; labels?: Record<string, string>; annotations?: Record<string, string> };
  spec: {
    displayName?: string;
    version?: string;
    description?: string;
    source?: string;
    components?: { chartName: string; chartVersion?: string; questions?: unknown }[];
  };
}

/** Annotations Kubernetes or Rancher add, which do not belong in a blueprint file. */
const SYSTEM_ANNOTATION = /^(kubectl\.kubernetes\.io\/|meta\.helm\.sh\/|field\.cattle\.io\/|objectset\.rio\.cattle\.io\/)/;

function asFile(b: BlueprintObject): string {
  const annotations = Object.fromEntries(Object.entries(b.metadata.annotations ?? {}).filter(([k]) => !SYSTEM_ANNOTATION.test(k)));
  const labels = Object.fromEntries(Object.entries(b.metadata.labels ?? {}).filter(([k]) => !k.startsWith('app.kubernetes.io/managed-by')));
  const metadata: Record<string, unknown> = { name: b.metadata.name };

  if (Object.keys(labels).length) {
    metadata.labels = labels;
  }
  if (Object.keys(annotations).length) {
    metadata.annotations = annotations;
  }

  return stringify({ apiVersion: b.apiVersion || 'ai-factory.suse.com/v1alpha1', kind: 'Blueprint', metadata, spec: b.spec }, { lineWidth: 0 });
}

const clusterBlueprints = {
  async list(): Promise<ClusterBlueprint[]> {
    const list = await getJson<SteveList<BlueprintObject>>(BLUEPRINTS);

    return list.data.map((b) => ({
      name:        b.metadata.name,
      displayName: b.spec.displayName || b.metadata.name,
      version:     b.spec.version ?? '',
      description: b.spec.description,
      source:      b.spec.source,
      charts:      (b.spec.components ?? []).map((c) => (c.chartVersion ? `${ c.chartName } ${ c.chartVersion }` : c.chartName)),
      questions:   (b.spec.components ?? []).filter((c) => c.questions).length,
    }));
  },
  async load(name: string): Promise<string> {
    return asFile(await getJson<BlueprintObject>(`${ BLUEPRINTS }/${ encodeURIComponent(name) }`));
  },
};

// Installing ---------------------------------------------------------------------------

const FAMILY_LABEL = 'ai-factory.suse.com/blueprint-name';

/** The Blueprint document in the YAML, ready for server-side apply. */
function blueprintOf(yaml: string): { obj: Record<string, unknown>; name: string; family?: string; repos: string[] } {
  for (const doc of parseAllDocuments(yaml) as ReturnType<typeof parseAllDocuments> & unknown[]) {
    const obj = doc.toJS() as BlueprintObject | null;

    if (obj?.kind === 'Blueprint' && String(obj.apiVersion).startsWith('ai-factory.suse.com/')) {
      const name = obj.metadata?.name;

      if (!name) {
        throw new Error('The Blueprint has no metadata.name.');
      }
      const { labels, annotations } = obj.metadata;
      const clean = { ...obj, metadata: { name, ...(labels ? { labels } : {}), ...(annotations ? { annotations } : {}) } } as Record<string, unknown>;

      delete clean.status;

      return { obj: clean, name, family: labels?.[FAMILY_LABEL], repos: [...new Set((obj.spec.components ?? []).map((c) => (c as { chartRepo?: string }).chartRepo).filter((r): r is string => !!r))] };
    }
  }
  throw new Error('No Blueprint (kind: Blueprint) in the YAML.');
}

function applyPath(name: string, dryRun: boolean) {
  const q = new URLSearchParams({ fieldManager: FIELD_MANAGER, force: 'true' });

  if (dryRun) {
    q.set('dryRun', 'All');
  }

  return `${ LOCAL_K8S }/apis/ai-factory.suse.com/v1alpha1/blueprints/${ encodeURIComponent(name) }?${ q }`;
}

const apply = (obj: Record<string, unknown>, name: string, dryRun: boolean) => request(applyPath(name, dryRun), {
  method:  'PATCH',
  headers: { 'Content-Type': 'application/apply-patch+yaml' },
  body:    JSON.stringify(obj),
});

const cluster: BlueprintTarget = {
  async status() {
    try {
      await getJson(`${ BLUEPRINTS }?limit=1`);

      return { available: true, where: "Rancher's local cluster" };
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) {
        return { available: false, reason: 'SUSE AI Factory is not installed in this Rancher' };
      }

      return { available: false, reason: (e as Error).message };
    }
  },

  async check(yaml: string): Promise<InstallCheck> {
    const { obj, name, family, repos } = blueprintOf(yaml);
    const out: InstallCheck = { exists: false, missingRepos: [], errors: [] };

    if (family) {
      try {
        const all = await getJson<SteveList<BlueprintObject>>(BLUEPRINTS);

        out.otherVersions = all.data
          .filter((b) => b.metadata.name !== name && b.metadata.labels?.[FAMILY_LABEL] === family)
          .map((b) => ({ name: b.metadata.name, version: b.spec.version ?? '' }));
      } catch {
        // Only a hint: installing works without it.
      }
    }

    try {
      const existing = await getJson<BlueprintObject>(`${ BLUEPRINTS }/${ encodeURIComponent(name) }`);

      out.exists = true;
      out.existingVersion = existing.spec.version;
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 404)) {
        out.errors.push(`Reading the existing Blueprint: ${ (e as Error).message }`);
      }
    }
    try {
      const have = new Set((await listRepositories()).map((r) => r.name));

      out.missingRepos = repos.filter((r) => !have.has(r)).sort();
    } catch (e) {
      out.errors.push(`Could not list ClusterRepos to check chartRepo names: ${ (e as Error).message }`);
    }
    try {
      await apply(obj, name, true);
    } catch (e) {
      out.errors.push((e as Error).message);
    }

    return out;
  },

  async apply(yaml: string) {
    const { obj, name } = blueprintOf(yaml);
    let created = true;

    try {
      await getJson(`${ BLUEPRINTS }/${ encodeURIComponent(name) }`);
      created = false;
    } catch {
      /* new */
    }
    await apply(obj, name, false);

    return { name, created };
  },

  link: () => '/dashboard/c/local/suseai/blueprints',
};

export function rancherPlatform(version?: string): Platform {
  return {
    kind:         'rancher',
    charts,
    version:      async() => version,
    chartSources: {
      url: false, repo: true, git: false, upload: false, folder: true
    },
    clusterBlueprints,
    cluster,
    header: false,
  };
}
