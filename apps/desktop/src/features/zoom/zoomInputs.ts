import {
  NATIVE_PINCH_SCALE_SENSITIVITY, NATIVE_PINCH_ZOOM_SENSITIVITY,
  WHEEL_ZOOM_DELTA_LIMIT, WHEEL_ZOOM_SENSITIVITY, consumeAppZoomWheelEvent, isAppZoomWheelEvent,
  isNativePinchEndPhase, shouldIgnoreAppZoomEvent, type NativePinchPayload,
} from "./appZoomRuntime";
import { subscribeNativePinch } from "./tauriZoomAdapter";
import type { ZoomCanvas } from "./zoomCanvas";
import type { ZoomGestures } from "./zoomGestures";
import type { ZoomScroll } from "./zoomScroll";

function finite(value?: number) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function pinchScale(base: number, detail: NativePinchPayload) {
  const delta = finite(detail.delta) ?? finite(detail.magnification) ?? 0;
  if (Math.abs(delta) > 0.000001) return base * Math.exp(delta * NATIVE_PINCH_ZOOM_SENSITIVITY);
  const scale = finite(detail.scale);
  return scale && scale > 0 ? base * Math.pow(scale, NATIVE_PINCH_SCALE_SENSITIVITY) : base;
}

/** Wheel and native input share one scheduler. Ordinary scrolling belongs to the editor at 100%. */
export function subscribeZoomInputs(
  canvas: ZoomCanvas, scroll: ZoomScroll, gestures: ZoomGestures, onError: () => void,
) {
  const wheel = (event: WheelEvent) => {
    if (shouldIgnoreAppZoomEvent(event)) return;
    const suppress = gestures.suppressWheel;
    if (!isAppZoomWheelEvent(event)) {
      if (suppress || gestures.interacting) scroll.restore();
      else if (canvas.enlarged) scroll.pan(event);
      else return;
      consumeAppZoomWheelEvent(event);
      return;
    }

    consumeAppZoomWheelEvent(event);
    if (suppress) return;
    const delta = Math.max(-WHEEL_ZOOM_DELTA_LIMIT, Math.min(WHEEL_ZOOM_DELTA_LIMIT, event.deltaY));
    gestures.update(gestures.baseScale * Math.exp(-delta * WHEEL_ZOOM_SENSITIVITY), {
      x: event.clientX, y: event.clientY,
    });
  };

  const pinch = (detail: NativePinchPayload) => {
    if (document.querySelector(".image-viewer-overlay")) return;
    const center = canvas.center();
    const point = { x: finite(detail.x) ?? center.x, y: finite(detail.y) ?? center.y };
    const ended = isNativePinchEndPhase(detail.phase) || isNativePinchEndPhase(detail.state);
    gestures.nativeInput(point, ended ? undefined : pinchScale(gestures.baseScale, detail));
  };

  const move = (event: PointerEvent) => gestures.rememberPointer({ x: event.clientX, y: event.clientY });
  const trackScroll = (event: Event) => scroll.onScroll(event.target, gestures.interacting);
  window.addEventListener("pointermove", move, { capture: true, passive: true });
  window.addEventListener("wheel", wheel, { capture: true, passive: false });
  const stopPinch = subscribeNativePinch(pinch, onError);
  document.addEventListener("scroll", trackScroll, { capture: true, passive: true });
  return () => {
    window.removeEventListener("pointermove", move, { capture: true });
    window.removeEventListener("wheel", wheel, { capture: true });
    stopPinch();
    document.removeEventListener("scroll", trackScroll, { capture: true });
  };
}
