import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { APP_EVENTS } from "../../shared/events/appEvents";
import { useEventCallback } from "../../shared/hooks/useEventCallback";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { quitApp } from "../../shared/tauri/quitApp";
import { canDiscardEdits, planTabClose } from "./documentTransitions";
import { saveWorkspaceDocuments } from "./saveWorkspaceDocuments";
import { confirmDocumentClose } from "./tauriWorkspaceAdapter";
import type { DocumentBuffers } from "./useDocumentBuffers";
import type { DocumentChanges } from "./useDocumentChanges";
import type { DocumentOperations } from "./useDocumentOperations";
import type { useDraftRecovery } from "./useDraftRecovery";

type CloseActions = {
  saveTab: (id: string) => Promise<string | null>;
  drafts: Pick<ReturnType<typeof useDraftRecovery>, "forgetTab" | "close">;
  activateAfterRemoval: (next: string) => void;
  clearSelection: () => void;
  setExternalDocumentChange: DocumentChanges["setExternalDocumentChange"];
};

/** Apply a close decision only to the tab or edits that were confirmed. */
export function useDocumentClosing(
  buffers: DocumentBuffers, operations: DocumentOperations,
  { saveTab, drafts, activateAfterRemoval, clearSelection, setExternalDocumentChange }: CloseActions,
) {
  const { t } = useI18n();
  const { status: setStatusMessage } = operations;
  const closes = useRef(new Set<string>());
  const quitRequestedRef = useRef(false);

  const closeTab = async (id: string) => {
    if (operations.blocked() || operations.isSaving(id) || closes.current.has(id)) return;
    const isCurrent = buffers.reads.captureIdentity(id);
    if (!id || !isCurrent) return;
    closes.current.add(id);
    try {
      operations.navigation.invalidate();
      const name = buffers.nameOf(id);
      let savedId = id;
      if (buffers.currentDirty().has(id)) {
        const before = buffers.getContent(id);
        const choice = await confirmDocumentClose(t("dialog.saveBeforeClosing", { name }), t("dialog.closeTabTitle"));
        if (choice === "cancel" || !isCurrent()) return;
        if (choice === "discard") {
          if (before !== buffers.getContent(id)) return;
          await drafts.forgetTab(id);
          if (!isCurrent() || before !== buffers.getContent(id)) return;
        } else {
          try {
            const saved = await saveTab(id);
            if (!saved) return;
            savedId = saved;
          } catch (error) {
            setStatusMessage(error instanceof Error ? error.message : String(error));
            return;
          }
        }
      }

      if (operations.blocked()) return;
      const { closed, next } = planTabClose(buffers.currentOpen(), buffers.currentActive(), id, savedId);
      buffers.remove(closed);
      setExternalDocumentChange(current => current && closed.has(current.fileId) ? null : current);
      if (!next) clearSelection();
      activateAfterRemoval(next);
      setStatusMessage(t("status.closedPath", { path: name }));
    } finally {
      closes.current.delete(id);
    }
  };

  const dirtyTabs = () => buffers.currentOpen().filter(id => buffers.currentDirty().has(id));
  const runWithSessionClosing = useEventCallback(async (action: () => Promise<void>): Promise<boolean> => {
    if (operations.blocked() || quitRequestedRef.current) return false;
    quitRequestedRef.current = true;
    try {
      let discard = false;
      const dirty = dirtyTabs();
      if (dirty.length) {
        const before = new Map(dirty.map(id => [id, buffers.getContent(id)]));
        const choice = await confirmDocumentClose(t("dialog.saveBeforeQuitting"), t("dialog.quitTitle"));
        if (choice === "cancel") return false;
        discard = choice === "discard";
        const ready = discard
          ? canDiscardEdits(before, buffers.currentDirty(), buffers.getContent)
          : await saveWorkspaceDocuments({
            getDirtyDocumentIds: dirtyTabs, getContent: buffers.getContent, saveDocument: saveTab,
          });
        if (!ready) {
          setStatusMessage(t("status.quitPausedUnsaved"));
          return false;
        }
      }

      if (operations.blocked() || operations.isSaving() || closes.current.size) return false;
      // Commit the non-interactive phase before crossing the asynchronous native quit boundary.
      operations.navigation.invalidate();
      flushSync(() => operations.setClosing(true));
      await drafts.close(discard, action);
      return true;
    } finally {
      operations.setClosing(false);
      quitRequestedRef.current = false;
    }
  });

  const requestAppQuit = useEventCallback(async () => {
    try {
      await runWithSessionClosing(quitApp);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : String(error));
    }
  });

  useEffect(() => {
    let disposed = false;
    let unlistenWindowCloseRequest: UnlistenFn | null = null;

    void listen(APP_EVENTS.windowCloseRequested, () => {
      void requestAppQuit();
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
        return;
      }
      unlistenWindowCloseRequest = unlisten;
    });

    return () => {
      disposed = true;
      unlistenWindowCloseRequest?.();
    };
  }, [requestAppQuit]);

  return { closeTab, runWithSessionClosing, requestAppQuit, sessionClosing: operations.sessionClosing };
}
