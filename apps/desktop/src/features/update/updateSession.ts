export interface UpdatePackage {
  version: string;
  body?: string;
  download(onProgress: (received: number, total?: number) => void): Promise<void>;
  install(): Promise<void>;
  close(): Promise<void>;
}

export interface UpdatePort {
  configured(): Promise<boolean>;
  check(): Promise<UpdatePackage | null>;
  prepareInstall(): Promise<void>;
  restart(): Promise<void>;
}

export type UpdatePhase = "idle" | "unconfigured" | "checking" | "current" | "available"
  | "downloading" | "ready" | "preparing" | "installing" | "installed" | "restarting" | "error";
export type UpdateSnapshot = Readonly<{
  phase: UpdatePhase;
  version?: string;
  notes?: string;
  received?: number;
  total?: number;
  error?: string;
  installAfterDownload?: boolean;
}>;
export type SessionCloseGuard = (action: () => Promise<void>) => Promise<boolean>;

/** Owns one update resource and serializes automatic checks and user-triggered updates. */
export class UpdateSession {
  private snapshot: UpdateSnapshot = { phase: "idle" };
  private listeners = new Set<() => void>();
  private update: UpdatePackage | null = null;
  private generation = 0;
  private checkedAt = 0;
  get lastCheckAt() { return this.checkedAt; }

  constructor(private readonly port: UpdatePort) {}

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(snapshot: UpdateSnapshot) {
    this.snapshot = snapshot;
    this.listeners.forEach((listener) => listener());
  }

  private fail(error: unknown, phase: UpdatePhase = "error") {
    this.publish({ ...this.snapshot, phase, error: error instanceof Error ? error.message : String(error) });
  }

  async check() {
    if (!["idle", "current", "unconfigured", "error", "available", "ready"].includes(this.snapshot.phase)) return;
    this.checkedAt = Date.now();
    const generation = ++this.generation;
    const previous = this.update;
    this.update = null;
    this.publish({ phase: "checking" });
    try {
      await previous?.close();
      if (generation !== this.generation) return;
      const configured = await this.port.configured();
      if (generation !== this.generation) return;
      if (!configured) { this.publish({ phase: "unconfigured" }); return; }
      const update = await this.port.check();
      if (generation !== this.generation) { await update?.close(); return; }
      this.update = update;
      this.publish(update ? { phase: "available", version: update.version, notes: update.body } : { phase: "current" });
    } catch (error) {
      if (generation === this.generation) this.fail(error);
    }
  }

  deferInstall() {
    if (this.snapshot.phase === "downloading") this.publish({ ...this.snapshot, installAfterDownload: false });
  }

  async download(installGuard?: SessionCloseGuard) {
    if (this.snapshot.phase !== "available" || !this.update) return;
    const generation = this.generation;
    const update = this.update;
    this.publish({ ...this.snapshot, phase: "downloading", installAfterDownload: Boolean(installGuard), error: undefined, received: 0, total: undefined });
    try {
      await update.download((received, total) => {
        if (generation === this.generation && this.snapshot.phase === "downloading") this.publish({ ...this.snapshot, received, total });
      });
      if (generation !== this.generation) return;
      const shouldInstall = this.snapshot.installAfterDownload;
      this.publish({ ...this.snapshot, phase: "ready", installAfterDownload: false });
      if (shouldInstall && installGuard) await this.install(installGuard);
    } catch (error) {
      if (generation === this.generation) this.fail(error, "available");
    } finally {
      if (generation !== this.generation) await update.close().catch(() => {});
    }
  }

  async install(guard: SessionCloseGuard) {
    if (this.snapshot.phase !== "ready" || !this.update) return;
    const update = this.update;
    this.publish({ ...this.snapshot, phase: "preparing", error: undefined });
    let installing = false;
    let installed = false;
    try {
      const completed = await guard(async () => {
        await this.port.prepareInstall();
        this.publish({ ...this.snapshot, phase: "installing" });
        installing = true;
        await update.install();
        installed = true;
        this.publish({ ...this.snapshot, phase: "restarting" });
        await this.port.restart();
      });
      this.publish({ ...this.snapshot, phase: completed ? "installed" : "ready" });
    } catch (error) {
      // A failed restart must never apply an already installed package a second time.
      this.fail(error, installed ? "installed" : installing ? "error" : "ready");
    }
  }

  async restart(guard: SessionCloseGuard) {
    if (this.snapshot.phase !== "installed") return;
    this.publish({ ...this.snapshot, phase: "preparing", error: undefined });
    try {
      await guard(async () => {
        await this.port.prepareInstall();
        this.publish({ ...this.snapshot, phase: "restarting" });
        await this.port.restart();
      });
      this.publish({ ...this.snapshot, phase: "installed" });
    } catch (error) { this.fail(error, "installed"); }
  }

  dispose() {
    ++this.generation;
    const update = this.update;
    this.update = null;
    this.publish({ phase: "idle" });
    void update?.close().catch(() => { /* The webview also releases its native resources on exit. */ });
  }
}
