import { useI18n } from "../../shared/i18n/I18nProvider";
import type { ConflictCopy } from "./repositoryApi";

export type OpenSyncCopy = (title: string, content: string) => void;

/** Render untrusted Markdown as text. Copies always start detached from the original. */
export function ConflictComparison({ copy, onCopy }: { copy: ConflictCopy; onCopy: OpenSyncCopy }) {
  const { t } = useI18n();
  return (
    <div className="conflict-comparison">
      <strong><bdi>{copy.path}</bdi></strong>
      <div className="draft-contents">
        {(["local", "remote"] as const).map(side => {
          const text = copy[side];
          const label = t(side === "local" ? "cloud.localVersion" : "cloud.remoteVersion");
          return (
            <section key={side}>
              <h3>{label}</h3>
              {text === null ? <p>{t("cloud.absent")}</p> : <>
                <pre>{text}</pre>
                <button type="button" onClick={() => onCopy(label + " · " + copy.path.split("/").pop(), text)}>
                  {t(side === "local" ? "cloud.copyLocal" : "cloud.copyRemote")}
                </button>
              </>}
            </section>
          );
        })}
      </div>
    </div>
  );
}
