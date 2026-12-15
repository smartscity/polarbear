import { useMemo } from "react";
import { MarkdownEditor, type MarkdownEditorView } from "../../features/editor/components/MarkdownEditor";
import { MarkdownPreview } from "../../features/editor/components/MarkdownPreview";
import { TyporaLiveEditor } from "../../features/editor/components/TyporaLiveEditor";
import { extractDocumentStructure } from "../../features/editor/documentModel";
import type { ViewMode } from "../../features/editor/viewMode";
import type { useRepositoryWorkflow } from "../../features/repository/useRepositoryWorkflow";
import type { useVocabReading } from "../../features/vocab/useVocabReading";
import type { DocumentSession } from "../../features/workspace/useDocumentSession";
import type { ExecuteAppCommand } from "../../shared/commands/appCommandTypes";
import { PRODUCT_CONFIG } from "../../shared/config/productConfig";
import { useI18n } from "../../shared/i18n/I18nProvider";
import type { useEditorActions } from "../useEditorActions";
import { AppShell } from "./AppShell";
import type { useLayoutPreferences } from "./useLayoutPreferences";

type WorkspaceProps = {
  session: DocumentSession;
  layout: ReturnType<typeof useLayoutPreferences>;
  operation: ReturnType<typeof useRepositoryWorkflow>["repositoryOperation"];
  editor: Pick<ReturnType<typeof useEditorActions>, "selectHeading" | "onImageDrop" | "onImagePaste">;
  vocab: Pick<ReturnType<typeof useVocabReading>, "onPointerDown" | "onPointerUp" | "onScroll">;
  executeCommand: ExecuteAppCommand;
  viewMode: ViewMode;
  statusMessage: string;
  onStatus: (message: string) => void;
  onEditorReady: (view: MarkdownEditorView | null) => void;
};

function EmptyEditor({ hasWorkspace }: { hasWorkspace: boolean }) {
  const { t } = useI18n();
  return <section className="editor-empty-state">
    {hasWorkspace ? <h2>{t("empty.workspaceTitle")}</h2> : <>
      <h1>{PRODUCT_CONFIG.name}</h1>
      <p>{t("empty.startDescription")}</p>
    </>}
    <p className="empty-state-hint">{t(hasWorkspace ? "empty.workspaceHint" : "empty.startHint")}</p>
  </section>;
}

export function WorkspaceSurface({
  session, layout, operation, editor, vocab, executeCommand, viewMode, statusMessage, onStatus, onEditorReady,
}: WorkspaceProps) {
  const { activeFileId, activeEditor, activeRelativePath, workspaceRoot, markdownContent } = session;
  const headings = useMemo(() => extractDocumentStructure(markdownContent), [markdownContent]);
  const editorProps = {
    history: activeEditor, markdownContent, onEditorReady, onClipboardStatus: onStatus,
    onImageDrop: editor.onImageDrop, onImagePaste: editor.onImagePaste, onMarkdownChange: session.updateActiveDocument,
  };
  return (
    <AppShell
      activeFileId={activeFileId}
      activeRelativePath={activeRelativePath}
      activeFileName={session.activeFileName}
      layoutPreferences={layout.preferences}
      onLayoutChange={layout.update}
      splitView={viewMode === "split"}
      characterCount={markdownContent.length}
      collapseVersion={session.collapseVersion}
      documentStructureItems={headings}
      dirtyFileIds={session.dirtyWorkspacePaths}
      executeCommand={executeCommand}
      folderRevealRequest={session.folderRevealRequest}
      isDocumentStructureOpen={layout.preferences.rightOpen}
      isDirty={session.isDirty}
      renameItemId={session.renameItemId}
      selectedTreeItemId={session.selectedTreeItemId}
      sidebarOpen={layout.preferences.leftOpen}
      statusMessage={statusMessage}
      syncMessage={operation.message ? `${operation.title}: ${operation.message}` : ""}
      syncState={operation.status}
      tabs={session.openTabs}
      workspaceRoot={workspaceRoot}
      workspaceItems={session.workspaceItems}
      onCloseTab={id => void session.closeTab(id)}
      onNewTab={() => executeCommand("file.newFile")}
      onRenameCancel={session.cancelRename}
      onRenameConfirm={(item, name) => void session.confirmRename(item, name)}
      onSelectDocumentStructureItem={editor.selectHeading}
      onSelectFile={id => void session.selectFile(id)}
      onSelectTab={id => void session.activateTab(id)}
      onSelectTreeItem={session.selectTreeItem}
      onSidebarClose={() => layout.setLeftOpen(false)}
      onSync={() => executeCommand("repository.syncNow")}
      onToggleDocumentStructure={() => layout.setRightOpen(open => !open)}
      onToggleSidebar={() => layout.setLeftOpen(open => !open)}
    >
      <section className={`editor-workspace editor-workspace-${viewMode}`}
        onPointerDown={vocab.onPointerDown} onPointerUp={vocab.onPointerUp} onScrollCapture={vocab.onScroll}>
        {!activeFileId ? <EmptyEditor hasWorkspace={Boolean(workspaceRoot)} /> : <>
          {(viewMode === "edit" || viewMode === "split") &&
            <MarkdownEditor key={activeEditor?.key} {...editorProps} onCommand={executeCommand} />}
          {viewMode === "live" &&
            <TyporaLiveEditor key={activeEditor?.key} {...editorProps} activeFileId={activeRelativePath} workspaceRoot={workspaceRoot} />}
          {(viewMode === "preview" || viewMode === "split") &&
            <MarkdownPreview activeFileId={activeRelativePath} workspaceRoot={workspaceRoot}
              markdownContent={markdownContent} onClipboardStatus={onStatus} />}
        </>}
      </section>
    </AppShell>
  );
}
