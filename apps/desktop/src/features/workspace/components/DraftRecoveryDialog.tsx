import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../../shared/i18n/I18nProvider";
import type { useDraftRecovery } from "../useDraftRecovery";
import { loadMarkdownFile } from "../tauriWorkspaceAdapter";

type Recovery = ReturnType<typeof useDraftRecovery>;

export function DraftRecoveryDialog({ recovery }: { recovery: Recovery }) {
  const { t } = useI18n();
  const draft = recovery.drafts[0];
  const preview = draft.sources.reduce((text, source) =>
    text.replaceAll(source, t("draft.image")), draft.content);
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [disk, setDisk] = useState<{ content: string; changed: boolean }>();
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const compare = async () => {
    if (!draft.original) return;
    const { workspaceRoot, relativePath, revision } = draft.original;
    setBusy(true);
    setError("");
    try {
      const file = await loadMarkdownFile({ workspaceRoot, relativePath });
      setDisk({ content: file.markdownContent, changed: Boolean(revision && revision !== file.revision) });
    } catch {
      setError(t("draft.readFailed"));
    } finally {
      setBusy(false);
    }
  };
  const decide = async (action: Recovery["recover"]) => {
    setBusy(true);
    try {
      await action(draft);
    } catch {
      setError(t("draft.unavailable"));
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="create-dialog draft-recovery" aria-labelledby="draft-title"
      onCancel={event => { event.preventDefault(); if (!busy) recovery.later(); }}>
      <header>
        <h2 id="draft-title">{t("draft.title", { count: recovery.drafts.length })}</h2>
        <strong>{draft.original ? draft.original.workspaceRoot.replace(/[\\/]$/, "") + "/" + draft.original.relativePath : draft.title}</strong>
        <p>{new Date(draft.updatedAt).toLocaleString()} · {t("draft.copyHint")}</p>
      </header>
      <div className="draft-contents">
        <section><h3>{t("draft.yours")}</h3><pre>{preview}</pre></section>
        {disk && <section><h3>{t(disk.changed ? "draft.diskChanged" : "draft.disk")}</h3><pre>{disk.content}</pre></section>}
      </div>
      {error && <p role="alert">{error}</p>}
      {confirm ? <>
        <p>{t("draft.confirmHint")}</p>
        <footer>
          <button type="button" disabled={busy} onClick={() => setConfirm(false)}>{t("common.cancel")}</button>
          <button type="button" disabled={busy} onClick={() => decide(recovery.discard)}>{t("draft.confirm")}</button>
        </footer>
      </> : <footer>
        <button type="button" disabled={busy} onClick={() => setConfirm(true)}>{t("draft.discard")}</button>
        <button type="button" disabled={busy} onClick={recovery.later}>{t("draft.later")}</button>
        {draft.original && <button type="button" disabled={busy} onClick={compare}>{t("draft.compare")}</button>}
        <button type="button" disabled={busy} onClick={() => decide(recovery.recover)}>{t("draft.recover")}</button>
      </footer>}
    </dialog>
  );
}
