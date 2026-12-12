import { useEffect, useMemo, useState } from "react";
import type {
  RepositoryAccount,
  RepositoryBinding,
  RepositoryInfo,
  RepositoryProvider,
  SyncChange
} from "./repositoryApi";
import { ConflictComparison, type OpenSyncCopy } from "./ConflictComparison";
import { canApply, type SyncReview } from "./syncReview";
import { repositoryProviderLabel } from "./repositoryApi";
import { useI18n } from "../../shared/i18n/I18nProvider";

export function ConnectRepositoryDialog({
  isBusy,
  errorMessage,
  onCancel,
  onConnect
}: {
  isBusy: boolean;
  errorMessage?: string;
  onCancel: () => void;
  onConnect: (params: {
    provider: RepositoryProvider;
    token: string;
    baseUrl?: string;
  }) => void;
}) {
  const { t } = useI18n();
  const [provider, setProvider] = useState<RepositoryProvider>("github");
  const [token, setToken] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://gitlab.com");
  const providerLabel = repositoryProviderLabel(provider);

  return (
    <section className="create-dialog-overlay" role="dialog" aria-modal="true">
      <form
        className="create-dialog repository-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          onConnect({
            provider,
            token,
            baseUrl: provider === "gitlab" ? baseUrl : undefined
          });
        }}
      >
        <header>
          <h2>{t("cloud.connectTitle")}</h2>
          <p>{t("cloud.connectDescription")}</p>
          {provider === "github" ? (
            <ul>
              <li>{t("cloud.githubRepositoryAccess")}</li>
              <li>{t("cloud.githubContentsPermission")}</li>
              <li>{t("cloud.githubMetadataPermission")}</li>
            </ul>
          ) : (
            <ul>
              <li>{t("cloud.gitlabTokenScope")}</li>
              <li>{t("cloud.gitlabProjectRole")}</li>
            </ul>
          )}
        </header>
        <label>
          {t("cloud.provider")}
          <select
            autoFocus
            value={provider}
            onChange={(event) =>
              setProvider(event.target.value as RepositoryProvider)
            }
          >
            <option value="github">GitHub</option>
            <option value="gitlab">GitLab</option>
          </select>
        </label>
        {provider === "gitlab" ? (
          <label>
            {t("cloud.gitlabUrl")}
            <input
              value={baseUrl}
              placeholder={t("repository.gitlabBaseUrlPlaceholder")}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </label>
        ) : null}
        <label>
          {t("cloud.token", { provider: providerLabel })}
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        </label>
        {errorMessage ? (
          <p className="repository-dialog-error" role="alert">
            {errorMessage}
          </p>
        ) : null}
        <footer>
          <button type="button" disabled={isBusy} onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button type="submit" disabled={isBusy || !token.trim()}>
            {t("common.connect")}
          </button>
        </footer>
      </form>
    </section>
  );
}

export function LinkRepositoryWorkspaceDialog({
  account,
  binding,
  isBusy,
  errorMessage,
  repositories,
  workspaceRoot,
  onCancel,
  onLink
}: {
  account: RepositoryAccount;
  binding?: RepositoryBinding | null;
  isBusy: boolean;
  errorMessage?: string;
  repositories: RepositoryInfo[];
  workspaceRoot: string;
  onCancel: () => void;
  onLink: (params: {
    provider: RepositoryProvider;
    owner: string;
    repo: string;
    branch: string;
    remotePath: string;
    baseUrl?: string | null;
  }) => void;
}) {
  const { t } = useI18n();
  const [selectedFullName, setSelectedFullName] = useState(
    binding ? `${binding.owner}/${binding.repo}` : repositories[0]?.fullName ?? ""
  );
  const selectedRepository = useMemo(
    () => repositories.find((repo) => repo.fullName === selectedFullName),
    [repositories, selectedFullName]
  );
  const [branch, setBranch] = useState(
    binding?.branch ?? selectedRepository?.defaultBranch ?? "main"
  );
  const [remotePath, setRemotePath] = useState(binding?.remotePath ?? "/");

  useEffect(() => {
    if (
      repositories.length > 0 &&
      !repositories.some((repo) => repo.fullName === selectedFullName)
    ) {
      const boundFullName = binding ? `${binding.owner}/${binding.repo}` : "";
      setSelectedFullName(
        repositories.some((repo) => repo.fullName === boundFullName)
          ? boundFullName
          : repositories[0].fullName
      );
    }
  }, [binding, repositories, selectedFullName]);

  useEffect(() => {
    if (selectedRepository) {
      if (
        binding &&
        selectedRepository.owner === binding.owner &&
        selectedRepository.name === binding.repo
      ) {
        setBranch(binding.branch);
      } else {
        setBranch(selectedRepository.defaultBranch);
      }
    }
  }, [binding, selectedRepository]);

  useEffect(() => {
    if (binding) {
      setRemotePath(binding.remotePath);
    }
  }, [binding]);

  return (
    <section className="create-dialog-overlay" role="dialog" aria-modal="true">
      <form
        className="create-dialog repository-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (selectedRepository) {
            onLink({
              provider: account.provider,
              owner: selectedRepository.owner,
              repo: selectedRepository.name,
              branch,
              remotePath,
              baseUrl: account.baseUrl
            });
          }
        }}
      >
        <header>
          <h2>{t("cloud.settingsTitle")}</h2>
          <p>
            {repositoryProviderLabel(account.provider)} account: {account.login}
          </p>
          <p className="repository-workspace-path">{workspaceRoot}</p>
        </header>
        <label>
          {t("cloud.repository")}
          <select
            autoFocus
            value={selectedFullName}
            onChange={(event) => setSelectedFullName(event.target.value)}
          >
            {repositories.map((repo) => (
              <option key={repo.fullName} value={repo.fullName}>
                {repo.fullName}
              </option>
            ))}
          </select>
        </label>
        {isBusy && repositories.length === 0 ? (
          <p className="repository-dialog-note">{t("cloud.loadingRepositories")}</p>
        ) : null}
        {!isBusy && repositories.length === 0 ? (
          <p className="repository-dialog-error" role="alert">
            {errorMessage || t("cloud.noRepositories")}
          </p>
        ) : errorMessage ? (
          <p className="repository-dialog-error" role="alert">
            {errorMessage}
          </p>
        ) : null}
        <label>
          {t("cloud.branch")}
          <input
            value={branch}
            onChange={(event) => setBranch(event.target.value)}
          />
        </label>
        <label>
          {t("cloud.remoteFolder")}
          <input
            value={remotePath}
            placeholder="/"
            onChange={(event) => setRemotePath(event.target.value)}
          />
        </label>
        <footer>
          <button type="button" disabled={isBusy} onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={isBusy || !selectedRepository || !branch.trim()}
          >
            {t("cloud.saveSettings")}
          </button>
        </footer>
      </form>
    </section>
  );
}

