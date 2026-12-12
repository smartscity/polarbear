import { randomId } from "../../shared/platform/randomId";
import { snapshotDraftImages } from "../editor/draftImages";

export type DraftInput = {
  title: string;
  content: string;
  original?: { workspaceRoot: string; relativePath: string; revision?: string };
};
export type Draft = DraftInput & { id: string; updatedAt: number; sources: string[] };
type Snapshot = { draft: Draft; images: ReturnType<typeof snapshotDraftImages> };
type ImageBytes = { source: string; extension: string; type: string; bytes: ArrayBuffer };

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("polarbear.drafts", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("drafts", { keyPath: "id" });
      request.result.createObjectStore("images");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Draft storage is blocked"));
  });
}

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function write(db: IDBDatabase, changes: Map<string, Snapshot | null>, stored: Map<string, string[]>) {
  const updates = new Map<string, ImageBytes[]>();
  for (const [id, snapshot] of changes) {
    if (!snapshot || !snapshot.images.length) continue;
    const previous = stored.get(id);
    if (previous && previous.length === snapshot.images.length &&
        previous.every((source, i) => snapshot.images[i].source === source)) continue;
    // WebKit can reject clipboard File objects. Finish conversion before opening a transaction.
    const images = await Promise.all(snapshot.images.map(async ({ source, extension, blob }) =>
      ({ source, extension, type: blob.type, bytes: await blob.arrayBuffer() })));
    updates.set(id, images);
  }
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(["drafts", "images"], "readwrite");
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    const drafts = transaction.objectStore("drafts");
    const images = transaction.objectStore("images");
    try {
      for (const [id, snapshot] of changes) {
        if (snapshot) drafts.put(snapshot.draft);
        else drafts.delete(id);
        if (updates.has(id)) images.put(updates.get(id), id);
        else if (!snapshot || (!snapshot.images.length && stored.has(id))) images.delete(id);
      }
    } catch (error) {
      transaction.abort();
      reject(error);
    }
  });
  for (const [id, snapshot] of changes) {
    if (snapshot?.images.length) stored.set(id, snapshot.draft.sources);
    else stored.delete(id);
  }
}

/**
 * The desktop main window owns one journal. IndexedDB keys outlive tab IDs.
 * A saved or discarded tab only removes its own entry. Unclaimed entries survive.
 */
export class DraftJournal {
  private database?: Promise<IDBDatabase>;
  private tracked = new Map<string, Draft>();
  private pending = new Map<string, Snapshot | null>();
  private stored = new Map<string, string[]>();
  private writing?: Promise<void>;

  private open() {
    return this.database ??= openDatabase().catch(error => {
      this.database = undefined;
      throw error;
    });
  }

  async recoverable() {
    const db = await this.open();
    const entries: Draft[] = await read(db.transaction("drafts").objectStore("drafts").getAll());
    const current = new Set(Array.from(this.tracked.values(), draft => draft.id));
    return entries.filter(draft => !current.has(draft.id)).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async images(draft: Draft): Promise<ImageBytes[]> {
    if (!draft.sources.length) return [];
    const db = await this.open();
    const images: ImageBytes[] = await read(db.transaction("images").objectStore("images").get(draft.id));
    if (!images || draft.sources.some((source, i) => images[i]?.source !== source)) {
      throw new Error("Incomplete draft image data");
    }
    return images;
  }

  adopt(fileId: string, draft: Draft) {
    this.tracked.set(fileId, draft);
    if (draft.sources.length) this.stored.set(draft.id, draft.sources);
  }

  async discard(id: string) {
    this.pending.set(id, null);
    try {
      await this.flush();
    } catch (error) {
      if (this.pending.get(id) === null) this.pending.delete(id);
      throw error;
    }
  }

  async forgetTab(fileId: string) {
    const draft = this.tracked.get(fileId);
    if (!draft) return;
    await this.discard(draft.id);
    if (draft === this.tracked.get(fileId)) this.tracked.delete(fileId);
  }

  reconcile(inputs: Map<string, DraftInput>) {
    for (const [fileId, previous] of this.tracked) {
      if (inputs.has(fileId)) continue;
      this.pending.set(previous.id, null);
      this.tracked.delete(fileId);
    }
    for (const [fileId, input] of inputs) {
      const previous = this.tracked.get(fileId);
      if (previous && input.content === previous.content && input.title === previous.title &&
          input.original?.workspaceRoot === previous.original?.workspaceRoot &&
          input.original?.relativePath === previous.original?.relativePath &&
          input.original?.revision === previous.original?.revision) continue;
      const images = snapshotDraftImages(input.content);
      const draft = {
        ...input, id: previous?.id ?? randomId(), updatedAt: Date.now(),
        sources: images.map(image => image.source),
      };
      this.tracked.set(fileId, draft);
      this.pending.set(draft.id, { draft, images });
    }
    return this.flush();
  }

  private async drain() {
    try {
      const db = await this.open();
      while (this.pending.size) {
        const batch = this.pending;
        this.pending = new Map();
        try {
          await write(db, batch, this.stored);
        } catch (error) {
          // Retry failed changes without replacing newer edits or removals.
          for (const [key, value] of batch) if (!this.pending.has(key)) this.pending.set(key, value);
          throw error;
        }
      }
    } finally {
      this.writing = undefined;
    }
  }

  flush(): Promise<void> {
    if (this.writing) return this.writing;
    if (!this.pending.size) return Promise.resolve();
    return this.writing = this.drain();
  }
}
