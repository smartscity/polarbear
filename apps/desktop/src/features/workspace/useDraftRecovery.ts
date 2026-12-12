import { randomId } from "../../shared/platform/randomId";
import { useEffect, useLayoutEffect, useState } from "react";
import { useEventCallback } from "../../shared/hooks/useEventCallback";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { registerDraftImage } from "../editor/draftImages";
import { isUntitledDocument } from "../editor/documentModel";
import { DraftJournal, type Draft, type DraftInput } from "./draftJournal";
import { fileNameOf } from "./workspacePaths";

type Session = {
  dirtyFileIds: Set<string>;
  documents: Record<string, string>;
  documentTitles: Record<string, string>;
  documentRevisions: Record<string, string>;
  documentWorkspaceRoots: Record<string, string>;
  documentRelativePaths: Record<string, string>;
  workspaceRoot: string;
  onRestore: (id: string, title: string, content: string) => void;
  onStatus: (message: string) => void;
};

export function useDraftRecovery({
  dirtyFileIds, documents, documentTitles, documentRevisions, documentWorkspaceRoots,
  documentRelativePaths, workspaceRoot, onRestore, onStatus,
}: Session) {
  const { t } = useI18n();
  const [journal] = useState(() => new DraftJournal());
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const reportError = useEventCallback(() => onStatus(t("draft.unavailable")));

  useEffect(() => {
    let active = true;
    void journal.recoverable().then(entries => {
      if (active) setDrafts(entries);
    }, reportError);
    return () => { active = false; };
  }, [journal, reportError]);

  const snapshot = useEventCallback(() => {
    const inputs = new Map<string, DraftInput>();
    for (const id of dirtyFileIds) {
      const content = documents[id];
      const untitled = isUntitledDocument(id);
      if (content === undefined || (untitled && !content)) continue;
      const relativePath = documentRelativePaths[id] ?? id;
      inputs.set(id, {
        title: untitled ? documentTitles[id] ?? t("top.untitled") : fileNameOf(relativePath),
        content,
        original: untitled ? undefined : {
          workspaceRoot: documentWorkspaceRoots[id] ?? workspaceRoot, relativePath,
          revision: documentRevisions[id],
        },
      });
    }
    return journal.reconcile(inputs);
  });
  useLayoutEffect(() => {
    void snapshot().catch(reportError);
  }, [dirtyFileIds, documents, documentTitles, documentRevisions, documentWorkspaceRoots,
    documentRelativePaths, workspaceRoot, snapshot, reportError]);

  const close = useEventCallback(async (discard: boolean, action: () => Promise<void>) => {
    // A storage outage must not prevent an explicit quit. Never delete deferred drafts.
    await (discard ? journal.reconcile(new Map()) : journal.flush()).catch(reportError);
    try {
      await action();
    } catch (error) {
      if (discard) await snapshot().catch(reportError);
      throw error;
    }
  });

  const remove = (id: string) => setDrafts(previous => previous.filter(item => item.id !== id));
  const recover = async (draft: Draft) => {
    const id = "untitled:recovered-" + randomId();
    let content = draft.content;
    for (const { source, extension, type, bytes } of await journal.images(draft)) {
      const blob = new Blob([bytes], { type });
      content = content.replaceAll(source, registerDraftImage(id, { extension, blob }));
    }
    journal.adopt(id, draft);
    onRestore(id, draft.title, content);
    remove(draft.id);
  };
  const forgetTab = (id: string) => journal.forgetTab(id).catch(reportError);
  const discard = async (draft: Draft) => {
    try {
      await journal.discard(draft.id);
      remove(draft.id);
    } catch {
      reportError();
      throw new Error(t("draft.unavailable"));
    }
  };
  return { drafts, recover, discard, forgetTab, later: () => setDrafts([]), close };
}
