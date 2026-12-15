import { useCallback, useState } from "react";
import { listWorkspaceFiles } from "./tauriWorkspaceAdapter";
import { useImmediateSessionState } from "./useImmediateSessionState";
import { useWorkspaceFileTreeRefresh } from "./useWorkspaceFileTreeRefresh";
import { workspaceTreesEqual, type WorkspaceItem } from "./workspaceModel";
import type { WorkspacePathMutations } from "./workspacePathMutations";

export type WorkspaceTree = ReturnType<typeof useWorkspaceTree>;

/** Keep a root's cached directory and the visible tree in sync, even after a workspace switch. */
export function useWorkspaceTree(paths: WorkspacePathMutations) {
  const [workspaceRoot, setRoot, rootRef] = useImmediateSessionState("");
  const [workspaceItems, setItems] = useState<WorkspaceItem[]>([]);
  const [cache, setCache] = useState<Record<string, WorkspaceItem[]>>({});
  const [collapseVersion, setCollapseVersion] = useState(0);
  const [folderRevealRequest, setReveal] = useState<{ folderId: string; version: number } | null>(null);
  const [selectedTreeItemId, selectTreeItem] = useState("");

  const readPermission = useCallback(() => paths.readPermission(), [paths]);
  const onRefresh = useCallback((root: string, items: WorkspaceItem[]) => {
    if (paths.affects(root) || rootRef.current !== root) return;
    setItems(previous => workspaceTreesEqual(previous, items) ? previous : items);
    setCache(previous => workspaceTreesEqual(previous[root] ?? [], items) ? previous : { ...previous, [root]: items });
  }, [paths, rootRef]);
  useWorkspaceFileTreeRefresh({ workspaceRoot, onRefresh, readPermission });

  const isCurrent = (root: string) => rootRef.current === root;
  const project = (root: string, update: (items: WorkspaceItem[]) => WorkspaceItem[]) => {
    setCache(previous => ({ ...previous, [root]: update(previous[root] ?? []) }));
    if (isCurrent(root)) setItems(update);
  };

  const activate = (root: string, items?: WorkspaceItem[]) => {
    setRoot(root);
    setItems(items ?? cache[root] ?? []);
    if (items) setCache(previous => ({ ...previous, [root]: items }));
  };

  const refresh = async (root: string) => {
    const items = await listWorkspaceFiles(root);
    project(root, () => items);
  };

  const revealFolder = (folderId: string | null) => {
    if (folderId) setReveal(previous => ({ folderId, version: (previous?.version ?? 0) + 1 }));
  };

  return {
    view: {
      workspaceRoot, workspaceItems, selectedTreeItemId, selectTreeItem, collapseVersion, folderRevealRequest,
      currentWorkspaceRoot: () => rootRef.current,
      collapseFolders: () => setCollapseVersion(version => version + 1),
    },
    isCurrent, project, activate, refresh, revealFolder, hasCachedTree: (root: string) => Boolean(cache[root]),
  };
}
