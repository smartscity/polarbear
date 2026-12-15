import { APP_EVENTS } from "../../shared/events/appEvents";
import {
  APP_ZOOM_SCROLL_LOCK_MS, NORMAL_APP_ZOOM, resolveScrollableElementFromTarget,
  setAppCanvasZoomingDataset, type InnerScrollLock,
} from "./appZoomRuntime";
import type { ClientPoint, ZoomCanvas } from "./zoomCanvas";

type CursorPlacement = {
  when: number;
  eventType: string;
  cursorPos: number;
  pointer: ClientPoint;
  before: InnerScrollLock;
  afterDispatch: InnerScrollLock;
};

function position(element: HTMLElement): InnerScrollLock {
  return { left: element.scrollLeft, top: element.scrollTop };
}

function coordinates(left: number, top: number) {
  return `${Math.round(left)},${Math.round(top)}`;
}

/** Protect inner scroll positions while the canvas moves, then track deliberate scrolls. */
export class ZoomScroll {
  private readonly positions = new Map<HTMLElement, InnerScrollLock>();
  private unlockTimer: number | null = null;
  private lockedUntil = 0;
  private lastRestoreLog = 0;
  private cursor: CursorPlacement | null = null;

  constructor(private readonly canvas: ZoomCanvas) {}

  get locked() { return Date.now() < this.lockedUntil; }
  get count() { return this.positions.size; }

  private capture() {
    for (const element of this.positions.keys()) {
      if (!element.isConnected) this.positions.delete(element);
    }
    const scrollers = this.canvas.element?.querySelectorAll(".cm-scroller, .markdown-preview, .workspace-tree-shell");
    for (const element of scrollers ?? []) {
      if (element instanceof HTMLElement && !this.positions.has(element)) {
        this.positions.set(element, position(element));
      }
    }
  }

  restore() {
    let restoredCount = 0;
    let liveBefore = "";
    let liveAfter = "";
    for (const [element, saved] of this.positions) {
      if (!element.isConnected) {
        this.positions.delete(element);
        continue;
      }
      const live = element.matches(".typora-live-editor-pane .cm-scroller");
      if (live) liveBefore = coordinates(element.scrollLeft, element.scrollTop);
      if (Math.abs(element.scrollLeft - saved.left) > 0.5) {
        element.scrollLeft = saved.left;
        restoredCount++;
      }
      if (Math.abs(element.scrollTop - saved.top) > 0.5) {
        element.scrollTop = saved.top;
        restoredCount++;
      }
      if (live) liveAfter = coordinates(element.scrollLeft, element.scrollTop);
    }
    const now = Date.now();
    if (restoredCount && now - this.lastRestoreLog > 120) {
      this.lastRestoreLog = now;
      const cursor = this.cursor;
      this.canvas.debug("inner-scroll-restore", {
        innerLocks: this.count,
        lastCursorAgeMs: cursor ? Math.round(now - cursor.when) : "n/a",
        lastCursorEvent: cursor?.eventType ?? "n/a",
        lastCursorPos: cursor?.cursorPos ?? "n/a",
        lastCursorRaw: cursor ? coordinates(cursor.pointer.x, cursor.pointer.y) : "n/a",
        lastCursorAdjusted: cursor ? coordinates(cursor.pointer.x, cursor.pointer.y) : "n/a",
        lastCursorScrollBefore: cursor ? coordinates(cursor.before.left, cursor.before.top) : "n/a",
        lastCursorScrollAfterDispatch: cursor ? coordinates(cursor.afterDispatch.left, cursor.afterDispatch.top) : "n/a",
        liveAfter, liveBefore, restoredCount,
      });
    }
  }

  onScroll(target: EventTarget | null, interacting: boolean) {
    if (!(target instanceof HTMLElement) || !this.positions.has(target)) return;
    if (interacting) this.restore();
    else if (this.canvas.enlarged) this.positions.set(target, position(target));
  }

  pan({ target, deltaX, deltaY }: WheelEvent) {
    this.capture();
    if (!this.canvas.pan(deltaX, deltaY)) {
      const element = resolveScrollableElementFromTarget(target);
      if (element) {
        const { left, top } = position(element);
        element.scrollLeft += deltaX;
        element.scrollTop += deltaY;
        if (Math.abs(element.scrollLeft - left) > 0.5 || Math.abs(element.scrollTop - top) > 0.5) {
          this.positions.set(element, position(element));
        }
      }
    }
    this.restore();
  }

  afterFocus(element: HTMLElement, cursor: CursorPlacement) {
    this.cursor = cursor;
    const { left, top } = cursor.before;
    if (element.scrollTop !== top || element.scrollLeft !== left) {
      element.scrollTop = top;
      element.scrollLeft = left;
      this.positions.set(element, { left, top });
    }
  }

  lock() {
    this.lockedUntil = Math.max(this.lockedUntil, Date.now() + APP_ZOOM_SCROLL_LOCK_MS);
    setAppCanvasZoomingDataset(true);
    this.capture();
    this.restore();
    if (this.unlockTimer !== null) window.clearTimeout(this.unlockTimer);
    this.unlockTimer = window.setTimeout(() => {
      if (this.locked) return;
      this.unlockTimer = null;
      const enlarged = this.canvas.enlarged;
      if (enlarged) setAppCanvasZoomingDataset(true);
      else this.canvas.zoomTo(NORMAL_APP_ZOOM, null, false);
      this.restore();
      if (!enlarged) this.positions.clear();
      this.canvas.debug("unlock", {
        appCanvasZooming: document.documentElement.dataset.appCanvasZooming ?? "false",
        innerLocks: this.count,
      });
      setAppCanvasZoomingDataset(enlarged);
      if (!enlarged) window.dispatchEvent(new CustomEvent(APP_EVENTS.appCanvasZoomSettled));
    }, APP_ZOOM_SCROLL_LOCK_MS + 40);
  }

  cancelUnlock() {
    if (this.unlockTimer !== null) window.clearTimeout(this.unlockTimer);
    this.unlockTimer = null;
    this.lockedUntil = 0;
  }

  afterCommand() {
    if (this.canvas.enlarged) this.capture();
    this.restore();
    if (!this.canvas.enlarged) this.positions.clear();
    setAppCanvasZoomingDataset(this.canvas.enlarged);
  }

  dispose() {
    this.cancelUnlock();
    this.positions.clear();
    this.cursor = null;
    setAppCanvasZoomingDataset(false);
  }
}
