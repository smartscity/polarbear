import { useMemo } from "react";
import type { CommandRuntimeContext } from "../commands/commandState";
import { dispatchAppCommand, type CommandRoutes } from "../commands/dispatchAppCommand";
import { useAppShortcuts } from "../commands/useAppShortcuts";
import { useNativeAppMenu } from "../commands/useNativeAppMenu";
import { EmptyTranscriptError } from "../features/caption/transcript";
import type { ViewMode } from "../features/editor/viewMode";
import type { useRepositoryWorkflow } from "../features/repository/useRepositoryWorkflow";
import { storeTheme, type ThemeName } from "../features/theme/themeTokens";
import type { DocumentSession } from "../features/workspace/useDocumentSession";
import { useRecentDocumentMenu } from "../features/workspace/useRecentDocumentMenu";
import type { ExecuteAppCommand } from "../shared/commands/appCommandTypes";
import { useEventCallback } from "../shared/hooks/useEventCallback";
import { useI18n } from "../shared/i18n/I18nProvider";
import { openNewAppWindow } from "../shared/tauri/openNewAppWindow";
import type { useLayoutPreferences } from "./layout/useLayoutPreferences";
import type { useEditorActions } from "./useEditorActions";
import { workspaceCommands } from "./workspaceCommands";

type Options = {
  session: DocumentSession;
  repository: ReturnType<typeof useRepositoryWorkflow>;
  layout: ReturnType<typeof useLayoutPreferences>;
  viewMode: ViewMode;
  setViewMode: (mode: ViewMode) => void;
  theme: ThemeName;
  zoom: (action: "in" | "out" | "reset") => void;
  editorCommands: ReturnType<typeof useEditorActions>["commands"];
  showWorkspace: () => void;
  showContext: () => void;
  showAbout: () => void;
  showSettings: () => void;
  lookup: () => void;
  onStatus: (message: string) => void;
};

/** Bind every command entry point to the same live document, repository and layout. */
export function useAppCommands({
  session, repository, layout, viewMode, setViewMode, theme, zoom, editorCommands,
  showWorkspace, showContext, showAbout, showSettings, lookup, onStatus,
}: Options): ExecuteAppCommand {
  const { t } = useI18n();
  const { activeFileId, selectedTreeItemId, workspaceRoot } = session;
  const { repositoryAccount, repositoryBinding, isRepositoryBusy, repositoryCleanupPending } = repository;
  const sidebarOpen = layout.preferences.leftOpen;
  const context = useMemo<CommandRuntimeContext>(() => ({
    activeDocumentId: activeFileId, activeViewMode: viewMode, selectedTreeItemId,
    repositoryBusy: isRepositoryBusy, repositoryConnected: Boolean(repositoryAccount),
    repositoryCleanupPending, repositoryLinked: Boolean(repositoryBinding),
    sidebarOpen, theme, workspaceOpen: Boolean(workspaceRoot),
  }), [activeFileId, viewMode, selectedTreeItemId, isRepositoryBusy, repositoryAccount,
    repositoryCleanupPending, repositoryBinding, sidebarOpen, theme, workspaceRoot]);

  const changeTheme = (name: ThemeName) => {
    void storeTheme(name)
      .then(() => onStatus(t("status.themeChanged", { theme: t(`menu.${name}`) })))
      .catch(() => onStatus(t("settings.saveFailed")));
  };
  const routes: CommandRoutes = {
    ...workspaceCommands(session, showWorkspace, onStatus, t),
    ...editorCommands,
    "app.settings": showSettings,
    "app.about": showAbout,
    "app.quit": () => void session.requestAppQuit(),
    "app.newWindow": () => void openNewAppWindow().catch((error: unknown) =>
      onStatus(error instanceof Error ? error.message : String(error))),
    "surface.workspace": showWorkspace,
    "surface.context": showContext,
    "vocab.lookup": lookup,
    "view.toggleSidebar": () => layout.setLeftOpen(open => !open),
    "view.resetLayout": () => layout.reset(),
    "view.fileTree": () => {
      if (workspaceRoot) layout.setLeftOpen(true);
      else void session.openWorkspace();
    },
    "view.edit": () => setViewMode("edit"),
    "view.sourceCode": () => setViewMode("edit"),
    "view.liveEdit": () => setViewMode("live"),
    "view.split": () => setViewMode("split"),
    "view.preview": () => setViewMode("preview"),
    "view.zoomIn": () => zoom("in"),
    "view.zoomOut": () => zoom("out"),
    "view.resetZoom": () => zoom("reset"),
    "theme.light": () => changeTheme("light"),
    "theme.dark": () => changeTheme("dark"),
    "repository.connectGithub": () => repository.openConnectDialog(),
    "repository.disconnectGithub": () => void repository.disconnectRepositoryAccount(),
    "repository.linkWorkspace": () => void repository.openLinkWorkspaceDialog(),
    "repository.viewSyncStatus": () => void repository.refreshSyncStatus(),
    "repository.pushWorkspace": () => void repository.runRepositorySyncAction("push"),
    "repository.pullWorkspace": () => void repository.runRepositorySyncAction("pull"),
    "repository.syncNow": () => void repository.runRepositorySyncAction("sync"),
    caption: command => {
      void import("../features/caption/captionCommands").then(({ executeCaptionCommand }) => executeCaptionCommand(command))
        .catch((error: unknown) => onStatus(t(error instanceof EmptyTranscriptError ? error.key : "caption.operationFailed")));
    },
    reserved: command => onStatus(t("status.commandReserved", { command })),
  };

  const execute: ExecuteAppCommand = useEventCallback((command, payload) => {
    dispatchAppCommand(context, session.draftRecovery.drafts.length > 0, routes, command, payload);
  });
  useAppShortcuts(execute, context);
  const recentDocuments = useRecentDocumentMenu(session.openMarkdownPath, onStatus);
  useNativeAppMenu(execute, { recentDocuments, commandContext: context, repositoryAccount, repositoryBinding });
  return execute;
}
