import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleUpdateChecks } from "./automaticChecks";
import { UpdateSession, type UpdatePackage } from "./updateSession";

const minute = 60_000;
function fixture() {
  const update: UpdatePackage = {
    version: "1.0.1", download: vi.fn(async () => {}), install: vi.fn(async () => {}), close: vi.fn(async () => {}),
  };
  const port = {
    configured: vi.fn(async () => true),
    check: vi.fn(async (): Promise<UpdatePackage | null> => update),
    prepareInstall: vi.fn(async () => {}),
    restart: vi.fn(async () => {}),
  };
  const session = new UpdateSession(port);
  return { session, port, update };
}
const accept = async (action: () => Promise<void>) => { await action(); return true; };

describe("background discovery and one-click updates", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal("navigator", { onLine: true });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("survives Strict Mode, refreshes a current version and leaves verified packages alone", async () => {
    const { session, update, port } = fixture();
    port.check.mockResolvedValueOnce(null);
    scheduleUpdateChecks(session)();
    const stop = scheduleUpdateChecks(session);
    await vi.advanceTimersByTimeAsync(1000);
    expect(port.check).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(6 * 60 * minute);
    expect(port.check).toHaveBeenCalledTimes(2);
    expect(update.download).not.toHaveBeenCalled();
    await session.download();
    await vi.advanceTimersByTimeAsync(12 * 60 * minute);
    expect(update.close).not.toHaveBeenCalled();
    expect(update.install).not.toHaveBeenCalled();
    expect(session.getSnapshot().phase).toBe("ready");
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for connectivity, backs off failures and unsubscribes on opt-out", async () => {
    const { session, port } = fixture();
    port.check.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(null);
    Object.assign(navigator, { onLine: false });
    const stop = scheduleUpdateChecks(session);
    await vi.advanceTimersByTimeAsync(minute);
    expect(port.check).not.toHaveBeenCalled();
    Object.assign(navigator, { onLine: true });
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(14 * minute);
    expect(port.check).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(minute);
    expect(port.check).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(7 * 60 * minute);
    window.dispatchEvent(new Event("focus"));
    expect(port.check).toHaveBeenCalledTimes(2);
  });

  it("defers installation when requested during a download and reuses verified bytes", async () => {
    const { session, update } = fixture();
    await session.check();
    const pending = session.download(accept);
    session.deferInstall();
    await pending;
    expect(update.install).not.toHaveBeenCalled();
    await session.install(accept);
    expect(update.download).toHaveBeenCalledTimes(1);
    expect(update.install).toHaveBeenCalledTimes(1);
  });

  it("retains the download until the user finishes live capture", async () => {
    const { session, update, port } = fixture();
    await session.check();
    port.prepareInstall.mockRejectedValueOnce("captionActive");
    await session.download(accept);
    expect(session.getSnapshot()).toMatchObject({ phase: "ready", error: "captionActive" });
    expect(update.install).not.toHaveBeenCalled();
    await session.install(accept);
    expect(update.download).toHaveBeenCalledTimes(1);
    expect(port.restart).toHaveBeenCalledTimes(1);
  });
});
