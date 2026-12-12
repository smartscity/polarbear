import type { RepositoryBinding, RepositorySyncStatus, SyncMode } from "./repositoryApi";

export type SyncReview = {
  mode: SyncMode;
  status: RepositorySyncStatus;
  notice?: string;
};

/** The native plan also binds file digests and the frozen remote commit. */
export function sameDestination(a: RepositoryBinding | null | undefined, b: RepositoryBinding | null | undefined): boolean {
  return Boolean(a && b && a.workspaceRef === b.workspaceRef && a.provider === b.provider &&
    a.owner === b.owner && a.repo === b.repo && a.branch === b.branch &&
    a.remotePath === b.remotePath && (a.baseUrl ?? "") === (b.baseUrl ?? ""));
}

export function canApply(status: RepositorySyncStatus): boolean {
  return Boolean(status.binding && status.planId && !status.conflicts.length &&
    Array.isArray(status.changes) && status.changes.every(change => change.action !== "conflict"));
}
