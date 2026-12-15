import { useDocumentBuffers } from "./useDocumentBuffers";
import { useDocumentChanges } from "./useDocumentChanges";
import { useDocumentClosing } from "./useDocumentClosing";
import { useDocumentNavigation } from "./useDocumentNavigation";
import { useDocumentOperations, type SessionStatus } from "./useDocumentOperations";
import { useDocumentSaves } from "./useDocumentSaves";
import { useDraftRecovery } from "./useDraftRecovery";
import { useWorkspaceMutations } from "./useWorkspaceMutations";
import { useWorkspaceTree } from "./useWorkspaceTree";

type DocumentSessionOptions = {
  onStatus: SessionStatus;
  onDocumentOpened: () => void;
  onSessionEmpty: () => void;
  onReload: () => void;
};

export type DocumentSession = ReturnType<typeof useDocumentSession>;

/** Compose one window's document owners behind the existing editor and workspace API. */
export function useDocumentSession({ onStatus, onDocumentOpened, onSessionEmpty, onReload }: DocumentSessionOptions) {
  const operations = useDocumentOperations(onStatus);
  const tree = useWorkspaceTree(operations.paths);
  const buffers = useDocumentBuffers(tree.view.workspaceRoot, tree.view.workspaceItems, operations);
  const changes = useDocumentChanges(buffers, tree, operations, onReload);
  const navigation = useDocumentNavigation(buffers, tree, operations, onDocumentOpened, onSessionEmpty);
  const { documents, dirtyFileIds, documentRevisions, documentWorkspaceRoots, documentRelativePaths } = buffers.view;
  const draftRecovery = useDraftRecovery({
    documents, dirtyFileIds, documentRevisions, documentWorkspaceRoots, documentRelativePaths,
    workspaceRoot: tree.view.workspaceRoot, documentTitles: buffers.documentTitles,
    onStatus, onRestore: navigation.openDetachedDocument,
  });
  const saves = useDocumentSaves(buffers, tree, operations, changes, draftRecovery.forgetTab);
  const closing = useDocumentClosing(buffers, operations, {
    saveTab: saves.saveTab, drafts: draftRecovery, activateAfterRemoval: navigation.activateAfterRemoval,
    clearSelection: () => tree.view.selectTreeItem(""), setExternalDocumentChange: changes.setExternalDocumentChange,
  });
  const workspace = useWorkspaceMutations(buffers, tree, operations, navigation, changes.setExternalDocumentChange);

  return {
    ...tree.view, ...buffers.view, ...changes.commands, ...navigation.commands,
    ...saves, ...closing, ...workspace, draftRecovery,
  };
}
