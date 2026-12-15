import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { DocumentNavigation } from "./documentNavigation";
import { WorkspacePathMutations } from "./workspacePathMutations";

export type SessionStatus = Dispatch<SetStateAction<string>>;
export type DocumentOperations = ReturnType<typeof useDocumentOperations>;

/** Coordinate pending native actions across navigation, saving, path changes and final shutdown. */
export function useDocumentOperations(status: SessionStatus) {
  const { t } = useI18n();
  const [navigation] = useState(() => new DocumentNavigation());
  const [paths] = useState(() => new WorkspacePathMutations());
  const saving = useRef(new Set<string>());
  const closing = useRef(false);
  const [sessionClosing, projectClosing] = useState(false);
  useEffect(() => () => navigation.invalidate(), [navigation]);

  const blocked = () => {
    if (closing.current) return true;
    if (!paths.isBusy()) return false;
    status(t("status.workspaceOperationBusy"));
    return true;
  };

  const beginSave = (id: string) => {
    if (blocked() || saving.current.has(id)) return null;
    saving.current.add(id);
    return () => saving.current.delete(id);
  };

  const setClosing = (value: boolean) => {
    closing.current = value;
    projectClosing(value);
  };

  return {
    navigation, paths, status, blocked, beginSave,
    isSaving: (id?: string) => id === undefined ? saving.current.size > 0 : saving.current.has(id),
    sessionClosing, setClosing, isClosing: () => closing.current,
  };
}
