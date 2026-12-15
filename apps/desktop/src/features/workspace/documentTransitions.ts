/** Project a successful save onto the latest buffer, including edits made during IPC. */
export function projectSavedBuffer(savedContent: string, current: string, materialize: (text: string) => string) {
  const content = materialize(current);
  return { content, savedContent, dirty: content !== savedContent };
}

/** Save As may have changed the ID since the user requested a close. */
export function planTabClose(open: readonly string[], activeId: string, requestedId: string, savedId: string) {
  const closed = new Set([requestedId, savedId]);
  const index = Math.max(0, open.findIndex(id => closed.has(id)));
  const remaining = open.filter(id => !closed.has(id));
  const next = closed.has(activeId) ? remaining[Math.min(index, remaining.length - 1)] ?? "" : activeId;
  return { closed, next };
}

/** Discard approval covers exactly the dirty documents and text shown at the prompt. */
export function canDiscardEdits(
  approved: ReadonlyMap<string, string | undefined>, dirty: ReadonlySet<string>, content: (id: string) => string | undefined,
) {
  if (approved.size !== dirty.size) return false;
  for (const [id, before] of approved) {
    if (!dirty.has(id) || content(id) !== before) return false;
  }
  return true;
}
