/**
 * What the app needs from where it runs. The standalone app talks to the Go
 * server (web/src/httpPlatform.ts); the Rancher extension talks to Rancher's
 * API with the signed-in user's permissions.
 */
import { inject, type InjectionKey } from 'vue';
import type { ChartSource, ClusterRepoInfo, RepositoryInfo } from '@rqg/core';

/** A blueprint found in a Git repository or catalog. */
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

/** Picking Kubernetes Secrets for repository credentials (standalone server only). */
export interface SecretAccess {
  list(): Promise<SecretList>;
  /** Use a Secret's credentials for a repository (null: stop). */
  use(repository: string, ref: SecretRef | null): Promise<RepositoryInfo>;
}

/** Where blueprints can be installed, and whether that is possible here. */
export interface ClusterStatus {
  available: boolean;
  /** Why installing is not possible. */
  reason?: string;
  /** The cluster, for display ("Rancher's local cluster", "kubeconfig context mort"). */
  where?: string;
}
export interface InstallCheck {
  /** A Blueprint with that name exists; installing updates it. */
  exists: boolean;
  existingVersion?: string;
  /** Other versions of the same blueprint (same blueprint-name label) on the cluster. */
  otherVersions?: { name: string; version: string }[];
  /** chartRepo names that are not ClusterRepos on the cluster. */
  missingRepos: string[];
  /** Problems the cluster reported (validation, permissions). */
  errors: string[];
}
export interface BlueprintTarget {
  status(): Promise<ClusterStatus>;
  /** A dry run: what installing this Blueprint YAML would do. */
  check(yaml: string): Promise<InstallCheck>;
  /** Create or update the Blueprint. Returns its name. */
  apply(yaml: string): Promise<{ name: string; created: boolean }>;
  /** Link to the Blueprint in the AI Factory UI, when known. */
  link?(name: string): string | undefined;
}

/** A blueprint in the cluster (extension). */
export interface ClusterBlueprint {
  name: string;
  displayName: string;
  version: string;
  description?: string;
  source?: string;
  charts: string[];
  questions: number;
}

export interface Platform {
  kind: 'standalone' | 'rancher';
  charts: ChartSource;
  /** Server version for the footer. */
  version?(): Promise<string | undefined>;
  /** Which ways of loading charts exist (the rest need the standalone server). */
  chartSources: { url: boolean; repo: boolean; git: boolean; upload: boolean; folder: boolean };
  /** Blueprints from Git repositories, catalogs and URLs (standalone server). */
  gitBlueprints?: {
    list(url: string, ref?: string): Promise<{ blueprints: GitBlueprint[]; clusterRepos: ClusterRepoInfo[] }>;
    load(src: { url: string } | { git: { url: string; ref?: string; path: string } }): Promise<string>;
  };
  /** Blueprints installed in the cluster (extension). */
  clusterBlueprints?: {
    list(): Promise<ClusterBlueprint[]>;
    /** The Blueprint as YAML. */
    load(name: string): Promise<string>;
  };
  secrets?: SecretAccess;
  cluster?: BlueprintTarget;
  /** Show the app's own header (logo, title); Rancher has its own. */
  header: boolean;
}

export const PLATFORM: InjectionKey<Platform> = Symbol('rqg-platform');

export function usePlatform(): Platform {
  const p = inject(PLATFORM);
  if (!p) throw new Error('No platform provided');
  return p;
}

/** Registry host of a repository URL. */
export const hostOf = (url: string) => url.replace(/^(oci|https?):\/\//, '').split('/')[0].toLowerCase();
