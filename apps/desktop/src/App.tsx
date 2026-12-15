import { useEffect, useRef, useState } from "react";
import { AboutPolarbearDialog } from "./app/layout/AboutPolarbearDialog";
import { ActivityRail, type AppSurface } from "./app/layout/ActivityRail";
import { SettingsDialog } from "./app/layout/SettingsDialog";
import { WorkspaceSurface } from "./app/layout/WorkspaceSurface";
import { useLayoutPreferences } from "./app/layout/useLayoutPreferences";
import { useAppCommands } from "./app/useAppCommands";
import { useEditorActions } from "./app/useEditorActions";
import { useMemoryNavigation } from "./app/useMemoryNavigation";
import { InsertCodeFenceDialog } from "./features/editor/components/InsertCodeFenceDialog";
import { InsertTableDialog } from "./features/editor/components/InsertTableDialog";
import type { MarkdownEditorView } from "./features/editor/components/MarkdownEditor";
import { isUntitledDocument } from "./features/workspace/documentIdentity";
import type { ViewMode } from "./features/editor/viewMode";
import { ContextWorkspace } from "./features/memory/context/ContextWorkspace";
import { RepositoryWorkflowDialogs } from "./features/repository/RepositoryWorkflowDialogs";
import { useRepositoryWorkflow } from "./features/repository/useRepositoryWorkflow";
import { useAppTheme } from "./features/theme/useAppTheme";
import { AppUpdateControl } from "./features/update/AppUpdateControl";
import { scheduleUpdateChecks } from "./features/update/automaticChecks";
import { tauriUpdatePort } from "./features/update/tauriUpdateAdapter";
import { UpdateSession } from "./features/update/updateSession";
import { useVocabReading } from "./features/vocab/useVocabReading";
import { CreateItemDialog } from "./features/workspace/components/CreateItemDialog";
import { DraftRecoveryDialog } from "./features/workspace/components/DraftRecoveryDialog";
import { ExternalFileChangedDialog } from "./features/workspace/components/ExternalFileChangedDialog";
import { useDocumentSession } from "./features/workspace/useDocumentSession";
import { joinWorkspacePath } from "./features/workspace/workspacePaths";
import { removePolarbearDebugOverlays } from "./features/zoom/appZoomRuntime";
import { useAppZoom } from "./features/zoom/useAppZoom";
import { storeDebugEnabled } from "./shared/debug/debugSettings";
import { APP_EVENTS } from "./shared/events/appEvents";
import { useI18n } from "./shared/i18n/I18nProvider";
import { useUserSettings } from "./shared/settings/useUserSettings";

