import { describe, expect, it, vi } from "vitest";
import { UpdateSession, type UpdatePackage, type UpdatePort } from "./updateSession";

function fixture() {
  const update: UpdatePackage = { version: "1.2.0", body: "Release notes", download: vi.fn(async (progress) => { progress(12, 24); }), install: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const port: UpdatePort = { configured: vi.fn(async () => true), check: vi.fn(async () => update), prepareInstall: vi.fn(async () => {}), restart: vi.fn(async () => {}) };
  return { update, port, session: new UpdateSession(port) };
}
const accept = async (action: () => Promise<void>) => { await action(); return true; };

describe("application update lifecycle", () => {
  it("does not contact the network before a click or in an unconfigured build", async () => {
    const { session, port } = fixture();
    expect(port.configured).not.toHaveBeenCalled();
    vi.mocked(port.configured).mockResolvedValue(false);
    await session.check();
    expect(session.getSnapshot().phase).toBe("unconfigured");
    expect(port.check).not.toHaveBeenCalled();
  });
  it("serializes checks and releases the replaced update resource", async () => {
    const { session, port, update } = fixture();
    await Promise.all([session.check(), session.check()]);
    expect(port.check).toHaveBeenCalledTimes(1);
    vi.mocked(port.check).mockResolvedValue(null);
    await session.check();
    expect(update.close).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().phase).toBe("current");
  });
  it("downloads separately and honors a cancelled document save without installing", async () => {
    const { session, port, update } = fixture();
    await session.check();
    await Promise.all([session.download(), session.download()]);
    expect(update.download).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot()).toMatchObject({ phase: "ready", received: 12, total: 24 });
    await session.install(async () => false);
    expect(session.getSnapshot().phase).toBe("ready");
    expect(port.prepareInstall).not.toHaveBeenCalled();
    expect(update.install).not.toHaveBeenCalled();
  });
  it("only installs after the session guard and native shutdown preparation", async () => {
    const { session, update, port } = fixture();
    const events: string[] = [];
    vi.mocked(port.prepareInstall).mockImplementation(async () => { events.push("prepare"); });
    vi.mocked(update.install).mockImplementation(async () => { events.push("install"); });
    vi.mocked(port.restart).mockImplementation(async () => { events.push("restart"); });
    await session.check(); await session.download();
    await Promise.all([session.install(async action => { events.push("saved"); return accept(action); }), session.install(accept)]);
    expect(events).toEqual(["saved", "prepare", "install", "restart"]);
  });
  it("does not install after a failed save or native preparation", async () => {
    const { session, update, port } = fixture();
    await session.check(); await session.download();
    await session.install(async () => { throw new Error("Save failed"); });
    expect(update.install).not.toHaveBeenCalled();
    await session.check(); await session.download();
    vi.mocked(port.prepareInstall).mockRejectedValue(new Error("Recording is still active"));
    await session.install(accept);
    expect(update.install).not.toHaveBeenCalled();
  });
  it("retries a failed download and never installs unverified bytes", async () => {
    const { session, update } = fixture();
    vi.mocked(update.download).mockRejectedValueOnce(new Error("Signature verification failed"));
    await session.check(); await session.download(); await session.install(accept);
    expect(session.getSnapshot()).toMatchObject({ phase: "available", error: "Signature verification failed" });
    expect(update.install).not.toHaveBeenCalled();
    await session.download();
    expect(session.getSnapshot().phase).toBe("ready");
  });
  it("retains installed state after restart failure and never reinstalls", async () => {
    const { session, update, port } = fixture();
    vi.mocked(port.restart).mockRejectedValueOnce(new Error("Restart failed"));
    await session.check(); await session.download(); await session.install(accept);
    expect(session.getSnapshot().phase).toBe("installed");
    await session.check(); await session.install(accept); await session.restart(accept);
    expect(update.install).toHaveBeenCalledTimes(1);
    expect(port.restart).toHaveBeenCalledTimes(2);
  });
  it("does not restart after an installation failure", async () => {
    const { session, update, port } = fixture();
    vi.mocked(update.install).mockRejectedValue(new Error("Read-only application directory"));
    await session.check(); await session.download(); await session.install(accept);
    expect(session.getSnapshot().phase).toBe("error");
    expect(port.restart).not.toHaveBeenCalled();
  });
  it("releases a late response after disposal", async () => {
    const { session, update, port } = fixture();
    let finish!: (value: UpdatePackage) => void;
    vi.mocked(port.check).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const pending = session.check();
    await vi.waitFor(() => expect(finish).toBeDefined());
    session.dispose(); finish(update); await pending;
    expect(update.close).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().phase).toBe("idle");
  });
});
