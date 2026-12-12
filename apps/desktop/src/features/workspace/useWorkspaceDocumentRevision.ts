import { useEffect, useRef } from "react";
import { getMarkdownFileRevision } from "./tauriWorkspaceAdapter";
import type { DocumentReloadResult } from "./documentReadRequests";
import { WORKSPACE_CONFIG } from "./workspaceConfig";

export type WorkspaceDocumentRevisionTarget = {
  fileId: string;
  relativePath: string;
  /** Resets the metadata watch baseline after Polarbear saves or reloads the file. */
  revision: string;
  workspaceRoot: string;
};

type WorkspaceDocumentRevisionOptions = {
  document: WorkspaceDocumentRevisionTarget | null;
  identity?: object;
  onChanged: (document: WorkspaceDocumentRevisionTarget) => void | Promise<DocumentReloadResult>;
  onMissing: (document: WorkspaceDocumentRevisionTarget) => void;
};

export function useWorkspaceDocumentRevision({
  document: target,
  identity,
  onChanged,
  onMissing,
}: WorkspaceDocumentRevisionOptions): void {
  const observations = useRef(new WeakMap<object, { revision: string; token: string }>());
  const onChangedRef = useRef(onChanged);
  const onMissingRef = useRef(onMissing);
  onChangedRef.current = onChanged;
  onMissingRef.current = onMissing;

  useEffect(() => {
    if (!target) {
      return;
    }

    let disposed = false;
    let checking = false;
    let missingReported = false;
    const instance = identity ?? target;
    let activating = true;
    const checkRevision = async () => {
      if (disposed || checking || window.document.visibilityState !== "visible") {
        return;
      }

      checking = true;
      try {
        const fileState = await getMarkdownFileRevision({
          includeRevision: activating,
          workspaceRoot: target.workspaceRoot,
          relativePath: target.relativePath,
        });
        if (disposed) return;
        if (!fileState.exists) {
          if (!missingReported) {
            missingReported = true;
            onMissingRef.current(target);
          }
          return;
        }

        missingReported = false;
        const watchToken = fileState.watchToken;
        if (!watchToken) {
          return;
        }

        // Keep metadata for inactive tabs, including hosts that only provide a watch token.
        // A fresh content revision takes precedence over a timestamp on reactivation.
        const previous = observations.current.get(instance);
        const changed = typeof fileState.revision === "string"
          ? fileState.revision !== target.revision
          : previous?.revision === target.revision && previous.token !== watchToken;
        if (changed) {
          const result = await onChangedRef.current(target);
          if (disposed || result?.status === "failed" || result?.status === "superseded") return;
        }
        activating = false;
        observations.current.set(instance, { revision: target.revision, token: watchToken });
      } catch {
        // The save contract still protects content if an external delete or permission change occurs.
      } finally {
        checking = false;
      }
    };

    void checkRevision();
    const intervalId = window.setInterval(
      () => void checkRevision(),
      WORKSPACE_CONFIG.documentRevisionCheckIntervalMs,
    );

    return () => {
      disposed = true;
      window.clearInterval(intervalId);
    };
  }, [target, identity]);
}
