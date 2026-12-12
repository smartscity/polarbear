import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Download, RotateCw, X } from "lucide-react";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { AppUpdatePanel } from "./AppUpdatePanel";
import type { SessionCloseGuard, UpdateSession } from "./updateSession";

/** Presents the app-owned update session without owning its operations or lifetime. */
export function AppUpdateControl({ session, guard }: { session: UpdateSession; guard: SessionCloseGuard }) {
  const { t } = useI18n();
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const ready = state.phase === "ready" || state.phase === "installed";
  const available = state.phase === "available";
  const visible = available || ready || ["downloading", "preparing", "installing", "restarting"].includes(state.phase)
    || (state.phase === "error" && Boolean(state.version));
  const busy = ["checking", "downloading", "preparing", "installing", "restarting"].includes(state.phase);
  const hint = ready ? t("update.readyHint") : available ? t("update.hint") : t("update.open");
  const status = t(`update.${state.phase}`, { version: state.version ?? "" });
  const progress = state.phase === "downloading" && state.total
    ? Math.min(100, Math.max(0, (state.received ?? 0) / state.total * 100)) : undefined;

  useEffect(() => {
    if (!open) return;
    const node = dialog.current;
    const returnTarget = trigger.current;
    node?.showModal();
    return () => {
      node?.close();
      returnTarget?.focus({ preventScroll: true });
    };
  }, [open]);

  return <>
    {visible && <button ref={trigger} type="button"
      className={`app-update-trigger ${available || ready ? "has-update" : ""}`}
      aria-label={`${hint}: ${status}`} title={`${hint}: ${status}`}
      aria-haspopup="dialog" aria-expanded={open} aria-controls="app-update-dialog"
      onClick={() => {
        setOpen(true);
        if (available) void session.download(guard);
      }}>
      {ready ? <RotateCw aria-hidden="true" /> : <Download aria-hidden="true" />}
      {(available || ready || state.phase === "error") && <span className="app-update-dot" aria-hidden="true" />}
      {busy && <svg className={`app-update-ring ${progress === undefined ? "indeterminate" : ""}`} viewBox="0 0 36 36" aria-hidden="true">
        <circle cx="18" cy="18" r="16" pathLength="100" className="app-update-ring-track" />
        <circle cx="18" cy="18" r="16" pathLength="100" strokeDasharray={`${progress ?? 25} 100`} />
      </svg>}
    </button>}
    <span className="app-update-announcement" role="status" aria-live="polite">{available || ready ? status : ""}</span>
    {open && createPortal(<dialog ref={dialog} id="app-update-dialog" className="app-update-dialog" aria-labelledby="app-update-heading"
      onCancel={(event) => { event.preventDefault(); setOpen(false); }}
      onClick={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <div className="app-update-dialog-content">
        <header><h2 id="app-update-heading">{t("update.title")}</h2><button type="button" aria-label={t("common.close")} onClick={() => setOpen(false)}><X size={18} /></button></header>
        <AppUpdatePanel session={session} guard={guard} />
      </div>
    </dialog>, document.body)}
  </>;
}
