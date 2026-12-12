import type { UpdateSession } from "./updateSession";

const HOUR = 3_600_000;
const RETRY_DELAY = 15 * 60_000;

/** Only the main application mounts this scheduler. Never replace a pending user operation. */
export function scheduleUpdateChecks(session: UpdateSession) {
  const startup = Date.now() + 1_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    const { phase, version } = session.getSnapshot();
    if (document.hidden || navigator.onLine === false || version) return;
    let due: number;
    if (phase === "idle") due = startup;
    else if (phase === "current") due = session.lastCheckAt + 6 * HOUR;
    else if (phase === "error") due = session.lastCheckAt + RETRY_DELAY;
    else return;
    timer = setTimeout(() => {
      if (!document.hidden && navigator.onLine !== false) void session.check();
    }, Math.max(0, due - Date.now()));
  };
  const unsubscribe = session.subscribe(schedule);
  window.addEventListener("online", schedule);
  window.addEventListener("focus", schedule);
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return () => {
    unsubscribe();
    clearTimeout(timer);
    window.removeEventListener("online", schedule);
    window.removeEventListener("focus", schedule);
    document.removeEventListener("visibilitychange", schedule);
  };
}
