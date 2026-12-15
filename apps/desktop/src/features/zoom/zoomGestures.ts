import {
  APP_ZOOM_STEP, MIN_COMMITTED_APP_ZOOM, NATIVE_GESTURE_WHEEL_SUPPRESS_MS, NORMAL_APP_ZOOM,
  ZOOM_SETTLE_DELAY_MS, ZOOM_SNAP_DURATION_MS, clampCommittedZoom, clampInteractionZoom,
  type ZoomAnchor,
} from "./appZoomRuntime";
import type { ClientPoint, ZoomCanvas } from "./zoomCanvas";
import type { ZoomScroll } from "./zoomScroll";

export type ZoomCommand = "in" | "out" | "reset";

/** A gesture keeps its initial anchor while frame updates accumulate around it. */
export class ZoomGestures {
  private frame = 0;
  private snap = 0;
  private settleTimer: number | null = null;
  private anchor: ZoomAnchor | null = null;
  private pendingScale: number = NORMAL_APP_ZOOM;
  private pendingPoint?: ClientPoint;
  private lastNativeAt = 0;
  private pointer?: ClientPoint;

  constructor(private readonly canvas: ZoomCanvas, private readonly scroll: ZoomScroll) {}

  get animating() { return !!(this.anchor || this.frame || this.snap); }
  get interacting() { return this.scroll.locked || this.animating || this.settleTimer !== null; }
  get suppressWheel() { return Date.now() - this.lastNativeAt < NATIVE_GESTURE_WHEEL_SUPPRESS_MS; }
  get baseScale() { return this.frame ? this.pendingScale : this.canvas.scale; }

  rememberPointer(point: ClientPoint) { this.pointer = point; }

  nativeInput(point: ClientPoint, scale?: number) {
    this.lastNativeAt = Date.now();
    if (scale === undefined) {
      this.scroll.lock();
      this.scheduleSettle(point);
    } else {
      this.update(scale, point);
    }
  }

  update(scale: number, point: ClientPoint) {
    this.canvas.prepare();
    this.scroll.lock();
    this.cancelSnap();
    this.pendingScale = clampInteractionZoom(scale);
    this.pendingPoint = point;
    this.anchor ??= this.canvas.anchorAt(point);
    if (!this.frame) this.frame = window.requestAnimationFrame(() => this.applyPendingFrame());
    this.scheduleSettle(point);
  }

  private applyPendingFrame() {
    this.frame = 0;
    this.canvas.zoomTo(this.pendingScale, this.anchor ?? this.canvas.anchorAt(this.pendingPoint), true);
  }

  private scheduleSettle(point: ClientPoint) {
    if (this.settleTimer !== null) window.clearTimeout(this.settleTimer);
    this.settleTimer = window.setTimeout(() => {
      this.settleTimer = null;
      this.settle(point);
    }, ZOOM_SETTLE_DELAY_MS);
  }

  private settle(point: ClientPoint) {
    this.scroll.lock();
    if (!this.canvas.viewport) {
      this.canvas.commit();
      this.anchor = null;
      return;
    }

    // Timers can run ahead of a queued frame in a background WebView.
    const flushedPendingFrame = !!this.frame;
    if (this.frame) {
      window.cancelAnimationFrame(this.frame);
      this.applyPendingFrame();
    }
    const reset = this.canvas.scale < MIN_COMMITTED_APP_ZOOM;
    this.canvas.debug(reset ? "settle-before-reset" : "settle-before", {
      flushedPendingFrame, innerLocks: this.scroll.count, keepTransform: reset ? undefined : true,
      pendingZoom: this.pendingScale.toFixed(4),
    });
    if (reset) {
      this.snapBack(this.anchor ?? this.canvas.anchorAt(point));
    } else {
      this.canvas.commit();
      this.canvas.debug("settle-after", { innerLocks: this.scroll.count, keepTransform: true });
    }
    this.anchor = null;
  }

  private cancelSnap() {
    if (this.snap) window.cancelAnimationFrame(this.snap);
    this.snap = 0;
  }

  private snapBack(anchor: ZoomAnchor | null) {
    const start = this.canvas.scale;
    const startTime = performance.now();
    this.scroll.lock();
    this.cancelSnap();
    const runFrame = (now: number) => {
      this.scroll.lock();
      const progress = Math.min(1, (now - startTime) / ZOOM_SNAP_DURATION_MS);
      const eased = 1 - Math.pow(1 - progress, 3);
      this.canvas.zoomTo(start + (NORMAL_APP_ZOOM - start) * eased, anchor, true);
      if (progress < 1) {
        this.snap = window.requestAnimationFrame(runFrame);
      } else {
        this.snap = 0;
        this.canvas.zoomTo(NORMAL_APP_ZOOM, anchor, false);
      }
    };
    this.snap = window.requestAnimationFrame(runFrame);
  }

  private cancelGesture() {
    this.cancelSnap();
    if (this.frame) window.cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.settleTimer !== null) window.clearTimeout(this.settleTimer);
    this.settleTimer = null;
    this.pendingPoint = undefined;
    this.anchor = null;
    this.lastNativeAt = 0;
  }

  command(action: ZoomCommand): number {
    this.cancelGesture();
    this.scroll.cancelUnlock();
    const next = action === "reset" ? NORMAL_APP_ZOOM : this.canvas.scale + (action === "in" ? APP_ZOOM_STEP : -APP_ZOOM_STEP);
    const zoom = clampCommittedZoom(next);
    this.canvas.zoomTo(zoom, this.canvas.anchorAt(this.pointer ?? this.canvas.center()), false);
    this.scroll.afterCommand();
    return zoom;
  }

  dispose() {
    this.cancelGesture();
    this.pointer = undefined;
    this.scroll.dispose();
  }
}
