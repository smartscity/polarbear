import { TAURI_COMMANDS } from "../../shared/tauri/commandIds";
import { hasTauriErrorCode, invokeTauri } from "../../shared/tauri/invokeTauri";
import { translateCurrent } from "../../shared/i18n/translate";

export type RepositoryProvider = "github" | "gitlab";

export type RepositoryAccount = {
  provider: RepositoryProvider;
  accountId: string;
  login: string;
  avatarUrl?: string | null;
  baseUrl?: string | null;
  connectedAt: number;
};

export type RepositoryInfo = {
  provider: RepositoryProvider;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
};

export type RepositoryBinding = {
  workspaceRef: string;
  provider: RepositoryProvider;
  owner: string;
  repo: string;
  branch: string;
  remotePath: string;
  baseUrl?: string | null;
  lastSyncCommitSha?: string | null;
  lastSyncAt?: number | null;
  hasSynced?: boolean;
  manifest: Record<string, string>;
};

export type SyncMode = "sync" | "push" | "pull";
export type SyncChange = {
  path: string;
  action: "upload" | "download" | "deleteLocal" | "deleteRemote" | "conflict";
};

type PreviewRequest = {
  workspaceRef: string;
  dirty: boolean;
  mode: SyncMode;
  operationId: string;
};
type ApplyRequest = PreviewRequest & { planId: string };

export type ConflictCopy = { path: string; local: string | null; remote: string | null };

export type RepositorySyncStatus = {
  excludedPaths?: string[];
  conflictCopies?: ConflictCopy[];
  planId: string | null;
  changes: SyncChange[];
  account?: RepositoryAccount | null;
  binding?: RepositoryBinding | null;
  localChanges: number;
  remoteChanged: boolean;
  conflicts: string[];
};

export type RepositorySyncProgress = {
  workspaceRef: string;
  operationId: string | null;
  phase: string;
  message: string;
  current?: number | null;
  total?: number | null;
};

export async function connectRepositoryProvider(params: {
  provider: RepositoryProvider;
  token: string;
  baseUrl?: string;
}): Promise<RepositoryAccount> {
  try {
    return await invokeTauri<RepositoryAccount>(TAURI_COMMANDS.repositoryConnectProvider, {
      request: params
    });
  } catch (error) {
    throw localizedIdentityError(error);
  }
}

export async function disconnectRepositoryProvider(): Promise<void> {
  try {
    await invokeTauri(TAURI_COMMANDS.repositoryDisconnectProvider);
  } catch (error) {
    throw localizedIdentityError(error);
  }
}

export async function getRepositoryAccount(): Promise<RepositoryAccount | null> {
  try {
    return await invokeTauri<RepositoryAccount | null>(TAURI_COMMANDS.repositoryGetAccount);
  } catch (error) {
    throw localizedIdentityError(error);
  }
}

export function isRepositoryCleanupPending(error: unknown): boolean {
  return hasTauriErrorCode(error, "repository.secretDeletionFailed") ||
    (error instanceof Error && hasTauriErrorCode(error.cause, "repository.secretDeletionFailed"));
}

function localizedIdentityError(error: unknown): unknown {
  for (const key of ["repository.secretDeletionFailed", "repository.secretReadFailed", "repository.secretWriteFailed"] as const) {
    if (hasTauriErrorCode(error, key)) return new Error(translateCurrent(key), { cause: error });
  }
  return error;
}

export async function listRepositories(): Promise<RepositoryInfo[]> {
  return invokeTauri<RepositoryInfo[]>(TAURI_COMMANDS.repositoryListRepositories);
}

export async function linkWorkspaceToRepository(params: {
  workspaceRef: string;
  provider: RepositoryProvider;
  owner: string;
  repo: string;
  branch: string;
  remotePath: string;
  baseUrl?: string | null;
}): Promise<RepositoryBinding> {
  return invokeTauri<RepositoryBinding>(TAURI_COMMANDS.repositoryLinkWorkspace, {
    request: params
  });
}

export async function getWorkspaceRepositoryBinding(
  workspaceRef: string
): Promise<RepositoryBinding | null> {
  return invokeTauri<RepositoryBinding | null>(TAURI_COMMANDS.repositoryGetWorkspaceBinding, {
    workspaceRef
  });
}

/** Native expiry also releases the buffer if the window disappears during cleanup. */
export function discardSyncPreview(planId?: string | null) {
  if (planId) void invokeTauri(TAURI_COMMANDS.repositoryDiscardSyncPreview, { planId }).catch(() => undefined);
}

export async function getRepositorySyncStatus(params: PreviewRequest): Promise<RepositorySyncStatus> {
  return invokeTauri<RepositorySyncStatus>(TAURI_COMMANDS.repositoryGetSyncStatus, {
    request: params
  });
}

export async function pushWorkspace(params: ApplyRequest): Promise<RepositorySyncStatus> {
  return invokeTauri<RepositorySyncStatus>(TAURI_COMMANDS.repositoryPushWorkspace, {
    request: params
  });
}

export async function pullWorkspace(params: ApplyRequest): Promise<RepositorySyncStatus> {
  return invokeTauri<RepositorySyncStatus>(TAURI_COMMANDS.repositoryPullWorkspace, {
    request: params
  });
}

export async function syncWorkspaceNow(params: ApplyRequest): Promise<RepositorySyncStatus> {
  return invokeTauri<RepositorySyncStatus>(TAURI_COMMANDS.repositorySyncNow, {
    request: params
  });
}

export function repositoryProviderLabel(provider?: string | null): string {
  return provider === "gitlab" ? "GitLab" : "GitHub";
}
