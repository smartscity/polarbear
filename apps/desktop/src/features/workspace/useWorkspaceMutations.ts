import { ask } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { useEventCallback } from "../../shared/hooks/useEventCallback";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { parentFolderIdOf } from "./documentIdentity";
import type { CreateItemType } from "./components/CreateItemDialog";
import { recentDocumentStore } from "./recentDocuments";
import {
  chooseWorkspaceFolder, createMarkdownFile, createWorkspaceDirectory, deleteWorkspaceEntry,
  duplicateWorkspaceEntry, loadMarkdownFile, moveEntry, renameEntry,
} from "./tauriWorkspaceAdapter";
import type { DocumentBuffers } from "./useDocumentBuffers";
import type { DocumentChanges } from "./useDocumentChanges";
import type { SessionNavigation } from "./useDocumentNavigation";
import type { DocumentOperations } from "./useDocumentOperations";
import type { WorkspaceTree } from "./useWorkspaceTree";
import { containsWorkspacePath, planDeletedDocuments, projectWorkspaceEntry, removeWorkspaceEntry } from "./workspaceEntryCompletion";
import { findWorkspaceItem, type WorkspaceItem } from "./workspaceModel";
import { remapWorkspaceTree } from "./workspacePathMutations";
import { fileNameOf, joinWorkspacePath, normalizeMarkdownFileName, normalizeWorkspacePath, remapPath } from "./workspacePaths";