export function App() {
  const { t } = useI18n();
  const [updateSession] = useState(() => new UpdateSession(tauriUpdatePort));
  const { automaticUpdateChecks } = useUserSettings();
  useEffect(() => () => updateSession.dispose(), [updateSession]);
  useEffect(() => automaticUpdateChecks ? scheduleUpdateChecks(updateSession) : undefined, [automaticUpdateChecks, updateSession]);

  const editor = useRef<MarkdownEditorView | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("live");
  const [surface, setSurface] = useState<AppSurface>("workspace");
  const [aboutOpen, setAboutOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [statusMessage, onStatus] = useState("");
  const layout = useLayoutPreferences(() => onStatus(t("layout.storageFailed")));
  const showWorkspace = () => setSurface("workspace");

  const zoom = useAppZoom({ editorViewRef: editor, onStatus });
  const session = useDocumentSession({
    onStatus, onReload: zoom.requestCanvasViewportSync, onDocumentOpened: showWorkspace,
    onSessionEmpty: () => { editor.current = null; },
  });
  const { workspaceRoot, activeFileId, activeDocumentRoot, activeRelativePath, activeFileName,
    markdownContent, draftRecovery, externalDocumentChange } = session;
  const vocab = useVocabReading({
    editor, markdown: markdownContent, title: activeFileName, onStatus,
    preview: viewMode === "preview" || viewMode === "split",
    filePath: isUntitledDocument(activeFileId) ? null : joinWorkspacePath(activeDocumentRoot, activeRelativePath),
  });

  useEffect(() => {
    storeDebugEnabled(false);
    removePolarbearDebugOverlays();
    window.dispatchEvent(new CustomEvent(APP_EVENTS.debugChanged));
  }, []);
  useEffect(() => {
    if (viewMode === "preview") editor.current = null;
  }, [viewMode]);

  const theme = useAppTheme();
  const repository = useRepositoryWorkflow({
    workspaceRoot, onStatus, openWorkspace: session.loadWorkspace,
    documents: {
      dirtyIds: session.dirtyDocumentIdsForWorkspace,
      saveDirty: session.saveDirtyDocumentsForWorkspace,
      reload: session.reloadWorkspaceAfterDownload,
    },
  });
  const memory = useMemoryNavigation({ session, editor, surface, setSurface, viewMode, setViewMode, onStatus });
  const actions = useEditorActions({ session, editor, viewMode, inWorkspace: surface === "workspace", onStatus });
  const executeCommand = useAppCommands({
    session, repository, layout, viewMode, setViewMode, theme, onStatus,
    zoom: zoom.runAppZoomCommand, editorCommands: actions.commands,
    showWorkspace, showContext: memory.showContext,
    showAbout: () => setAboutOpen(true), showSettings: () => setSettingsOpen(true),
    lookup: () => { if (surface === "workspace") vocab.open(); },
  });

  return (
    <>
      {vocab.controls()}
      <div ref={zoom.zoomViewportRef} className="app-zoom-viewport" inert={session.sessionClosing}>
        <div ref={zoom.zoomCanvasSizeRef} className="app-zoom-canvas-size" style={zoom.appZoomCanvasSizeStyle}>
          <div ref={zoom.zoomCanvasRef} className="app-zoom-canvas" style={zoom.appZoomCanvasStyle}>
            <div className="polarbear-root-surface">
              <ActivityRail
                activeSurface={surface}
                contextLabel={t("context.surface")}
                workspaceLabel={t("context.workspace")}
                feedbackLabel={t("navigation.feedback")}
                updateControl={<AppUpdateControl session={updateSession} guard={session.runWithSessionClosing} />}
                onSelect={next => executeCommand(next === "workspace" ? "surface.workspace" : "surface.context")}
              />
              {surface === "workspace" ? (
                <WorkspaceSurface
                  session={session} layout={layout} operation={repository.repositoryOperation}
                  editor={actions} vocab={vocab} executeCommand={executeCommand} viewMode={viewMode}
                  statusMessage={statusMessage} onStatus={onStatus} onEditorReady={memory.onEditorReady}
                />
              ) : (
                <ContextWorkspace
                  key={workspaceRoot} documentContext={memory.context} workspaceRoot={workspaceRoot}
                  onOpenSource={target => void memory.openSource(target)}
                  onOpenWorkspace={() => executeCommand("file.openFolder")}
                />
              )}
            </div>
          </div>
        </div>
      </div>
      {session.createItemType && <CreateItemDialog
        defaultName={session.createDefaultName} itemType={session.createItemType}
        onCancel={session.cancelCreate} onConfirm={name => void session.confirmCreateItem(name)}
      />}
      {actions.tableDialog && <InsertTableDialog {...actions.tableDialog} />}
      {actions.fenceDialog && <InsertCodeFenceDialog {...actions.fenceDialog} />}
      <RepositoryWorkflowDialogs workflow={repository} onCopy={session.openDetachedCopy} />
      {draftRecovery.drafts.length > 0 && <DraftRecoveryDialog key={draftRecovery.drafts[0].id} recovery={draftRecovery} />}
      {externalDocumentChange && <ExternalFileChangedDialog
        path={externalDocumentChange.relativePath} reason={externalDocumentChange.reason}
        onKeepEditing={session.keepEditingExternalDocument}
        onReloadFromDisk={() => void session.reloadExternalDocumentFromDisk()}
        onSaveAs={() => void session.saveDeletedExternalDocumentAs()}
      />}
      {aboutOpen && <AboutPolarbearDialog
        updateSession={updateSession} updateGuard={session.runWithSessionClosing} onClose={() => setAboutOpen(false)}
      />}
      {settingsOpen && <SettingsDialog onResetLayout={() => executeCommand("view.resetLayout")} onClose={() => setSettingsOpen(false)} />}
    </>
  );
}
