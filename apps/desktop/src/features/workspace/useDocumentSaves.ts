import { flushSync } from "react-dom";
import { useEventCallback } from "../../shared/hooks/useEventCallback";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { deriveDefaultMarkdownFileName, isUntitledDocument } from "./documentIdentity";
import { DRAFT_IMAGE_PREFIX } from "../editor/draftImages";
import { projectSavedBuffer } from "./documentTransitions";
import { prepareDraftImages, withoutDraftImagesForTitle } from "./saveDraftImages";
import { saveWorkspaceDocuments } from "./saveWorkspaceDocuments";
import { chooseMarkdownSavePath, saveMarkdownFile, writeMarkdownFile, type MarkdownSaveResult } from "./tauriWorkspaceAdapter";
import type { DocumentBuffers } from "./useDocumentBuffers";
import type { DocumentChanges } from "./useDocumentChanges";
import type { DocumentOperations } from "./useDocumentOperations";
import type { WorkspaceTree } from "./useWorkspaceTree";
import { findWorkspaceItem } from "./workspaceModel";
import { ensureMarkdownFilePath, fileNameOf, parentPathOf } from "./workspacePaths";

const unchangedMarkdown = (markdown: string) => markdown;

/** Save and Save As share one snapshot, draft cleanup and acknowledgement protocol. */
export function useDocumentSaves(
  buffers: DocumentBuffers, tree: WorkspaceTree, operations: DocumentOperations,
  changes: DocumentChanges, forgetTab: (id: string) => Promise<void>,
) {
  const { t } = useI18n();
  const { status } = operations;
  const { activeFileId, documentRevisions, dirtyDocumentIdsForWorkspace } = buffers.view;
  const { workspaceItems, selectTreeItem } = tree.view;

  const performSave = async (id: string, saveAs: boolean) => {
    const isCurrent = buffers.reads.captureIdentity(id);
    const content = buffers.getContent(id);
    if (!isCurrent || content === undefined) return null;
    let workspaceRoot = buffers.rootOf(id);
    let relativePath = buffers.pathOf(id);
    let filePath: string | undefined;
    if (saveAs) {
      const name = findWorkspaceItem(workspaceItems, relativePath)?.name ?? buffers.documentTitles[id] ?? fileNameOf(relativePath);
      const path = await chooseMarkdownSavePath(
        deriveDefaultMarkdownFileName(withoutDraftImagesForTitle(content), name, t("top.untitled")),
      );
      if (!path) {
        status(t("status.saveCancelled"));
        return null;
      }
      if (!isCurrent()) return null;
      filePath = ensureMarkdownFilePath(path);
      workspaceRoot = parentPathOf(filePath);
      relativePath = fileNameOf(filePath);
    } else if (!workspaceRoot) {
      status(t("status.openWorkspaceBeforeSave"));
      return null;
    }

    const materialize = content.includes(DRAFT_IMAGE_PREFIX)
      ? await prepareDraftImages(content, workspaceRoot, relativePath) : unchangedMarkdown;
    if (!isCurrent()) return null;
    const savedContent = materialize(content);
    let saved: MarkdownSaveResult;
    if (filePath !== undefined) {
      saved = await writeMarkdownFile({ filePath, markdownContent: savedContent });
    } else {
      try {
        saved = await saveMarkdownFile({
          workspaceRoot, relativePath, markdownContent: savedContent, expectedRevision: documentRevisions[id],
        });
      } catch (error) {
        if (isCurrent()) changes.reportDocumentSaveError(error, { fileId: id, relativePath, workspaceRoot });
        return null;
      }
    }

    // A user can edit during both the native write and the journal transaction.
    if (isCurrent() && buffers.getContent(id) === content) await forgetTab(id);
    if (!isCurrent()) return null;
    const current = buffers.getContent(id);
    if (current === undefined) return null;
    const projection = projectSavedBuffer(savedContent, current, materialize);
    const savedId = flushSync(() => {
      if (saveAs) {
        if (buffers.currentActive() === id) tree.activate(workspaceRoot);
        selectTreeItem(selected => selected === id ? relativePath : selected);
      }
      return buffers.acceptSave(id, saved.revision, projection, saveAs ? { workspaceRoot, relativePath } : undefined);
    });
    const message = t(projection.dirty ? "status.savedEarlierVersion" : "status.savedPath", { path: relativePath });
    status(!saveAs && saved.warning ? message + " " + t("status.savedSyncQueueUnavailable") : message);
    if (!saveAs) return projection.dirty ? null : savedId;

    const isSavedDocument = buffers.reads.captureIdentity(savedId);
    try {
      await tree.refresh(workspaceRoot);
    } catch {
      status(t("status.savedTreeRefreshFailed", { path: relativePath }));
    }
    return isSavedDocument?.() && buffers.getContent(savedId) === savedContent ? savedId : null;
  };

  const saveTab = useEventCallback(async (fileId: string, saveAs: boolean = false): Promise<string | null> => {
    const finish = operations.beginSave(fileId);
    if (!finish) return null;
    try {
      return await performSave(fileId, saveAs || isUntitledDocument(fileId));
    } catch (error) {
      changes.reportDocumentSaveError(error, {
        fileId, relativePath: buffers.pathOf(fileId), workspaceRoot: buffers.rootOf(fileId),
      });
      return null;
    } finally {
      finish();
    }
  });

  const saveActive = async (saveAs: boolean) => {
    if (!activeFileId) {
      status(t("status.selectDocumentBeforeSave"));
      return false;
    }
    return (await saveTab(activeFileId, saveAs)) !== null;
  };

  const saveDeletedExternalDocumentAs = async () => {
    const change = changes.commands.externalDocumentChange;
    if (change?.reason === "deleted" && await saveTab(change.fileId, true)) {
      changes.setExternalDocumentChange(current => current === change ? null : current);
    }
  };

  const saveDirtyDocumentsForWorkspace = (targetWorkspaceRoot: string) =>
    saveWorkspaceDocuments({
      getDirtyDocumentIds: () => dirtyDocumentIdsForWorkspace(targetWorkspaceRoot),
      getContent: buffers.getContent,
      saveDocument: async (fileId) => Boolean(await saveTab(fileId)),
    });

  return {
    saveTab, saveActiveFile: () => saveActive(false), saveActiveFileAs: () => saveActive(true),
    saveDeletedExternalDocumentAs, saveDirtyDocumentsForWorkspace,
  };
}
