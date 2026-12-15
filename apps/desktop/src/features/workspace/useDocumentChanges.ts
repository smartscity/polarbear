import { useCallback, useMemo, useState } from "react";
import { useEventCallback } from "../../shared/hooks/useEventCallback";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { isUntitledDocument } from "./documentIdentity";
import type { DocumentReloadResult } from "./documentReadRequests";
import { listWorkspaceFiles, loadMarkdownFile } from "./tauriWorkspaceAdapter";
import type { DocumentBuffers } from "./useDocumentBuffers";
import type { DocumentOperations } from "./useDocumentOperations";
import { useWorkspaceDocumentRevision, type WorkspaceDocumentRevisionTarget } from "./useWorkspaceDocumentRevision";
import type { WorkspaceTree } from "./useWorkspaceTree";
import { findWorkspaceItem, type WorkspaceItem } from "./workspaceModel";
import { workspaceDocumentSaveConflict, workspaceSaveFailureKey } from "./workspaceSaveError";

export type DocumentChanges = ReturnType<typeof useDocumentChanges>;
type ExternalDocumentChange = WorkspaceDocumentRevisionTarget & {
  reason: "changed" | "deleted";
};

type ExternalDocumentReference = Pick<
  WorkspaceDocumentRevisionTarget,
  "fileId" | "relativePath" | "workspaceRoot"
>;

/** Observe disk changes and reconcile reloads with local edits and outstanding read permissions. */
export function useDocumentChanges(
  buffers: DocumentBuffers, tree: WorkspaceTree, operations: DocumentOperations, onReload: () => void,
) {
  const { t } = useI18n();
  const { status: setStatusMessage, paths: pathMutations } = operations;
  const { reads: documentReads } = buffers;
  const { activeFileId, activeRelativePath, activeDocumentRoot, activeEditor, documentRevisions, openFileIds } = buffers.view;
  const [externalDocumentChange, setExternalDocumentChange] = useState<ExternalDocumentChange | null>(null);

  const reloadDocumentFromDisk = useEventCallback(
    async (target: WorkspaceDocumentRevisionTarget, discardAcceptedSnapshot = false): Promise<DocumentReloadResult> => {
      const { fileId, relativePath, workspaceRoot } = target;
      if (pathMutations.affects(workspaceRoot)) return { status: "superseded" };
      const request = documentReads.begin(fileId, {
        ...target, revision: discardAcceptedSnapshot ? undefined : target.revision,
      });
      if (!request) return { status: "superseded" };

      const hasConflict = () => !discardAcceptedSnapshot && request.isSameDocument() && buffers.currentDirty().has(fileId);
      const conflict = (): DocumentReloadResult => {
        setExternalDocumentChange({ ...target, reason: "changed" });
        setStatusMessage(t("status.externalFileChanged", { path: relativePath }));
        return { status: "conflict" };
      };
      if (hasConflict()) return conflict();
      try {
        const reloaded = await loadMarkdownFile({ workspaceRoot, relativePath });
        if (!request.take()) return hasConflict() ? conflict() : { status: "superseded" };
        if (discardAcceptedSnapshot || request.snapshot.content !== reloaded.markdownContent) buffers.resetEditor(fileId);
        buffers.load(fileId, reloaded);
        onReload();
        if (discardAcceptedSnapshot) {
          buffers.markClean(fileId);
          setExternalDocumentChange(current => current?.fileId === fileId ? null : current);
        }
        setStatusMessage(t("status.externalFileReloaded", { path: relativePath }));
        return { status: "reloaded" };
      } catch (error) {
        if (!request.take()) return { status: "superseded" };
        setStatusMessage(error instanceof Error ? error.message : String(error));
        return { status: "failed", error };
      }
    },
  );

  const reloadExternalDocumentFromDisk = () => externalDocumentChange
    ? reloadDocumentFromDisk(externalDocumentChange, true)
    : Promise.resolve();

  const keepEditingExternalDocument = () => {
    if (externalDocumentChange) documentReads.invalidate(externalDocumentChange.fileId);
    setExternalDocumentChange(null);
  };

  const handleExternalDocumentMissing = useEventCallback((target: WorkspaceDocumentRevisionTarget) => {
    const { workspaceRoot, fileId, relativePath } = target;
    if (pathMutations.affects(workspaceRoot) || !openFileIds.includes(fileId)
      || buffers.pathOf(fileId) !== relativePath || buffers.rootOf(fileId) !== workspaceRoot) return;
    setExternalDocumentChange({ ...target, reason: "deleted" });
    setStatusMessage(t("status.externalFileDeleted", { path: relativePath }));
  });

  const reportDocumentSaveError = useCallback(
    (error: unknown, document: ExternalDocumentReference) => {
      const failureKey = workspaceSaveFailureKey(error);
      if (failureKey) {
        setStatusMessage(t(failureKey, { path: document.relativePath }));
        return;
      }
      const reason = workspaceDocumentSaveConflict(error);

      if (reason) {
        if (document.fileId === activeFileId) {
          setExternalDocumentChange({
            ...document,
            reason,
            revision: documentRevisions[document.fileId] ?? "",
          });
        }
        setStatusMessage(
          reason === "changed"
            ? t("status.externalFileChanged", { path: document.relativePath })
            : t("status.externalFileDeleted", { path: document.relativePath }),
        );
        return;
      }

      setStatusMessage(error instanceof Error ? error.message : String(error));
    },
    [activeFileId, documentRevisions, setStatusMessage, t],
  );

  const activeRevision = documentRevisions[activeFileId];
  const activeDocumentRevisionTarget = useMemo<WorkspaceDocumentRevisionTarget | null>(() => {
    if (isUntitledDocument(activeFileId) || !activeDocumentRoot || !activeRelativePath || !activeRevision) {
      return null;
    }
    return {
      fileId: activeFileId,
      relativePath: activeRelativePath,
      revision: activeRevision,
      workspaceRoot: activeDocumentRoot,
    };
  }, [activeFileId, activeDocumentRoot, activeRelativePath, activeRevision]);

  useWorkspaceDocumentRevision({
    document: activeDocumentRevisionTarget,
    identity: activeEditor,
    onChanged: reloadDocumentFromDisk,
    onMissing: handleExternalDocumentMissing,
  });

  const reloadOpenWorkspaceDocuments = useEventCallback(async (root: string, items: WorkspaceItem[]) => {
    const reloadable = openFileIds.filter(id => !isUntitledDocument(id)
      && buffers.rootOf(id) === root && findWorkspaceItem(items, buffers.pathOf(id)));
    const results = await Promise.all(reloadable.map(fileId => reloadDocumentFromDisk({
      fileId, workspaceRoot: root, relativePath: buffers.pathOf(fileId), revision: documentRevisions[fileId] ?? "",
    })));
    for (const result of results) if (result.status === "failed") throw result.error;
    return results.some(result => result.status === "conflict");
  });

  const reloadWorkspaceAfterDownload = async (root: string) => {
    const items = await listWorkspaceFiles(root);
    if (!tree.isCurrent(root)) return false;
    tree.project(root, () => items);
    return reloadOpenWorkspaceDocuments(root, items);
  };

  return {
    commands: {
      externalDocumentChange, reloadDocumentFromDisk, reloadExternalDocumentFromDisk,
      keepEditingExternalDocument, reloadWorkspaceAfterDownload,
    },
    reportDocumentSaveError, setExternalDocumentChange,
  };
}
