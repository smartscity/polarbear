import { useCallback, type SetStateAction } from "react";
import { DocumentEditorHistory } from "../editor/documentEditorHistory";
import { useImmediateSessionState } from "./useImmediateSessionState";

/** Own history for exactly the lifetime of each open tab, including inactive tabs. */
export function useEditorTabs(initialId: string) {
  const [histories, setHistories, historiesRef] = useImmediateSessionState(
    () => new Map([[initialId, new DocumentEditorHistory()]]),
  );
  const [openFileIds, projectIds, openFileIdsRef] = useImmediateSessionState([initialId]);

  const setOpenFileIds = useCallback((update: SetStateAction<string[]>) => {
    projectIds(update);
    setHistories(previous => new Map(openFileIdsRef.current.map(id => [
      id, previous.get(id) ?? new DocumentEditorHistory(),
    ])));
  }, [projectIds, openFileIdsRef, setHistories]);

  const resetEditor = useCallback((id: string) => {
    setHistories(previous => new Map(previous).set(id, new DocumentEditorHistory()));
  }, [setHistories]);

  const transferEditor = useCallback((from: string, to: string) => {
    const history = historiesRef.current.get(from);
    if (history && from !== to) setHistories(previous => new Map(previous).set(to, history));
  }, [historiesRef, setHistories]);

  return { openFileIds, openFileIdsRef, setOpenFileIds, histories, historiesRef, resetEditor, transferEditor };
}