export function RepositoryOperationDialog({
  title,
  message,
  isBusy,
  onClose
}: {
  title: string;
  message: string;
  isBusy: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  if (isBusy) {
    return (
      <aside className="repository-operation-toast" role="status" aria-live="polite">
        <strong>{title}</strong>
        <span className="repository-operation-message">{message}</span>
        <div className="repository-operation-progress" aria-hidden="true" />
      </aside>
    );
  }

  return (
    <section className="create-dialog-overlay" role="dialog" aria-modal="true">
      <div className="create-dialog repository-dialog repository-operation-dialog">
        <header>
          <h2>{title}</h2>
          <p role="alert">{message}</p>
        </header>
        <footer>
          <button type="button" onClick={onClose}>
            {t("common.close")}
          </button>
        </footer>
      </div>
    </section>
  );
}

const actionLabels: Record<SyncChange["action"], string> = {
  upload: "cloud.planUpload", download: "cloud.planDownload", deleteLocal: "cloud.planDeleteLocal",
  deleteRemote: "cloud.planDeleteRemote", conflict: "cloud.planConflict",
};

export function RepositorySyncStatusDialog({
  review, onClose, onSync, onCheck, onCopy,
}: {
  review: SyncReview;
  onCopy: OpenSyncCopy;
  onClose: () => void;
  onSync: () => void;
  onCheck: () => void;
}) {
  const { t } = useI18n();
  const { status, mode, notice } = review;
  const { binding, changes, conflicts, excludedPaths = [] } = status;
  const [selected, setSelected] = useState("");
  const copies = useMemo(() => new Map(status.conflictCopies?.map(copy => [copy.path, copy])), [status]);
  const comparison = copies.get(selected);
  const confirm = mode === "pull" ? "cloud.downloadRemote" : mode === "push" ? "cloud.uploadLocal" : "common.sync";
  return (
    <section className="create-dialog-overlay" role="dialog" aria-modal="true" aria-labelledby="sync-review-title">
      <div className="create-dialog repository-dialog sync-review">
        <header>
          <h2 id="sync-review-title">{t("cloud.review")}</h2>
          {notice && <p role="status">{notice}</p>}
        </header>
        {binding && <dl className="repository-status-grid">
          <dt>{t("cloud.localFolder")}</dt><dd>{binding.workspaceRef}</dd>
          <dt>{t("cloud.account")}</dt>
          <dd>{repositoryProviderLabel(binding.provider)} · {status.account?.login ?? t("cloud.notConnected")}</dd>
          <dt>{t("cloud.repository")}</dt>
          <dd>{binding.baseUrl && <span>{binding.baseUrl} · </span>}{binding.owner}/{binding.repo}</dd>
          <dt>{t("cloud.branch")}</dt><dd>{binding.branch}</dd>
          <dt>{t("cloud.remoteFolder")}</dt><dd>{binding.remotePath || "/"}</dd>
        </dl>}
        {excludedPaths.length > 0 && (
          <details className="sync-plan">
            <summary>{t("cloud.excluded", { count: excludedPaths.length })}</summary>
            <ol>{excludedPaths.map(path => <li key={path}><bdi>{path}</bdi></li>)}</ol>
          </details>
        )}
        {changes.length > 0 ? <div className="sync-plan">
          <strong>{t("cloud.fileCount", { count: changes.length })}</strong>
          <ol aria-label={t("cloud.review")}>
            {changes.map(({ path, action }) => (
              <li key={path} data-action={action}>
                <span>{t(actionLabels[action])}</span>
                <div><bdi>{path}</bdi>
                  {copies.has(path) && <button type="button" aria-expanded={selected === path}
                    onClick={() => setSelected(selected === path ? "" : path)}>
                    {t(selected === path ? "cloud.hideComparison" : "cloud.compare")}
                  </button>}
                </div>
              </li>
            ))}
          </ol>
        </div> : !notice && !conflicts.length && <p>{t("cloud.noChanges")}</p>}
        {conflicts.length > 0 && !changes.length && !notice && <p role="alert">{conflicts.join(", ")}</p>}
        {conflicts.length > 0 && changes.some(change => change.action === "conflict") &&
          <p role="alert">{t("cloud.resolveConflict")}</p>}
        {comparison && <ConflictComparison copy={comparison} onCopy={onCopy} />}
        <footer>
          {canApply(status)
            ? <button type="button" onClick={onSync}>{t(confirm)}</button>
            : <button type="button" onClick={onCheck}>{t("cloud.checkAgain")}</button>}
          <button type="button" onClick={onClose}>{t("common.close")}</button>
        </footer>
      </div>
    </section>
  );
}
