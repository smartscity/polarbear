import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { APP_EVENTS } from "../../shared/events/appEvents";
import { useEventCallback } from "../../shared/hooks/useEventCallback";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { randomId } from "../../shared/platform/randomId";
import { isUntitledDocument, parentFolderIdOf } from "./documentIdentity";
import { documentHistoryPath, recentDocumentStore } from "./recentDocuments";
import {
  chooseMarkdownFile, chooseWorkspaceFolder, listWorkspaceFiles, loadMarkdownFile,
  openMarkdownFile, takePendingOpenFiles, type MarkdownDocument,
} from "./tauriWorkspaceAdapter";
import type { DocumentBuffers } from "./useDocumentBuffers";
import type { DocumentOperations } from "./useDocumentOperations";
import type { WorkspaceTree } from "./useWorkspaceTree";
import { findWorkspaceItem } from "./workspaceModel";
import { findFirstFile } from "./workspacePaths";

export type SessionNavigation = ReturnType<typeof useDocumentNavigation>;

/** Only the latest navigation request may change the active workspace or focused document. */
export function useDocumentNavigation(
  buffers: DocumentBuffers, tree: WorkspaceTree, operations: DocumentOperations,
  onDocumentOpened: () => void, onSessionEmpty: () => void,
) {
  const { t } = useI18n();
  const { status: setStatusMessage, navigation, blocked } = operations;
  const { workspaceRoot, workspaceItems, selectTreeItem } = tree.view;
  const { documents, activeFileId, activeDocumentRoot, activeRelativePath } = buffers.view;
  const [untitledCounter, setUntitledCounter] = useState(1);
  const systemOpenQueueRef = useRef<Promise<void>>(Promise.resolve());

  const activeDocumentLoaded = documents[activeFileId] !== undefined;
  const recordRecentDocument = useEventCallback((path: string) => {
    try { recentDocumentStore().record(path); }
    catch { setStatusMessage(t("recent.storageFailed")); }
  });
  useEffect(() => {
    if (!activeDocumentRoot || !activeDocumentLoaded || isUntitledDocument(activeFileId)) return;
    recordRecentDocument(documentHistoryPath(activeDocumentRoot, activeRelativePath));
  }, [activeFileId, activeDocumentRoot, activeRelativePath, activeDocumentLoaded, recordRecentDocument]);

  const openDetachedDocument = (id: string, title: string, content: string) => {
    navigation.invalidate();
    buffers.openDraft(id, title, content);
    selectTreeItem("");
    onDocumentOpened();
  };
  const openDetachedCopy = (title: string, content: string) => {
    if (!operations.isClosing()) openDetachedDocument("untitled:copy-" + randomId(), title, content);
  };
  const createUntitledDocument = () => {
    if (operations.isClosing()) return;
    navigation.invalidate();
    const number = untitledCounter + 1;
    const title = t("top.untitled") + " " + number;
    setUntitledCounter(number);
    buffers.openDraft("untitled:" + number, title, "");
    setStatusMessage(t("status.createdPath", { path: title }));
  };

  const loadWorkspace = async (root: string): Promise<boolean> => {
    if (blocked()) return false;
    const isCurrent = navigation.begin();
    const hasUnsavedDocuments = () => {
      if (buffers.currentDirty().size === 0) return false;
      setStatusMessage(t("status.workspaceOpenUnsaved"));
      return true;
    };
    if (hasUnsavedDocuments()) return false;
    try {
      const items = await listWorkspaceFiles(root);
      if (!isCurrent()) return false;
      const first = findFirstFile(items);
      const document = first ? await loadMarkdownFile({ workspaceRoot: root, relativePath: first.id }) : null;
      if (!isCurrent() || hasUnsavedDocuments()) return false;
      tree.activate(root, items);
      buffers.replaceWorkspace(root, first && document ? { id: first.id, document } : null);
      selectTreeItem(first && document ? first.id : "");
      setStatusMessage(t("status.openedWorkspace", { path: root }));
      return true;
    } catch (error) {
      if (isCurrent()) setStatusMessage(error instanceof Error ? error.message : String(error));
      return false;
    }
  };

  const openWorkspace = async () => {
    try {
      const selectedFolder = await chooseWorkspaceFolder();

      if (!selectedFolder) {
        setStatusMessage(t("status.openWorkspaceCancelled"));
        return;
      }

      void loadWorkspace(selectedFolder);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : String(error));
    }
  };

  const activateTab = async (fileId: string) => {
    const isCurrent = navigation.begin();
    if (!fileId) return false;
    const root = buffers.rootOf(fileId);
    const path = buffers.pathOf(fileId);
    try {
      if (root && root !== workspaceRoot) {
        const items = tree.hasCachedTree(root) ? undefined : await listWorkspaceFiles(root);
        if (!isCurrent()) return false;
        tree.activate(root, items);
      }
      buffers.setActiveFileId(fileId);
      selectTreeItem(isUntitledDocument(fileId) ? "" : path);
      tree.revealFolder(parentFolderIdOf(path));

      if (!root || documents[fileId] !== undefined || isUntitledDocument(fileId)) return true;
      const document = await loadMarkdownFile({ workspaceRoot: root, relativePath: path });
      if (!isCurrent() || !buffers.currentOpen().includes(fileId)) return false;
      if (buffers.getContent(fileId) !== undefined) return true;
      buffers.load(fileId, document);
      setStatusMessage(t("status.loadedPath", { path }));
      return true;
    } catch (error) {
      if (isCurrent()) setStatusMessage(error instanceof Error ? error.message : String(error));
      return false;
    }
  };

  const activateAfterRemoval = (next: string) => {
    buffers.setActiveFileId(next);
    if (next) void activateTab(next);
    else onSessionEmpty();
  };

  const openCreatedDocument = useEventCallback((root: string, path: string, document: MarkdownDocument) => {
    if (buffers.findOpen(root, path)) return;
    buffers.openFile(buffers.allocateId(root, path), root, path, document);
    selectTreeItem(path);
    tree.revealFolder(parentFolderIdOf(path));
  });

  const selectFile = async (path: string) => {
    if (blocked()) return;
    const isCurrent = navigation.begin();
    const id = buffers.findOpen(workspaceRoot, path) ?? buffers.allocateId(workspaceRoot, path);
    try {
      const document = workspaceRoot && buffers.getContent(id) === undefined
        ? await loadMarkdownFile({ workspaceRoot, relativePath: path }) : undefined;
      if (!isCurrent()) return;
      buffers.openFile(id, workspaceRoot, path, document);
      selectTreeItem(findWorkspaceItem(workspaceItems, path) ? path : "");
      tree.revealFolder(parentFolderIdOf(path));
      setStatusMessage(t("status.loadedPath", { path }));
    } catch (error) {
      if (isCurrent()) setStatusMessage(error instanceof Error ? error.message : String(error));
    }
  };

  const openMarkdownPath = useEventCallback(async (filePath: string) => {
    const isCurrent = navigation.begin();
    try {
      const opened = await openMarkdownFile(filePath);
      if (!isCurrent()) return null;
      const { workspaceRoot: root, relativePath: path } = opened;
      if (operations.paths.affects(root)) { blocked(); return null; }
      const openedPath = documentHistoryPath(root, path);
      const samePathTab = buffers.currentOpen().find(id => !isUntitledDocument(id)
        && documentHistoryPath(buffers.rootOf(id), buffers.pathOf(id)) === openedPath);
      onDocumentOpened();
      if (samePathTab) {
        if (!await activateTab(samePathTab)) return false;
        recordRecentDocument(openedPath);
        return true;
      }
      tree.activate(root, opened.tree);
      const id = buffers.allocateId(root, path);
      buffers.openFile(id, root, path, opened);
      buffers.markClean(id);
      selectTreeItem(path);
      setStatusMessage(t("status.openedPath", { path }));
      return true;
    } catch (error) {
      if (!isCurrent()) return null;
      setStatusMessage(error instanceof Error ? error.message : String(error));
      return false;
    }
  });

  const openFile = async () => {
    try {
      const selectedFile = await chooseMarkdownFile();

      if (!selectedFile) {
        setStatusMessage(t("status.openFileCancelled"));
        return;
      }

      await openMarkdownPath(selectedFile);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : String(error));
    }
  };

  useEffect(() => {
    let disposed = false;
    let unlistenOpenFiles: UnlistenFn | null = null;

    const drainSystemOpenQueue = () => {
      systemOpenQueueRef.current = systemOpenQueueRef.current.then(async () => {
        const filePaths = await takePendingOpenFiles();
        for (const filePath of filePaths) {
          await openMarkdownPath(filePath);
        }
      }).catch((error: unknown) => {
        if (!disposed) {
          setStatusMessage(error instanceof Error ? error.message : String(error));
        }
      });
    };

    void listen(APP_EVENTS.openFilesRequested, drainSystemOpenQueue)
      .then((unlisten) => {
        if (disposed) {
          unlisten();
          return;
        }
        unlistenOpenFiles = unlisten;
        drainSystemOpenQueue();
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setStatusMessage(error instanceof Error ? error.message : String(error));
        }
      });

    return () => {
      disposed = true;
      unlistenOpenFiles?.();
    };
  }, [openMarkdownPath, setStatusMessage]);

  return {
    commands: { loadWorkspace, openWorkspace, openMarkdownPath, openFile, createUntitledDocument, selectFile, activateTab, openDetachedCopy },
    openDetachedDocument, openCreatedDocument, activateAfterRemoval,
  };
}
