import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useEventCallback } from "../../shared/hooks/useEventCallback";
import { useI18n } from "../../shared/i18n/I18nProvider";
import {
  displayNameForDocumentId, documentRelativePathForId, documentWorkspaceRootForId,
  findOpenDocumentIdForWorkspaceFile, isUntitledDocument, makeWorkspaceDocumentId,
} from "./documentIdentity";
import { releaseDraftImages, retainDraftImages, transferDraftImages } from "../editor/draftImages";
import { DocumentReadRequests, type DocumentReadSnapshot } from "./documentReadRequests";
import type { projectSavedBuffer } from "./documentTransitions";
import type { MarkdownDocument } from "./tauriWorkspaceAdapter";
import type { DocumentOperations } from "./useDocumentOperations";
import { useEditorTabs } from "./useEditorTabs";
import { useImmediateSessionState } from "./useImmediateSessionState";
import { containsWorkspacePath, omitDocumentIds } from "./workspaceEntryCompletion";
import { findWorkspaceItem, type WorkspaceDocumentMap, type WorkspaceItem } from "./workspaceModel";
import { remapWorkspaceDocumentPaths } from "./workspacePathMutations";

type Location = { workspaceRoot: string; relativePath: string };
export type DocumentBuffers = ReturnType<typeof useDocumentBuffers>;
const initialId = "untitled:1";

