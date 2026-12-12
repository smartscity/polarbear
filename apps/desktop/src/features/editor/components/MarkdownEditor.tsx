import CodeMirror from "@uiw/react-codemirror";
import { useDocumentEditorHistory, type DocumentEditorHistory } from "../documentEditorHistory";
import { markdown } from "@codemirror/lang-markdown";
import { search } from "@codemirror/search";
import { Prec } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { AppCommand } from "../../../shared/commands/appCommandTypes";
import { useUserSettings } from "../../../shared/settings/useUserSettings";
import type { KeybindingOverrides } from "../../../shared/settings/userSettings";
import { createEditorCommandBindings } from "../editorCommandKeymap";
import { createRichMarkdownCopyExtension } from "../richMarkdownClipboard";
import { createImagePasteExtension, type ImagePasteHandler } from "../imagePasteExtension";
import { createMermaidPasteExtension } from "../mermaidPasteExtension";
import { platformNavigationKeymap } from "./platformNavigationKeymap";
import { nativeFullscreenFocus } from "../nativeFullscreenFocus";

export type MarkdownEditorView = EditorView;

type DroppedFile = File & {
  path?: string;
};

type MarkdownEditorProps = {
  history?: DocumentEditorHistory;
  markdownContent: string;
  onImageDrop: (filePaths: string[]) => void;
  onImagePaste: ImagePasteHandler;
  onCommand: (command: AppCommand) => void;
  onEditorReady: (editorView: MarkdownEditorView | null) => void;
  onMarkdownChange: (markdownContent: string) => void;
  onClipboardStatus?: (message: string) => void;
};

export function MarkdownEditor({
  history,
  markdownContent,
  onImageDrop,
  onImagePaste,
  onCommand,
  onEditorReady,
  onMarkdownChange,
  onClipboardStatus,
}: MarkdownEditorProps) {
  const editorHistory = useDocumentEditorHistory(history, markdownContent, onMarkdownChange);
  const userSettings = useUserSettings();
  const clipboardExtension = useMemo(() => createRichMarkdownCopyExtension(onClipboardStatus), [onClipboardStatus]);
  const pasteExtension = useMemo(() => createMermaidPasteExtension(onClipboardStatus), [onClipboardStatus]);
  const imagePasteExtension = useMemo(
    () => createImagePasteExtension(onImagePaste, onClipboardStatus, "source"),
    [onImagePaste, onClipboardStatus],
  );
  const commandKeymap = useMemo(
    () => sourceEditorCommandKeymap(userSettings.keybindings, onCommand),
    [onCommand, userSettings.keybindings],
  );
  const onEditorReadyRef = useRef(onEditorReady);

  useEffect(() => {
    onEditorReadyRef.current = onEditorReady;
  }, [onEditorReady]);

  useLayoutEffect(() => () => onEditorReadyRef.current(null), []);

  return (
    <section
      className="editor-pane"
      data-editor-document-host="true"
      data-editor-document-mode="source"
      data-editor-document-surface="true"
      onDragOver={(event) => {
        event.preventDefault();
      }}
      onDrop={(event) => {
        const paths = Array.from(event.dataTransfer.files)
          .map((file) => (file as DroppedFile).path ?? "")
          .filter(Boolean);

        if (paths.length > 0) {
          event.preventDefault();
          onImageDrop(paths);
        }
      }}
    >
      <CodeMirror
        selection={editorHistory.selection}
        onUpdate={editorHistory.onUpdate}
        value={markdownContent}
        height="100%"
        extensions={[
          editorHistory.extension,
          platformNavigationKeymap(),
          nativeFullscreenFocus,
          commandKeymap,
          clipboardExtension,
          pasteExtension,
          imagePasteExtension,
          markdown(),
          search({ top: true }),
        ]}
        onCreateEditor={(editorView) => onEditorReady(editorView)}
        onChange={editorHistory.onChange}
        basicSetup={{
          lineNumbers: true,
          foldGutter: true,
          highlightActiveLine: true
        }}
      />
    </section>
  );
}

function sourceEditorCommandKeymap(
  keybindingOverrides: KeybindingOverrides,
  onCommand: (command: AppCommand) => void,
) {
  return Prec.highest(
    keymap.of(createEditorCommandBindings({
      keybindingOverrides,
      runMarkdownFormatCommand: (_view, command) => {
        onCommand(command);
        return true;
      },
    })),
  );
}
