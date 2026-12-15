import { useEffect, useRef, useState, type RefObject } from "react";
import type { MarkdownEditorView } from "../features/editor/components/MarkdownEditor";
import { findOpenDocumentIdForWorkspaceFile } from "../features/workspace/documentIdentity";
import type { ViewMode } from "../features/editor/viewMode";
import { captureMemoryDocumentContext, snapshotMemoryEditor, type MemoryDocumentContext } from "../features/memory/documentContext";
import { focusMemorySource, isMemorySourceTargetCurrent, type MemorySourceNavigationTarget } from "../features/memory/sourceNavigation";
import type { DocumentSession } from "../features/workspace/useDocumentSession";
import { useEventCallback } from "../shared/hooks/useEventCallback";
import { useI18n } from "../shared/i18n/I18nProvider";
import type { AppSurface } from "./layout/ActivityRail";

type NavigationOptions = {
  session: Pick<DocumentSession,
    "activeDocumentRoot" | "activeFileId" | "activeRelativePath" | "documentRevisions" | "dirtyFileIds" |
    "currentWorkspaceRoot" | "workspaceRoot" | "openFileIds" | "documentWorkspaceRoots" |
    "documentRelativePaths" | "reloadDocumentFromDisk" | "selectFile" | "markdownContent">;
  editor: RefObject<MarkdownEditorView | null>;
  surface: AppSurface;
  setSurface: (surface: AppSurface) => void;
  viewMode: ViewMode;
  setViewMode: (mode: ViewMode) => void;
  onStatus: (message: string) => void;
};

/** Snapshot the editor before leaving it and consume a source location only in its owning view. */
export function useMemoryNavigation({ session, editor, surface, setSurface, viewMode, setViewMode, onStatus }: NavigationOptions) {
  const { t } = useI18n();
  const [context, setContext] = useState<MemoryDocumentContext | null>(null);
  const pending = useRef<MemorySourceNavigationTarget | null>(null);
  const { activeFileId, activeDocumentRoot, activeRelativePath, workspaceRoot, markdownContent,
    documentRevisions, dirtyFileIds } = session;

  const showContext = useEventCallback(() => {
    setContext(captureMemoryDocumentContext({
      fileId: activeFileId, workspaceRoot: activeDocumentRoot, relativePath: activeRelativePath,
      editorRevision: documentRevisions[activeFileId] ?? "", dirty: dirtyFileIds.has(activeFileId),
      editorSnapshot: snapshotMemoryEditor(editor.current),
    }));
    setSurface("context");
  });

  const openSource = useEventCallback(async (target: MemorySourceNavigationTarget) => {
    const current = () => isMemorySourceTargetCurrent(target, session.currentWorkspaceRoot());
    const stale = () => onStatus(t("context.knowledge.sourceNavigationStale"));
    if (!current()) return stale();
    const fileId = findOpenDocumentIdForWorkspaceFile(session.openFileIds, session.documentWorkspaceRoots,
      session.documentRelativePaths, workspaceRoot, target.relativePath);
    if (fileId && !dirtyFileIds.has(fileId)) {
      const result = await session.reloadDocumentFromDisk({
        fileId, workspaceRoot, relativePath: target.relativePath, revision: documentRevisions[fileId],
      });
      if (result.status !== "reloaded") return;
    }
    if (!current()) return stale();
    pending.current = target;
    if (viewMode === "preview") setViewMode("edit");
    setSurface("workspace");
    await session.selectFile(target.relativePath);
  });

  const focusPending = useEventCallback(() => {
    const target = pending.current;
    if (!target) return;
    if (!isMemorySourceTargetCurrent(target, workspaceRoot)) {
      pending.current = null;
      return;
    }
    if (!editor.current || target.relativePath !== activeRelativePath) return;
    pending.current = null;
    if (!focusMemorySource(editor.current, target)) onStatus(t("context.knowledge.sourceNavigationStale"));
  });
  const onEditorReady = useEventCallback((view: MarkdownEditorView | null) => {
    editor.current = view;
    focusPending();
  });

  useEffect(() => {
    if (surface === "workspace") focusPending();
    else if (pending.current && !isMemorySourceTargetCurrent(pending.current, workspaceRoot)) pending.current = null;
  }, [activeRelativePath, surface, markdownContent, workspaceRoot, focusPending]);

  return { context, openSource, showContext, onEditorReady };
}