/** The only writer of document buffers, revisions, dirty flags and editor identities. */
export function useDocumentBuffers(workspaceRoot: string, workspaceItems: WorkspaceItem[], operations: DocumentOperations) {
  const { t } = useI18n();
  const [documentReads] = useState(() => new DocumentReadRequests());
  const [documents, setDocuments, documentsRef] = useImmediateSessionState<WorkspaceDocumentMap>({ [initialId]: "" });
  const [activeFileId, setActiveFileId, activeFileIdRef] = useImmediateSessionState(initialId);
  const [dirtyFileIds, setDirtyFileIds, dirtyFileIdsRef] = useImmediateSessionState<Set<string>>(new Set());
  const [documentRevisions, setDocumentRevisions] = useState<Record<string, string>>({});
  const [documentWorkspaceRoots, setDocumentWorkspaceRoots, rootsRef] = useImmediateSessionState<Record<string, string>>({});
  const [documentRelativePaths, setDocumentRelativePaths, pathsRef] = useImmediateSessionState<Record<string, string>>({});
  const [documentTitles, setDocumentTitles] = useState<Record<string, string>>(
    () => ({ [initialId]: t("top.untitled") }),
  );
  const { openFileIds, setOpenFileIds, openFileIdsRef, histories, historiesRef, resetEditor, transferEditor } =
    useEditorTabs(initialId);
  const activeEditor = histories.get(activeFileId);
  const previousOpenFileIds = useRef(openFileIds);
  useLayoutEffect(() => {
    for (const id of previousOpenFileIds.current) {
      if (!openFileIds.includes(id)) releaseDraftImages(id);
    }
    previousOpenFileIds.current = openFileIds;
  }, [openFileIds]);
  useLayoutEffect(() => () => {
    for (const id of openFileIdsRef.current) releaseDraftImages(id);
  }, [openFileIdsRef]);

  useLayoutEffect(() => {
    const snapshots = new Map<string, DocumentReadSnapshot>();
    for (const fileId of openFileIds) {
      if (documents[fileId] === undefined) continue;
      snapshots.set(fileId, {
        content: documents[fileId],
        revision: documentRevisions[fileId] ?? "",
        workspaceRoot: documentWorkspaceRootForId(fileId, documentWorkspaceRoots, workspaceRoot) ?? "",
        relativePath: documentRelativePathForId(fileId, documentRelativePaths),
      });
    }
    documentReads.reconcile(snapshots);
  }, [documentReads, documents, documentRevisions, documentWorkspaceRoots, documentRelativePaths, openFileIds, workspaceRoot]);
  useLayoutEffect(() => () => documentReads.clear(), [documentReads]);

  const renderedRoot = (id: string) => documentWorkspaceRootForId(id, documentWorkspaceRoots, workspaceRoot);
  const renderedPath = (id: string) => documentRelativePathForId(id, documentRelativePaths);
  const nameOf = (id: string) => displayNameForDocumentId(id, workspaceItems, documentTitles, documentRelativePaths, t("top.untitled"));
  const getContent = useCallback((id: string) => documentsRef.current[id], [documentsRef]);

  // Commands must see an open receipt's ID, location and content together, even before the next render.
  const rootOf = (id: string) => documentWorkspaceRootForId(id, rootsRef.current, workspaceRoot);
  const pathOf = (id: string) => documentRelativePathForId(id, pathsRef.current);
  const dirtyDocumentIdsForWorkspace = useEventCallback((root: string) =>
    [...dirtyFileIdsRef.current].filter(id => !isUntitledDocument(id) && rootOf(id) === root));
  const hasDirtyPath = useEventCallback((root: string, path: string) =>
    [...dirtyFileIdsRef.current].some(id => rootOf(id) === root && containsWorkspacePath(path, pathOf(id))));
  const isDirty = dirtyFileIds.has(activeFileId);
  const dirtyWorkspacePaths = new Set([...dirtyFileIds].filter(id => renderedRoot(id) === workspaceRoot).map(renderedPath));
  const openTabs = openFileIds
    .filter(id => documents[id] !== undefined || findWorkspaceItem(workspaceItems, id))
    .map(id => ({ id, isDirty: dirtyFileIds.has(id), name: nameOf(id) }));

  useLayoutEffect(() => {
    if (activeEditor && !isUntitledDocument(activeFileId) && !isDirty) {
      activeEditor.savedContent = documents[activeFileId];
    }
  }, [activeEditor, activeFileId, documents, isDirty]);

  const setDirty = (id: string, dirty: boolean) => {
    setDirtyFileIds(previous => {
      const next = new Set(previous);
      if (dirty) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const updateActiveDocument = (value: string) => {
    if (operations.isClosing() || activeFileIdRef.current !== activeFileId
      || historiesRef.current.get(activeFileId) !== activeEditor) return;
    if (!activeFileId) {
      operations.status(t("status.selectDocumentBeforeWriting"));
      return;
    }
    documentReads.invalidate(activeFileId);
    retainDraftImages(activeFileId, value);
    setDocuments(previous => ({ ...previous, [activeFileId]: value }));
    setDirty(activeFileId, activeEditor?.savedContent !== value || operations.isSaving(activeFileId));
  };

  const findOpen = (root: string, path: string) =>
    findOpenDocumentIdForWorkspaceFile(openFileIdsRef.current, rootsRef.current, pathsRef.current, root, path);
  const allocateId = (root: string, path: string) => makeWorkspaceDocumentId({
    currentDocumentIds: new Set([...openFileIdsRef.current, ...Object.keys(documentsRef.current)]),
    currentWorkspaceRoot: workspaceRoot, workspaceRoot: root, relativePath: path,
  });

  const addTab = (id: string) => {
    setActiveFileId(id);
    setOpenFileIds(previous => previous.includes(id) ? previous : [...previous, id]);
  };

  const openDraft = (id: string, title: string, content: string) => {
    setDocuments(previous => ({ ...previous, [id]: content }));
    setDocumentTitles(previous => ({ ...previous, [id]: title }));
    setDirty(id, true);
    addTab(id);
  };

  const load = (id: string, document: MarkdownDocument) => {
    setDocuments(previous => ({ ...previous, [id]: document.markdownContent }));
    setDocumentRevisions(previous => ({ ...previous, [id]: document.revision }));
  };

  const openFile = (id: string, root: string, path: string, document?: MarkdownDocument) => {
    if (document) load(id, document);
    setDocumentWorkspaceRoots(previous => ({ ...previous, [id]: root }));
    setDocumentRelativePaths(previous => ({ ...previous, [id]: path }));
    addTab(id);
  };

  const replaceWorkspace = (root: string, first: { id: string; document: MarkdownDocument } | null) => {
    setDocuments(first ? { [first.id]: first.document.markdownContent } : {});
    setDocumentRevisions(first ? { [first.id]: first.document.revision } : {});
    setDocumentWorkspaceRoots(first ? { [first.id]: root } : {});
    setDocumentRelativePaths(first ? { [first.id]: first.id } : {});
    setDirtyFileIds(new Set());
    setActiveFileId(first?.id ?? "");
    if (first) resetEditor(first.id);
    setOpenFileIds(first ? [first.id] : []);
  };

  const remove = (closed: ReadonlySet<string>) => {
    for (const id of closed) documentReads.close(id);
    const remaining = openFileIdsRef.current.filter(id => !closed.has(id));
    setOpenFileIds(remaining);
    setDocuments(values => omitDocumentIds(values, closed));
    setDocumentRevisions(values => omitDocumentIds(values, closed));
    setDocumentWorkspaceRoots(values => omitDocumentIds(values, closed));
    setDocumentRelativePaths(values => omitDocumentIds(values, closed));
    setDocumentTitles(values => omitDocumentIds(values, closed));
    setDirtyFileIds(ids => new Set([...ids].filter(id => !closed.has(id))));
    return remaining;
  };

  const acceptSave = (id: string, revision: string, projection: ReturnType<typeof projectSavedBuffer>, target?: Location) => {
    const history = historiesRef.current.get(id);
    if (history) history.savedContent = projection.savedContent;
    if (!target) {
      if (projection.content !== getContent(id)) setDocuments(previous => ({ ...previous, [id]: projection.content }));
      setDocumentRevisions(previous => ({ ...previous, [id]: revision }));
      setDirty(id, projection.dirty);
      return id;
    }

    // Allocate against completion-time identities. A new tab may already own the requested path.
    const next = makeWorkspaceDocumentId({
      ...target, currentWorkspaceRoot: target.workspaceRoot,
      currentDocumentIds: new Set([...openFileIdsRef.current, ...Object.keys(documentsRef.current)].filter(key => key !== id)),
    });
    const rekey = (value: string) => (previous: Record<string, string>) => {
      const result = { ...previous };
      delete result[id];
      result[next] = value;
      return result;
    };
    transferDraftImages(id, next);
    transferEditor(id, next);
    setDocuments(rekey(projection.content));
    setDocumentRevisions(rekey(revision));
    setDocumentTitles(previous => omitDocumentIds(previous, new Set([id])));
    setDocumentWorkspaceRoots(rekey(target.workspaceRoot));
    setDocumentRelativePaths(rekey(target.relativePath));
    setOpenFileIds(previous => previous.map(key => key === id ? next : key));
    setActiveFileId(current => current === id ? next : current);
    setDirtyFileIds(previous => {
      const ids = new Set(previous);
      ids.delete(id);
      if (projection.dirty) ids.add(next);
      return ids;
    });
    return next;
  };

  const remap = (root: string, from: string, to: string) =>
    setDocumentRelativePaths(paths => remapWorkspaceDocumentPaths(paths, rootsRef.current, root, from, to));

  return {
    view: {
      documents, documentRevisions, documentWorkspaceRoots, documentRelativePaths, activeFileId, openFileIds,
      dirtyFileIds, dirtyWorkspacePaths, activeEditor, openTabs, isDirty, updateActiveDocument, dirtyDocumentIdsForWorkspace,
      markdownContent: documents[activeFileId] ?? "", activeRelativePath: renderedPath(activeFileId),
      activeDocumentRoot: renderedRoot(activeFileId), activeFileName: nameOf(activeFileId),
    },
    documentTitles, reads: documentReads, rootOf, pathOf, nameOf, getContent, hasDirtyPath,
    currentActive: () => activeFileIdRef.current, currentOpen: () => openFileIdsRef.current,
    currentDirty: (): ReadonlySet<string> => dirtyFileIdsRef.current,
    setActiveFileId, findOpen, allocateId, openDraft, load, openFile, replaceWorkspace, remove, acceptSave, remap,
    resetEditor, markClean: (id: string) => setDirty(id, false),
  };
}
