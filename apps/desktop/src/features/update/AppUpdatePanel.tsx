import { openExternalUrl } from "../../shared/tauri/openExternalUrl";
import { PRODUCT_CONFIG } from "../../shared/config/productConfig";
import { useState, useSyncExternalStore } from "react";
import { useUserSettings } from "../../shared/settings/useUserSettings";
import { updateUserSettings } from "../../shared/settings/userSettings";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { type SessionCloseGuard, type UpdateSession } from "./updateSession";
import "./appUpdate.css";

export function AppUpdatePanel({ session, guard, about = false }: { session: UpdateSession; guard: SessionCloseGuard; about?: boolean }) {
  const { t } = useI18n();
  const { automaticUpdateChecks } = useUserSettings();
  const [preferenceFailed, setPreferenceFailed] = useState(false);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const busy = ["checking", "downloading", "preparing", "installing", "restarting"].includes(state.phase);
  return <section className="app-update" aria-label={t("update.title")} aria-busy={busy}>
    {about && state.phase !== "unconfigured" && <label className="app-update-auto">
      <input type="checkbox" checked={automaticUpdateChecks} onChange={event => {
        void updateUserSettings({ automaticUpdateChecks: event.target.checked })
          .then(() => setPreferenceFailed(false)).catch(() => setPreferenceFailed(true));
      }} />{t("update.automatic")}
    </label>}
    {preferenceFailed && <p role="alert">{t("settings.saveFailed")}</p>}
    {about && <p className="app-update-description">{t(state.phase === "unconfigured" ? "update.manualPrivacy" : "update.privacy")}</p>}
    <p role="status" aria-live="polite">{t(`update.${state.phase}`, { version: state.version ?? "" })}</p>
    {state.notes && <details><summary>{t("update.notes")}</summary><pre>{state.notes}</pre></details>}
    {state.phase === "downloading" && <>
      {state.installAfterDownload && <p>{t("update.afterDownload")}</p>}
      <progress aria-label={t("update.downloading")} max={state.total || undefined} value={state.total ? state.received : undefined} />
      <small>{((state.received ?? 0) / 1_048_576).toFixed(1)} MB{state.total ? ` / ${(state.total / 1_048_576).toFixed(1)} MB` : ""}</small>
    </>}
    {state.error && <p role="alert" className="app-update-error">{t("update.failure")} <span>{state.error === "captionActive" ? t("update.captionActive") : state.error}</span></p>}
    <div className="app-update-actions">
      {state.phase === "unconfigured" && <button type="button" onClick={() => void openExternalUrl(`${PRODUCT_CONFIG.repositoryUrl}/releases/latest`)}>{t("update.openDownloads")}</button>}
      {state.phase === "downloading" && state.installAfterDownload && <button type="button" onClick={() => session.deferInstall()}>{t("update.later")}</button>}
      {!busy && state.phase !== "installed" && state.phase !== "ready" && state.phase !== "unconfigured" && <button type="button" onClick={() => void session.check()}>{t("update.check")}</button>}
      {state.phase === "available" && <button type="button" onClick={() => void session.download()}>{t("update.download")}</button>}
      {state.phase === "ready" && <button type="button" onClick={() => void session.install(guard)}>{t("update.install")}</button>}
      {state.phase === "installed" && <button type="button" onClick={() => void session.restart(guard)}>{t("update.restart")}</button>}
    </div>
  </section>;
}
