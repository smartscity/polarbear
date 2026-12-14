import { randomId } from "../../shared/platform/randomId";
import { useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { useEventCallback } from "../../shared/hooks/useEventCallback";
import { errorMessage } from "../../shared/tauri/invokeTauri";
import { chooseWorkspaceFolder } from "../workspace/tauriWorkspaceAdapter";
import { useRepositoryIdentity } from "./useRepositoryIdentity";
import { useRepositorySyncProgress } from "./useRepositorySyncProgress";
import {
  connectRepositoryProvider, disconnectRepositoryProvider, discardSyncPreview, getRepositoryAccount,
  getRepositorySyncStatus, getWorkspaceRepositoryBinding, linkWorkspaceToRepository,
  listRepositories, pullWorkspace, pushWorkspace, repositoryProviderLabel,
  syncWorkspaceNow, isRepositoryCleanupPending,
  type RepositoryAccount, type RepositoryInfo, type RepositoryProvider, type RepositorySyncProgress, type SyncMode,
} from "./repositoryApi";
import { canApply, sameDestination, type SyncReview } from "./syncReview";

type SyncIntent =
  | { kind: "inspect" | "saveAndReview"; mode: SyncMode }
  | { kind: "approve"; review: SyncReview };

type RepositoryWorkflowOptions = {
  workspaceRoot: string;
  onStatus: Dispatch<SetStateAction<string>>;
  openWorkspace: (root: string) => Promise<boolean>;
  documents: {
    dirtyIds: (root: string) => string[];
    saveDirty: (root: string) => Promise<boolean>;
    reload: (root: string) => Promise<boolean>;
  };
};

/** Owns repository UI actions; document mutations remain with the workspace owner. */
export function useRepositoryWorkflow({
  workspaceRoot, onStatus: setStatusMessage, openWorkspace: loadWorkspace, documents,
}: RepositoryWorkflowOptions) {
  const { t } = useI18n();
  const dirtyDocumentIdsForWorkspace = documents.dirtyIds;
  const saveDirtyDocumentsForWorkspace = documents.saveDirty;
  const reloadWorkspaceAfterDownload = documents.reload;
  const [repositories, setRepositories] = useState<RepositoryInfo[]>([]);
  const [review, setReview] = useState<SyncReview | null>(null);
  const [repositoryDialog, setRepositoryDialog] = useState<
    "connect" | "link" | "status" | "operation" | null
  >(null);
  const [repositoryLinkWorkspaceRoot, setRepositoryLinkWorkspaceRoot] =
    useState("");
  const [repositoryError, setRepositoryError] = useState("");
  const [repositoryOperation, setRepositoryOperation] = useState<{
    title: string;
    message: string;
    isBusy: boolean;
    status: "idle" | "busy" | "success" | "error";
  }>({
    title: t("status.cloudSync"),
    message: "",
    isBusy: false,
    status: "idle",
  });
  const [isRepositoryBusy, setIsRepositoryBusy] = useState(false);
  const repositoryBusyRef = useRef(false);
  const statusScope = useMemo(() => ({ workspaceRoot, active: false }), [workspaceRoot]);
  const operationRef = useRef<string | null>(null);
  const pendingPlan = useRef<string | null>(null);
  const releasePlan = () => {
    discardSyncPreview(pendingPlan.current);
    pendingPlan.current = null;
  };
  useLayoutEffect(() => {
    statusScope.active = true;
    setRepositoryDialog((current) => current === "status" || current === "operation" ? null : current);
    setReview(null);
    setRepositoryOperation((current) => ({ ...current, message: "", isBusy: false, status: "idle" }));
    if (operationRef.current) {
      operationRef.current = null;
      repositoryBusyRef.current = false;
      setIsRepositoryBusy(false);
    }
    return () => { statusScope.active = false; releasePlan(); };
  }, [statusScope]);
  const { repositoryAccount, repositoryBinding, repositoryCleanupPending, markRepositoryCleanupPending, setRepositoryAccount, setRepositoryBinding } =
    useRepositoryIdentity(workspaceRoot, setStatusMessage);
  const handleRepositorySyncProgress = useEventCallback((payload: RepositorySyncProgress) => {
    if (payload.workspaceRef !== workspaceRoot || !payload.operationId || payload.operationId !== operationRef.current) return;
    const count =
      payload.current != null && payload.total != null && payload.total > 0
        ? ` (${payload.current}/${payload.total})`
        : "";
    setRepositoryOperation((current) => ({
      ...current,
      message: `${payload.message}${count} [${payload.phase}]`,
      isBusy: true,
      status: "busy",
    }));
  });
  const handleRepositoryProgressError = useEventCallback(() => {
    setStatusMessage(t("status.syncProgressUnavailable"));
  });
  useRepositorySyncProgress({
    busyRef: repositoryBusyRef,
    onProgress: handleRepositorySyncProgress,
    onError: handleRepositoryProgressError,
  });

  const repositoryErrorMessage = errorMessage;

  const isRepositoryAuthenticationError = (message: string): boolean =>
    /credentials are missing|connect (github|gitlab).*before|\b(401|403)\b/i.test(
      message,
    );

  const showRepositoryOperation = (
    title: string,
    message: string,
    isBusy: boolean,
  ) => {
    setRepositoryOperation({
      title,
      message,
      isBusy,
      status: isBusy ? "busy" : "error",
    });
    if (isBusy) {
      setRepositoryDialog((current) =>
        current === "operation" ? null : current,
      );
    } else {
      setRepositoryDialog("operation");
    }
  };

  const openLinkWorkspaceDialog = async (
    accountOverride?: RepositoryAccount,
    workspaceRootOverride?: string,
  ) => {
    let targetWorkspaceRoot = workspaceRootOverride || workspaceRoot;
    setRepositoryError("");

    if (!accountOverride && !repositoryAccount) {
      setRepositoryLinkWorkspaceRoot(targetWorkspaceRoot);
      setRepositoryDialog("connect");
      return;
    }

    if (!targetWorkspaceRoot) {
      const selectedFolder = await chooseWorkspaceFolder();
      if (!selectedFolder) {
        setStatusMessage(t("status.chooseWorkspaceBeforeCloud"));
        setRepositoryDialog(null);
        return;
      }

      const didOpenWorkspace = await loadWorkspace(selectedFolder);
      if (!didOpenWorkspace) {
        setRepositoryDialog(null);
        return;
      }
      targetWorkspaceRoot = selectedFolder;
    }

    setRepositories([]);
    setRepositoryLinkWorkspaceRoot(targetWorkspaceRoot);
    setRepositoryDialog("link");
    setIsRepositoryBusy(true);

    try {
      const [repositories, binding] = await Promise.all([
        listRepositories(),
        getWorkspaceRepositoryBinding(targetWorkspaceRoot),
      ]);
      setRepositories(repositories);
      setRepositoryBinding(binding);
      if (repositories.length === 0) {
        setRepositoryError(t("cloud.noVisibleRepositoriesMessage"));
      }
    } catch (error) {
      const message = repositoryErrorMessage(error);
      if (isRepositoryAuthenticationError(message)) {
        setRepositoryAccount(null);
        setRepositoryBinding(null);
        setRepositories([]);
        setRepositoryError(t("cloud.credentialsUnavailable"));
        setRepositoryDialog("connect");
      } else {
        setRepositoryError(message);
      }
      setStatusMessage(message);
    } finally {
      setIsRepositoryBusy(false);
    }
  };

  const connectRepository = async (params: {
    provider: RepositoryProvider;
    token: string;
    baseUrl?: string;
  }) => {
    setRepositoryError("");
    setIsRepositoryBusy(true);

    try {
      const account = await connectRepositoryProvider(params);
      setRepositoryAccount(account);
      setStatusMessage(t("cloud.connectedAsStatus", {
        account: account.login,
        provider: repositoryProviderLabel(account.provider),
      }));
      await openLinkWorkspaceDialog(account);
    } catch (error) {
      const message = repositoryErrorMessage(error);
      setRepositoryError(message);
      setRepositoryDialog("connect");
      setStatusMessage(message);
    } finally {
      setIsRepositoryBusy(false);
    }
  };

  const disconnectRepositoryAccount = async () => {
    setIsRepositoryBusy(true);

    try {
      await disconnectRepositoryProvider();
      setRepositoryAccount(null);
      setRepositoryBinding(null);
      setRepositoryLinkWorkspaceRoot("");
      setRepositoryError("");
      setRepositoryDialog(null);
      setStatusMessage(t("status.cloudDisconnected"));
    } catch (error) {
      if (isRepositoryCleanupPending(error)) markRepositoryCleanupPending();
      const message = repositoryErrorMessage(error);
      showRepositoryOperation(t("status.cloudSync"), message, false);
      setStatusMessage(message);
    } finally {
      setIsRepositoryBusy(false);
    }
  };

  const linkCurrentWorkspace = async (params: {
    provider: RepositoryProvider;
    owner: string;
    repo: string;
    branch: string;
    remotePath: string;
    baseUrl?: string | null;
  }) => {
    const syncWorkspaceRoot = repositoryLinkWorkspaceRoot || workspaceRoot;
    if (syncWorkspaceRoot !== workspaceRoot || !statusScope.active) {
      setRepositoryDialog(null);
      setStatusMessage(t("cloud.targetChanged"));
      return;
    }
    if (!syncWorkspaceRoot) {
      setStatusMessage(t("status.openWorkspaceBeforeCloud"));
      return;
    }

    setRepositoryError("");
    setIsRepositoryBusy(true);

    try {
      const binding = await linkWorkspaceToRepository({
        workspaceRef: syncWorkspaceRoot,
        ...params,
      });
      if (!statusScope.active) return;
      setRepositoryBinding(binding);
      setRepositoryLinkWorkspaceRoot("");
      setRepositoryDialog(null);
      setStatusMessage(t("status.cloudReady", { repository: binding.owner + "/" + binding.repo }));
      await refreshSyncStatus();
    } catch (error) {
      if (!statusScope.active) return;
      const message = repositoryErrorMessage(error);
      setRepositoryError(message);
      setRepositoryDialog("link");
      setStatusMessage(message);
    } finally {
      if (statusScope.active || !operationRef.current) setIsRepositoryBusy(false);
    }
  };

  const resolveRepositoryContext = async () => {
    const account = await getRepositoryAccount();
    if (!statusScope.active) return null;
    setRepositoryAccount(account);
    if (!account) {
      setRepositoryError("");
      setRepositoryDialog("connect");
      return null;
    }

    if (!workspaceRoot) {
      await openLinkWorkspaceDialog(account);
      return null;
    }

    const binding = await getWorkspaceRepositoryBinding(statusScope.workspaceRoot);
    if (!statusScope.active) return null;
    setRepositoryBinding(binding);
    if (!binding) {
      await openLinkWorkspaceDialog(account, workspaceRoot);
      return null;
    }

    return { account, binding, workspaceRoot };
  };

  // Inspection never saves documents. Only the displayed review can authorize a transfer.
  const runSync = async (intent: SyncIntent) => {
    if (!statusScope.active || repositoryBusyRef.current) return;
    const mode = intent.kind === "approve" ? intent.review.mode : intent.mode;
    const approved = intent.kind === "approve" ? intent.review : undefined;
    if (approved && (review !== approved || !canApply(approved.status) ||
      approved.status.binding?.workspaceRef !== workspaceRoot)) return;

    if (approved) pendingPlan.current = null;
    else releasePlan();
    const operationId = randomId();
    operationRef.current = operationId;
    const current = () => statusScope.active && operationRef.current === operationId;
    repositoryBusyRef.current = true;
    setIsRepositoryBusy(true);
    setReview(null);
    setRepositoryDialog(null);
    const action = mode === "push" ? "syncUploading" : mode === "pull" ? "syncDownloading" : "syncing";
    const title = t("status." + action + "Title");
    showRepositoryOperation(t("status.checkingCloudSyncTitle"), t("status.checkingCloudSyncMessage"), true);
    try {
      const context = await resolveRepositoryContext();
      if (!context || !current()) return;
      if (context.binding.workspaceRef !== workspaceRoot) throw new Error(t("cloud.targetChanged"));

      const preview = async (notice?: string) => {
        const dirty = dirtyDocumentIdsForWorkspace(workspaceRoot).length > 0;
        const status = await getRepositorySyncStatus({ workspaceRef: workspaceRoot, dirty, mode, operationId });
        if (!current()) return discardSyncPreview(status.planId);
        if (!sameDestination(context.binding, status.binding)) {
          discardSyncPreview(status.planId);
          throw new Error(t("cloud.targetChanged"));
        }
        pendingPlan.current = status.planId;
        setReview({ mode, status, notice: dirty ? t("status.syncPausedUnsaved") : notice });
        setRepositoryDialog("status");
      };

      if (!approved) {
        if (intent.kind === "saveAndReview" && !await saveDirtyDocumentsForWorkspace(workspaceRoot)) {
          if (current()) setStatusMessage((previous) => t("status.syncPausedUnsaved") + " " + previous);
          return;
        }
        if (current()) await preview();
        return;
      }

      const planId = approved.status.planId;
      if (!planId || !sameDestination(context.binding, approved.status.binding) ||
        dirtyDocumentIdsForWorkspace(workspaceRoot).length > 0) {
        await preview(t("cloud.targetChanged"));
        return;
      }
      showRepositoryOperation(title, t("status." + action + "Message"), true);
      const apply = mode === "pull" ? pullWorkspace : mode === "push" ? pushWorkspace : syncWorkspaceNow;
      const status = await apply({ workspaceRef: workspaceRoot, dirty: false, mode, operationId, planId })
        .catch(async (error: unknown) => {
          if (current() && repositoryErrorMessage(error) === "Sync preview changed. Review the latest changes before syncing.") {
            await preview(t("cloud.targetChanged"));
            return null;
          }
          throw error;
        });
      if (!current() || !status) return;
      if (!sameDestination(context.binding, status.binding)) throw new Error(t("cloud.targetChanged"));
      setRepositoryBinding(status.binding ?? null);
      const localConflict = mode !== "push" && !status.conflicts.length &&
        await reloadWorkspaceAfterDownload(workspaceRoot);
      if (!current()) return;
      const message = localConflict ? t("status.syncReloadPreserved")
        : status.conflicts.length ? t("status.syncConflicts", { count: status.conflicts.length })
        : status.remoteChanged ? t("status.syncPendingConfirmation")
        : t("status.operationCompleted", { operation: title });
      if (status.conflicts.length || status.remoteChanged) {
        setReview({ mode, status, notice: message });
        setRepositoryDialog("status");
      }
      setRepositoryOperation({ title, message, isBusy: false,
        status: localConflict || status.conflicts.length ? "error" : "success" });
      setStatusMessage(message);
    } catch (error) {
      if (!current()) return;
      const message = repositoryErrorMessage(error);
      showRepositoryOperation(t("cloud.statusTitle"), message, false);
      setStatusMessage(message);
    } finally {
      if (approved) discardSyncPreview(approved.status.planId);
      if (current()) {
        operationRef.current = null;
        repositoryBusyRef.current = false;
        setIsRepositoryBusy(false);
        setRepositoryOperation((operation) => operation.isBusy
          ? { ...operation, message: "", isBusy: false, status: "idle" }
          : operation);
      }
    }
  };

  const refreshSyncStatus = (mode: SyncMode = "sync") => runSync({ kind: "inspect", mode });
  const runRepositorySyncAction = (mode: SyncMode) => runSync({ kind: "saveAndReview", mode });
  const approveSync = (review: SyncReview) => runSync({ kind: "approve", review });

  const closeDialog = () => {
    releasePlan();
    setReview(null);
    setRepositoryLinkWorkspaceRoot("");
    setRepositoryError("");
    setRepositoryDialog(null);
  };

  return {
    repositoryAccount, repositoryBinding, repositoryCleanupPending, repositoryOperation,
    isRepositoryBusy, repositoryDialog, repositoryError, review, repositories,
    linkWorkspaceRoot: repositoryLinkWorkspaceRoot || workspaceRoot,
    openConnectDialog: () => { setRepositoryError(""); setRepositoryDialog("connect"); },
    closeDialog, connectRepository, disconnectRepositoryAccount, linkCurrentWorkspace,
    openLinkWorkspaceDialog, refreshSyncStatus, runRepositorySyncAction, approveSync,
  };
}
