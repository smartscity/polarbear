import { historyField } from "@codemirror/commands";
import { EditorState, Transaction, type EditorSelection, type Text } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { ExternalChange } from "@uiw/react-codemirror";
import { useState } from "react";

let nextId = 0;

/** Only keep immutable document data. An old view would retain DOM, plugins and callbacks. */
export class DocumentEditorHistory {
  readonly key = ++nextId;
  savedContent?: string;
  private snapshot?: { doc: Text; selection: EditorSelection; history: unknown };

  capture = ({ view, state, docChanged, selectionSet }: ViewUpdate) => {
    if (view.dom.isConnected && (docChanged || selectionSet)) {
      this.snapshot = { doc: state.doc, selection: state.selection, history: state.field(historyField) };
    }
  };

  restore(value: string) {
    const saved = this.snapshot;
    if (!saved || saved.doc.toString() !== value.replace(/\r\n?/g, "\n")) return;
    return { selection: saved.selection, extension: historyField.init(() => saved.history) };
  }
}

// Controlled projections (for example, materializing draft image URLs) are not user edits.
const projectionFilter = EditorState.transactionExtender.of(transaction =>
  transaction.annotation(ExternalChange) ? { annotations: Transaction.addToHistory.of(false) } : null,
);

/** One mount per document lifetime. Switching modes restores history with fresh extensions. */
export function useDocumentEditorHistory(
  history: DocumentEditorHistory | undefined,
  value: string,
  emitChange: (value: string) => void,
) {
  const [initial] = useState(() => history?.restore(value));
  const [extension] = useState(() => [projectionFilter, initial?.extension ?? []]);
  // A delayed update from a detached mode or tab must not replace its successor's buffer.
  const onChange = (next: string, update: ViewUpdate) => {
    if (update.view.dom.isConnected) emitChange(next);
  };
  return { selection: initial?.selection, extension, onUpdate: history?.capture, onChange };
}
