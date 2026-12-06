import { openExternalUrl } from "../../shared/tauri/openExternalUrl";
import { PRODUCT_CONFIG } from "../../shared/config/productConfig";
import { useSyncExternalStore } from "react";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { type SessionCloseGuard, type UpdateSession } from "./updateSession";
import "./appUpdate.css";

export function AppUpdatePanel({ session, guard }: { session: UpdateSession; guard: SessionCloseGuard }) {
  const { t } = useI18n();
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const busy = ["checking", "downloading", "preparing", "installing", "restarting"].includes(state.phase);
  return <section className="app-update" aria-label={t("update.title")} aria-busy={busy}>
    <p className="app-update-description">{t(state.phase === "unconfigured" ? "update.manualPrivacy" : "update.privacy")}</p>
    <p role="status" aria-live="polite">{t(`update.${state.phase}`, { version: state.version ?? "" })}</p>
    {state.notes && <details><summary>{t("update.notes")}</summary><pre>{state.notes}</pre></details>}
    {state.phase === "downloading" && <>
      <progress aria-label={t("update.downloading")} max={state.total || undefined} value={state.total ? state.received : undefined} />
      <small>{((state.received ?? 0) / 1_048_576).toFixed(1)} MB{state.total ? ` / ${(state.total / 1_048_576).toFixed(1)} MB` : ""}</small>
    </>}
    {state.error && <p role="alert" className="app-update-error">{t("update.failure")} <span>{state.error}</span></p>}
    <div className="app-update-actions">
      {state.phase === "unconfigured" && <button type="button" onClick={() => void openExternalUrl(`${PRODUCT_CONFIG.repositoryUrl}/releases/latest`)}>{t("update.openDownloads")}</button>}
      {!busy && state.phase !== "installed" && <button type="button" onClick={() => void session.check()}>{t("update.check")}</button>}
      {state.phase === "available" && <button type="button" onClick={() => void session.download()}>{t("update.download")}</button>}
      {state.phase === "ready" && <button type="button" onClick={() => void session.install(guard)}>{t("update.install")}</button>}
      {state.phase === "installed" && <button type="button" onClick={() => void session.restart(guard)}>{t("update.restart")}</button>}
    </div>
  </section>;
}
