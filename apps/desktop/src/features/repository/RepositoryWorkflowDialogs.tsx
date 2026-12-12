import type { OpenSyncCopy } from "./ConflictComparison";
import { ConnectRepositoryDialog, LinkRepositoryWorkspaceDialog, RepositoryOperationDialog, RepositorySyncStatusDialog } from "./RepositoryDialogs";
import type { useRepositoryWorkflow } from "./useRepositoryWorkflow";

export function RepositoryWorkflowDialogs({ workflow, onCopy }: { workflow: ReturnType<typeof useRepositoryWorkflow>; onCopy: OpenSyncCopy }) {
  const {
    repositoryDialog, repositoryError, isRepositoryBusy, closeDialog, connectRepository,
    repositoryAccount, repositoryBinding, repositories, linkWorkspaceRoot, linkCurrentWorkspace,
    review, runRepositorySyncAction, repositoryOperation,
  } = workflow;
  return <>
      {repositoryDialog === "connect" ? (
        <ConnectRepositoryDialog
          errorMessage={repositoryError}
          isBusy={isRepositoryBusy}
          onCancel={closeDialog}
          onConnect={(params) => void connectRepository(params)}
        />
      ) : null}
      {repositoryDialog === "link" && repositoryAccount ? (
        <LinkRepositoryWorkspaceDialog
          account={repositoryAccount}
          binding={repositoryBinding}
          errorMessage={repositoryError}
          isBusy={isRepositoryBusy}
          repositories={repositories}
          workspaceRoot={linkWorkspaceRoot}
          onCancel={closeDialog}
          onLink={(params) => void linkCurrentWorkspace(params)}
        />
      ) : null}
      {repositoryDialog === "status" && review ? (
        <RepositorySyncStatusDialog
          review={review}
          onCopy={(title, content) => { closeDialog(); onCopy(title, content); }}
          onClose={closeDialog}
          onCheck={() => void runRepositorySyncAction(review.mode)}
          onSync={() => void runRepositorySyncAction(review.mode, review)}
        />
      ) : null}
      {repositoryDialog === "operation" ? (
        <RepositoryOperationDialog
          isBusy={repositoryOperation.isBusy}
          message={repositoryOperation.message}
          title={repositoryOperation.title}
          onClose={closeDialog}
        />
      ) : null}
  </>;
}
