import type { CSSProperties, RefObject } from "react";
import {
  APP_CANVAS_ZOOM_ENABLED, NORMAL_APP_ZOOM, clampCommittedZoom, clampInteractionZoom,
  dispatchAppZoomDebug, syncAppCanvasZoomDataset,
  type AppCanvasSize, type AppCanvasTransform, type ZoomAnchor,
} from "./appZoomRuntime";

export type ClientPoint = { x: number; y: number };
type CanvasNodes = {
  viewport: RefObject<HTMLDivElement | null>;
  spacer: RefObject<HTMLDivElement | null>;
  canvas: RefObject<HTMLDivElement | null>;
};

const EPSILON = 0.0005;
const origin = { scale: NORMAL_APP_ZOOM, x: 0, y: 0 };

function constrain(value: number, viewport: number, scaled: number) {
  const limit = viewport - scaled;
  return Math.max(Math.min(limit, 0), Math.min(Math.max(limit, 0), value));
}

function cssTransform({ x, y, scale }: AppCanvasTransform) {
  return `translate3d(${x}px, ${y}px, 0) scale(${scale})` as const;
}

/** Owns the transform between React renders. Document overflow never enlarges the canvas. */
export class ZoomCanvas {
  private current: AppCanvasTransform = origin;
  private zoom: number = NORMAL_APP_ZOOM;
  private prepared = false;

  constructor(private readonly nodes: CanvasNodes, private size: AppCanvasSize) {}

  get viewport() { return this.nodes.viewport.current; }
  get element() { return this.nodes.canvas.current; }
  get transform(): Readonly<AppCanvasTransform> { return this.current; }
  get scale() { return this.zoom; }
  get enlarged() { return this.zoom > NORMAL_APP_ZOOM + EPSILON; }

  renderStyle(size: AppCanvasSize) {
    const { x, y, scale } = this.current;
    const transformed = Math.abs(scale - NORMAL_APP_ZOOM) > EPSILON || Math.abs(x) > EPSILON || Math.abs(y) > EPSILON;
    return {
      left: "0px",
      top: "0px",
      width: APP_CANVAS_ZOOM_ENABLED ? `${size.width}px` : "100%",
      height: APP_CANVAS_ZOOM_ENABLED ? `${size.height}px` : "100%",
      transform: APP_CANVAS_ZOOM_ENABLED && transformed ? cssTransform({ x, y, scale: this.zoom }) : "none",
    } satisfies CSSProperties;
  }

  resize(size: AppCanvasSize) {
    this.size = size;
    this.apply(this.current, false);
  }

  private place() {
    const spacer = this.nodes.spacer.current;
    if (spacer) {
      spacer.style.width = "100%";
      spacer.style.height = "100%";
    }
    const canvas = this.element;
    if (canvas) {
      canvas.style.left = "0px";
      canvas.style.top = "0px";
      canvas.style.width = `${this.size.width}px`;
      canvas.style.height = `${this.size.height}px`;
      canvas.style.transformOrigin = "top left";
    }
  }

  prepare() {
    if (this.prepared) return;
    this.prepared = true;
    this.place();
  }

  center(): ClientPoint {
    const rect = this.viewport?.getBoundingClientRect();
    return rect
      ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  }

  anchorAt(point?: ClientPoint): ZoomAnchor | null {
    const viewport = this.viewport;
    if (!viewport) return null;
    const rect = viewport.getBoundingClientRect();
    const rawX = point && Number.isFinite(point.x) ? point.x - rect.left : viewport.clientWidth / 2;
    const rawY = point && Number.isFinite(point.y) ? point.y - rect.top : viewport.clientHeight / 2;
    const pointerX = Math.max(0, Math.min(rect.width, rawX));
    const pointerY = Math.max(0, Math.min(rect.height, rawY));
    return {
      pointerX, pointerY,
      canvasX: (pointerX - this.current.x) / this.zoom,
      canvasY: (pointerY - this.current.y) / this.zoom,
    };
  }

  private bounded({ x, y, scale }: AppCanvasTransform): AppCanvasTransform {
    const { width, height } = this.size;
    return {
      scale,
      x: constrain(x, this.viewport?.clientWidth ?? width, width * scale),
      y: constrain(y, this.viewport?.clientHeight ?? height, height * scale),
    };
  }

  private apply(transform: AppCanvasTransform, elastic: boolean) {
    const scale = elastic ? clampInteractionZoom(transform.scale) : clampCommittedZoom(transform.scale);
    const reset = !elastic && scale <= NORMAL_APP_ZOOM + EPSILON;
    this.current = reset ? { scale, x: 0, y: 0 } : this.bounded({ ...transform, scale });
    this.zoom = scale;
    syncAppCanvasZoomDataset(scale, elastic);
    if (!elastic) this.prepared = false;
    this.place();
    const viewport = this.viewport;
    if (viewport) {
      viewport.scrollLeft = 0;
      viewport.scrollTop = 0;
    }
    if (this.element) this.element.style.transform = reset ? "none" : cssTransform(this.current);
  }

  zoomTo(value: number, anchor: ZoomAnchor | null, elastic: boolean) {
    const scale = elastic ? clampInteractionZoom(value) : clampCommittedZoom(value);
    if (elastic) this.prepare();
    this.apply(anchor ? {
      scale,
      x: anchor.pointerX - anchor.canvasX * scale,
      y: anchor.pointerY - anchor.canvasY * scale,
    } : { ...this.current, scale }, elastic);
  }

  // Recomputing an anchor after the last frame causes a visible jump on release.
  commit() {
    const scale = clampCommittedZoom(this.zoom);
    this.prepared = false;
    if (!this.enlarged && this.viewport) this.zoomTo(NORMAL_APP_ZOOM, null, false);
    this.zoom = scale;
    syncAppCanvasZoomDataset(scale);
  }

  pan(deltaX: number, deltaY: number): boolean {
    const { x, y, scale } = this.current;
    if (scale <= NORMAL_APP_ZOOM + EPSILON) return false;
    const next = this.bounded({ scale, x: x - deltaX, y: y - deltaY });
    if (Math.abs(next.x - x) <= 0.01 && Math.abs(next.y - y) <= 0.01) return false;
    this.apply(next, true);
    return true;
  }

  debug(phase: string, extra: Record<string, string | number | boolean | undefined>) {
    dispatchAppZoomDebug(phase, {
      canvas: this.element, canvasSize: this.nodes.spacer.current, viewport: this.viewport,
      prepared: this.prepared, zoom: this.zoom,
      extra: {
        ...extra,
        transformScale: this.current.scale.toFixed(4),
        ...(phase === "inner-scroll-restore" ? {} : {
          transformX: Math.round(this.current.x),
          transformY: Math.round(this.current.y),
        }),
      },
    });
  }
}
