import { resolveFileCommandTarget } from "../commands/commandTarget";
import type { CommandHandlers } from "../commands/dispatchAppCommand";
import { revealInFileManager } from "../features/workspace/tauriWorkspaceAdapter";
import type { DocumentSession } from "../features/workspace/useDocumentSession";
import { findWorkspaceItem } from "../features/workspace/workspaceModel";
import type { AppCommand, AppCommandPayload } from "../shared/commands/appCommandTypes";
import type { Translate } from "../shared/i18n/I18nProvider";

type WorkspaceCommand = Extract<AppCommand, `file.${string}` | `workspace.${string}`>;
type Workspace = Pick<DocumentSession,
  "activeFileId" | "selectedTreeItemId" | "workspaceItems" | "workspaceRoot" | "createUntitledDocument" |
  "openCreateDialog" | "selectFile" | "openFile" | "openWorkspace" | "loadWorkspace" | "closeTab" |
  "saveActiveFile" | "saveActiveFileAs" | "startRename" | "deleteWorkspaceItem" | "duplicateWorkspaceItem" |
  "moveWorkspaceEntry" | "collapseFolders">;

export function workspaceCommands(
  session: Workspace,
  showWorkspace: () => void,
  onStatus: (message: string) => void,
  t: Translate,
): CommandHandlers<WorkspaceCommand> {
  const { activeFileId, selectedTreeItemId, workspaceItems, workspaceRoot } = session;
  const target = (payload?: AppCommandPayload) =>
    resolveFileCommandTarget({ activeFileId, selectedTreeItemId, targetPath: payload?.targetPath });
  const item = (payload?: AppCommandPayload) =>
    payload?.targetPath ? findWorkspaceItem(workspaceItems, payload.targetPath) : null;
  const parent = (payload?: AppCommandPayload) => {
    const entry = item(payload);
    return entry?.type === "folder" ? entry.id : undefined;
  };
  const fail = (error: unknown) => onStatus(error instanceof Error ? error.message : String(error));

  return {
    "file.newFile": payload => {
      if (payload?.workspaceCreate) void session.openCreateDialog("file", parent(payload));
      else session.createUntitledDocument();
    },
    "file.newFolder": payload => void session.openCreateDialog("folder", parent(payload)),
    "file.openFile": payload => {
      const entry = item(payload);
      if (entry?.type === "file") void session.selectFile(entry.id);
      else void session.openFile();
    },
    "file.openFolder": () => {
      showWorkspace();
      void session.openWorkspace();
    },
    "file.save": () => void session.saveActiveFile(),
    "file.saveAs": () => void session.saveActiveFileAs(),
    "file.close": () => void session.closeTab(activeFileId),
    "file.rename": payload => session.startRename(target(payload)),
    "file.delete": payload => void session.deleteWorkspaceItem(target(payload)),
    "file.duplicate": payload => void session.duplicateWorkspaceItem(target(payload)),
    "file.move": payload => {
      if (!payload?.sourcePath) return onStatus(t("status.selectBeforeMove"));
      void session.moveWorkspaceEntry(payload.sourcePath, payload.targetParentPath ?? null);
    },
    "file.revealInFinder": payload => {
      if (!workspaceRoot) return onStatus(t("status.openWorkspaceBeforeReveal"));
      void revealInFileManager({ workspaceRoot, relativePath: target(payload) }).catch(fail);
    },
    "file.copyPath": payload => {
      const path = target(payload);
      const fullPath = path ? `${workspaceRoot.replace(/[\\/]$/, "")}/${path}` : workspaceRoot;
      void navigator.clipboard.writeText(fullPath).then(() => onStatus(t("status.copiedPath"))).catch(fail);
    },
    "workspace.refresh": () => { if (workspaceRoot) void session.loadWorkspace(workspaceRoot); },
    "workspace.collapseAll": () => session.collapseFolders(),
  };
}
