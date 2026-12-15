import { findNext, findPrevious, openSearchPanel } from "@codemirror/search";
import { useState, type RefObject } from "react";
import type { MarkdownEditorView } from "../features/editor/components/MarkdownEditor";
import { executeMarkdownFormatCommand, executeStandardEditorCommand, selectEntirePreviewDocument } from "../features/editor/editorCommandAdapter";
import { codeFenceTemplate, tableTemplate } from "../features/editor/markdown/markdownTemplates";
import type { ViewMode } from "../features/editor/viewMode";
import type { DocumentSession } from "../features/workspace/useDocumentSession";
import type { MarkdownFormatCommand } from "../shared/commands/markdownFormatCommands";
import { useI18n } from "../shared/i18n/I18nProvider";
import { useEditorImages } from "./useEditorImages";

type Options = {
  session: Pick<DocumentSession, "activeFileId" | "activeDocumentRoot" | "activeRelativePath" | "workspaceRoot" |
    "activeEditor" | "markdownContent" | "updateActiveDocument">;
  editor: RefObject<MarkdownEditorView | null>;
  viewMode: ViewMode;
  inWorkspace: boolean;
  onStatus: (message: string) => void;
};

export function useEditorActions({ session, editor, viewMode, inWorkspace, onStatus }: Options) {
  const { t } = useI18n();
  const [tableOpen, setTableOpen] = useState(false);
  const [fenceOpen, setFenceOpen] = useState(false);
  const { activeFileId, markdownContent, updateActiveDocument } = session;

  const selectHeading = (position: number) => {
    const view = editor.current;
    if (!view) return;
    view.focus();
    view.dispatch({ selection: { anchor: position }, scrollIntoView: true });
  };

  const insert = (text: string) => {
    if (!activeFileId) return onStatus(t("status.openDocumentBeforeInsert"));
    const view = editor.current;
    if (!view) {
      updateActiveDocument(markdownContent.replace(/\s*$/, "\n\n") + text.trimStart());
      return;
    }
    const { from, to } = view.state.selection.main;
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length },
      scrollIntoView: true,
    });
    view.focus();
  };
  const images = useEditorImages({ document: session, editor, inWorkspace, insert, onStatus });

  const copyMarkdown = () => {
    // A format command can update CodeMirror before React projects the new text.
    const state = viewMode === "preview" ? undefined : editor.current?.state;
    const range = state?.selection.main;
    const source = state && range && !range.empty
      ? state.sliceDoc(range.from, range.to) : state?.sliceDoc() ?? markdownContent;
    void navigator.clipboard.writeText(source).then(
      () => onStatus(t("clipboard.markdownCopied")),
      () => onStatus(t("clipboard.sourceCopyFailed")),
    );
  };
  const search = (action: (view: MarkdownEditorView) => boolean) => {
    if (!editor.current) return onStatus(t("status.focusBeforeSearch"));
    if (!action(editor.current)) onStatus(t("status.searchUnavailable"));
  };

  return {
    selectHeading,
    onImagePaste: images.paste,
    onImageDrop: images.drop,
    tableDialog: tableOpen ? {
      onCancel: () => setTableOpen(false),
      onConfirm: (columns: number, rows: number) => {
        insert(tableTemplate(columns, rows));
        setTableOpen(false);
      },
    } : null,
    fenceDialog: fenceOpen ? {
      onCancel: () => setFenceOpen(false),
      onConfirm: (language: string) => {
        insert(codeFenceTemplate(language));
        setFenceOpen(false);
      },
    } : null,
    commands: {
      "edit.undo": () => executeStandardEditorCommand(editor.current, "edit.undo"),
      "edit.redo": () => executeStandardEditorCommand(editor.current, "edit.redo"),
      "edit.selectAll": () => viewMode === "preview"
        ? selectEntirePreviewDocument() : executeStandardEditorCommand(editor.current, "edit.selectAll"),
      "edit.copyMarkdown": copyMarkdown,
      "edit.find": () => search(openSearchPanel),
      "edit.findNext": () => search(findNext),
      "edit.findPrevious": () => search(findPrevious),
      "editor.insertTable": () => setTableOpen(true),
      "editor.insertCodeFence": () => setFenceOpen(true),
      "format.insertImage": images.choose,
      format: (command: MarkdownFormatCommand) => {
        if (!editor.current) return onStatus(t("status.focusBeforeFormat"));
        executeMarkdownFormatCommand(editor.current, command);
      },
    },
  };
}