/** Project each native acknowledgement into its owning workspace before attempting a directory refresh. */
export function useWorkspaceMutations(
  buffers: DocumentBuffers, tree: WorkspaceTree, operations: DocumentOperations,
  navigation: SessionNavigation, setExternalDocumentChange: DocumentChanges["setExternalDocumentChange"],
) {
  const { t } = useI18n();
  const { workspaceRoot, workspaceItems, selectedTreeItemId, selectTreeItem } = tree.view;
  const { revealFolder } = tree;
  const { status: setStatusMessage, paths: pathMutations, navigation: documentNavigation } = operations;
  const { openCreatedDocument, activateAfterRemoval, commands: { loadWorkspace } } = navigation;
  const [createItemType, setCreateItemType] = useState<CreateItemType | null>(null);
  const [createParentPath, setCreateParentPath] = useState<string | null>(null);
  const [renameItemId, setRenameItemId] = useState<string | null>(null);
  const cancelCreate = () => { setCreateItemType(null); setCreateParentPath(null); };

  const refreshMutatedTree = async (root: string, moved = false): Promise<boolean> => {
    try {
      await tree.refresh(root);
      return true;
    } catch {
      if (tree.isCurrent(root)) setStatusMessage(t(moved ? "status.workspaceRefreshAfterMoveFailed" : "status.workspaceRefreshAfterMutationFailed"));
      return false;
    }
  };

  const createWorkspaceItem = async (type: CreateItemType, name: string) => {
    const root = workspaceRoot;
    const path = joinWorkspacePath(createParentPath, type === "file" ? normalizeMarkdownFileName(name) : normalizeWorkspacePath(name));
    if (!path || !root) {
      setStatusMessage(t(!path ? "status.nameRequired" : "status.openWorkspaceBeforeCreate", { item: t(type === "file" ? "common.file" : "common.folder") }));
      return;
    }
    const isCurrent = documentNavigation.begin();
    try {
      await (type === "file" ? createMarkdownFile : createWorkspaceDirectory)({ workspaceRoot: root, relativePath: path });
    } catch (error) {
      if (isCurrent()) setStatusMessage(error instanceof Error ? error.message : String(error));
      return;
    }
    tree.project(root, (items) => projectWorkspaceEntry(items, { id: path, name: fileNameOf(path), type }));
    let opened = true;
    if (isCurrent() && tree.isCurrent(root)) {
      if (type === "file") {
        try {
          const document = await loadMarkdownFile({ workspaceRoot: root, relativePath: path });
          if (isCurrent() && tree.isCurrent(root)) openCreatedDocument(root, path, document);
        } catch { opened = false; }
      } else {
        selectTreeItem(path);
        revealFolder(parentFolderIdOf(path));
      }
    }
    const refreshed = await refreshMutatedTree(root);
    if (isCurrent() && tree.isCurrent(root)) {
      if (!opened) setStatusMessage(t("status.createdButOpenFailed", { path }));
      else if (refreshed) setStatusMessage(t(type === "file" ? "status.createdPath" : "status.createdFolder", { path }));
    }
  };

  const openCreateDialog = async (
    itemType: CreateItemType,
    parentPath?: string,
  ) => {
    if (!workspaceRoot) {
      setStatusMessage(t("status.chooseWorkspaceFirst"));

      try {
        const selectedFolder = await chooseWorkspaceFolder();

        if (!selectedFolder) {
          setStatusMessage(t("status.createCancelledNoWorkspace"));
          return;
        }

        const didOpenWorkspace = await loadWorkspace(selectedFolder);
        if (!didOpenWorkspace) {
          return;
        }
      } catch (error) {
        setStatusMessage(
          error instanceof Error ? error.message : String(error),
        );
        return;
      }
    }

    setCreateParentPath(parentPath ?? null);
    setCreateItemType(itemType);
  };

  const createDefaultName =
    createItemType === "file" ? "example.md" : "New Folder";

  const confirmCreateItem = async (name: string) => {
    if (operations.blocked()) return;
    const release = pathMutations.begin(workspaceRoot);
    if (!release) return;
    try {
      const itemType = createItemType;

      cancelCreate();

      if (itemType) await createWorkspaceItem(itemType, name);
    } finally { release(); }
  };

  const startRename = (targetPath?: string) => {
    const targetId = targetPath ?? (selectedTreeItemId || buffers.view.activeFileId);
    const targetItem = findWorkspaceItem(workspaceItems, targetId);

    if (!targetItem) {
      setStatusMessage(t("status.selectBeforeRename"));
      return;
    }

    if (buffers.hasDirtyPath(workspaceRoot, targetItem.id)) {
      setStatusMessage(t("status.saveBeforeRename"));
      return;
    }

    setRenameItemId(targetItem.id);
  };

  const applyDeletedEntry = useEventCallback((root: string, path: string) => {
    const { documentWorkspaceRoots, documentRelativePaths, documentRevisions } = buffers.view;
    const activeId = buffers.currentActive();
    const { closed, retained } = planDeletedDocuments({
      root, path, currentRoot: tree.view.currentWorkspaceRoot(), openIds: buffers.currentOpen(),
      dirtyIds: buffers.currentDirty(), roots: documentWorkspaceRoots, paths: documentRelativePaths,
    });
    const remaining = buffers.remove(closed);
    const recoveryId = retained.includes(activeId) ? activeId : retained[0];
    setExternalDocumentChange(current => recoveryId ? {
      fileId: recoveryId, workspaceRoot: root, relativePath: buffers.pathOf(recoveryId),
      revision: documentRevisions[recoveryId] ?? "", reason: "deleted",
    } : current && closed.has(current.fileId) ? null : current);
    tree.project(root, items => removeWorkspaceEntry(items, path));
    if (tree.isCurrent(root)) {
      selectTreeItem(selected => containsWorkspacePath(path, selected) ? "" : selected);
    }
    if (closed.has(activeId)) activateAfterRemoval(remaining.at(-1) ?? "");
    return retained.length > 0;
  });

  const deleteWorkspaceItem = async (targetPath?: string) => {
    if (operations.blocked()) return;
    const targetId = targetPath ?? (selectedTreeItemId || buffers.view.activeFileId);
    const targetItem = findWorkspaceItem(workspaceItems, targetId);
    if (!workspaceRoot || !targetItem) {
      setStatusMessage(t("status.selectBeforeDelete"));
      return;
    }
    if (buffers.hasDirtyPath(workspaceRoot, targetItem.id)) {
      setStatusMessage(t("status.saveBeforeDelete"));
      return;
    }

    const confirmed = await ask(
      t("dialog.deleteWorkspaceMessage", { name: targetItem.name }),
      { kind: "warning", title: t("dialog.deleteWorkspaceTitle") },
    );
    if (!confirmed) {
      return;
    }

    if (operations.blocked()) return;
    if (buffers.hasDirtyPath(workspaceRoot, targetItem.id)) { setStatusMessage(t("status.saveBeforeDelete")); return; }
    if (operations.isSaving()) { setStatusMessage(t("status.workspaceOperationBusy")); return; }
    const release = pathMutations.begin(workspaceRoot);
    if (!release) return;
    documentNavigation.invalidate();
    for (const id of buffers.currentOpen()) buffers.reads.invalidate(id);

    try {
      const result = await deleteWorkspaceEntry({
        workspaceRoot,
        relativePath: targetItem.id,
      });
      const retainedEdits = applyDeletedEntry(workspaceRoot, targetItem.id);
      const refreshed = await refreshMutatedTree(workspaceRoot);
      if (tree.isCurrent(workspaceRoot)) {
        if (retainedEdits) setStatusMessage(t("status.deletedEditsRetained", { path: targetItem.id }));
        else if (refreshed) setStatusMessage(t("status.deletedNeedsSync", { path: targetItem.id }));
        if (result.warning) setStatusMessage((message) => `${message} ${t("status.mutationSyncQueueUnavailable")}`);
      }
    } catch (error) {
      if (tree.isCurrent(workspaceRoot)) setStatusMessage(error instanceof Error ? error.message : String(error));
    } finally { release(); }
  };

  const duplicateWorkspaceItem = async (targetPath?: string) => {
    if (operations.blocked()) return;
    const targetId = targetPath ?? (selectedTreeItemId || buffers.view.activeFileId);
    const targetItem = findWorkspaceItem(workspaceItems, targetId);
    if (!workspaceRoot || !targetItem) {
      setStatusMessage(t("status.selectBeforeDuplicate"));
      return;
    }
    const release = pathMutations.begin(workspaceRoot);
    if (!release) return;
    const isCurrent = documentNavigation.begin();
    try {
      const result = await duplicateWorkspaceEntry({
        workspaceRoot,
        relativePath: targetItem.id,
      });
      const copy = (item: WorkspaceItem): WorkspaceItem => ({ ...item,
        id: remapPath(item.id, targetItem.id, result.newRelativePath),
        name: item.id === targetItem.id ? fileNameOf(result.newRelativePath) : item.name,
        children: item.children?.map(copy) });
      tree.project(workspaceRoot, (items) => projectWorkspaceEntry(items, copy(targetItem)));
      if (isCurrent() && tree.isCurrent(workspaceRoot)) {
        selectTreeItem(result.newRelativePath);
        revealFolder(parentFolderIdOf(result.newRelativePath));
      }
      const refreshed = await refreshMutatedTree(workspaceRoot);
      if (refreshed && isCurrent() && tree.isCurrent(workspaceRoot)) {
        setStatusMessage(t("status.duplicatedPath", { path: result.newRelativePath }));
      }
      if (result.warning && tree.isCurrent(workspaceRoot)) {
        setStatusMessage((message) => `${message} ${t("status.mutationSyncQueueUnavailable")}`);
      }
    } catch (error) {
      if (isCurrent()) setStatusMessage(error instanceof Error ? error.message : String(error));
    } finally { release(); }
  };

  const applyPathMutation = useEventCallback((root: string, from: string, to: string) => {
    // IDs own buffers/history; only filesystem metadata follows the native rename.
    buffers.remap(root, from, to);
    tree.project(root, items => remapWorkspaceTree(items, from, to));
    setExternalDocumentChange(current => current?.workspaceRoot === root
      ? { ...current, relativePath: remapPath(current.relativePath, from, to) } : current);
    if (tree.isCurrent(root)) {
      selectTreeItem(path => remapPath(path, from, to));
      setRenameItemId(null);
      revealFolder(parentFolderIdOf(to));
    }
    try { recentDocumentStore().remap(root, from, to); }
    catch { setStatusMessage(t("recent.storageFailed")); }
  });

  const runPathMutation = async (
    sourcePath: string, kind: "rename" | "move",
    execute: (root: string) => Promise<{ oldRelativePath: string; newRelativePath: string }>,
  ) => {
    const root = workspaceRoot;
    if (!root) { setStatusMessage(t("status.openWorkspaceBeforeMove")); return; }
    if (buffers.hasDirtyPath(root, sourcePath)) {
      setStatusMessage(t(kind === "rename" ? "status.saveBeforeRename" : "status.saveBeforeMove")); return;
    }
    if (operations.isSaving() || pathMutations.isBusy()) {
      setStatusMessage(t("status.workspaceOperationBusy")); return;
    }
    const release = pathMutations.begin(root);
    if (!release) return;
    documentNavigation.invalidate();
    for (const id of buffers.view.openFileIds) buffers.reads.invalidate(id);
    try {
      const response = await execute(root);
      applyPathMutation(root, response.oldRelativePath, response.newRelativePath);
      if (await refreshMutatedTree(root, true) && tree.isCurrent(root)) {
        setStatusMessage(t(kind === "rename" ? "status.renamedPath" : "status.movedPath", {
          from: response.oldRelativePath, to: response.newRelativePath,
        }));
      }
    } catch (error) {
      if (tree.isCurrent(root)) setStatusMessage(error instanceof Error ? error.message : String(error));
    } finally { release(); }
  };

  const confirmRename = (item: WorkspaceItem, nextName: string) => runPathMutation(item.id, "rename",
    (root) => renameEntry({ workspaceRoot: root, sourceRelativePath: item.id, newName: nextName }));

  const moveWorkspaceEntry = (sourcePath: string, targetParentPath: string | null) => runPathMutation(sourcePath, "move",
    (root) => moveEntry({ workspaceRoot: root, sourceRelativePath: sourcePath, targetParentRelativePath: targetParentPath }));


  return {
    createItemType, createDefaultName, renameItemId, openCreateDialog, confirmCreateItem, cancelCreate,
    startRename, confirmRename, cancelRename: () => setRenameItemId(null),
    deleteWorkspaceItem, duplicateWorkspaceItem, moveWorkspaceEntry,
  };
}
