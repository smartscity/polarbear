import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { EditorView } from "@codemirror/view";
import { APP_EVENTS } from "../../shared/events/appEvents";
import { APP_ZOOM_CONFIG as config } from "./appZoomConfig";
import { subscribeNativePinch } from "./tauriZoomAdapter";
import { ZoomCanvas } from "./zoomCanvas";
import { subscribeZoomEditorPointer } from "./zoomEditorPointer";
import { ZoomGestures } from "./zoomGestures";
import { subscribeZoomInputs } from "./zoomInputs";
import { ZoomScroll } from "./zoomScroll";

vi.mock("./tauriZoomAdapter", () => ({ subscribeNativePinch: vi.fn() }));

class ElementStub extends EventTarget {
  style = {};
  scrollTop = 0;
  scrollLeft = 0;
  clientWidth = 800;
  clientHeight = 600;
  isConnected = true;
  children: ElementStub[] = [];
  contains(target: unknown) { return target === this || this.children.includes(target as ElementStub); }
  closest(selector: string) { return selector.startsWith(".cm-") ? this : null; }
  matches() { return false; }
  querySelectorAll() { return this.children; }
  getBoundingClientRect() { return { left: 30, top: 10, width: this.clientWidth, height: this.clientHeight }; }
}

function fixture() {
  // Control frames independently: a suspended WebView can run the settle timer first.
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  const host = Object.assign(new EventTarget(), {
    setTimeout, clearTimeout,
    requestAnimationFrame(callback: FrameRequestCallback) { frames.set(++next, callback); return next; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
  });
  const dataset: Record<string, string> = {};
  const page = Object.assign(new EventTarget(), { documentElement: { dataset }, querySelector: () => null });
  vi.stubGlobal("window", host);
  vi.stubGlobal("document", page);
  for (const key of ["Node", "Element", "HTMLElement"]) vi.stubGlobal(key, ElementStub);

  const root = new ElementStub();
  const scroller = new ElementStub();
  scroller.scrollTop = 80;
  root.children.push(scroller);
  const ref = (current: ElementStub) => ({ current: current as unknown as HTMLDivElement });
  const canvas = new ZoomCanvas({ viewport: ref(new ElementStub()), spacer: ref(new ElementStub()), canvas: ref(root) },
    { width: 800, height: 600 });
  const scroll = new ZoomScroll(canvas);
  const gestures = new ZoomGestures(canvas, scroll);
  const frame = () => {
    const callbacks = Array.from(frames.values());
    frames.clear();
    for (const callback of callbacks) callback(performance.now());
  };
  return { host, canvas, scroll, gestures, scroller, frame, frames, dataset };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("zoom surface and scheduling", () => {
  it("uses the first anchor for a burst and flushes the last scale even when no frame has run", () => {
    const { canvas, gestures, frames } = fixture();
    gestures.update(1.2, { x: 130, y: 210 });
    gestures.update(gestures.baseScale * 1.25, { x: 400, y: 400 });
    expect(frames.size).toBe(1);
    vi.advanceTimersByTime(config.settleDelayMs);
    expect(frames.size).toBe(0);
    expect(canvas.transform).toEqual({ scale: 1.5, x: -50, y: -100 });
    const style = canvas.renderStyle({ width: 800, height: 600 });
    expectTypeOf(style).toEqualTypeOf<{
      left: string; top: string; width: string; height: string;
      transform: "none" | `translate3d(${number}px, ${number}px, 0) scale(${number})`;
    }>();
    expect(style.transform).toBe("translate3d(-50px, -100px, 0) scale(1.5)");
    expect(gestures.animating).toBe(false);
    expect(gestures.interacting).toBe(true);
    vi.runAllTimers();
    expect(gestures.interacting).toBe(false);
    expect(canvas.transform).toEqual({ scale: 1.5, x: -50, y: -100 });
  });

  it("snaps elastic zoom back to normal before notifying the live editor once", () => {
    const { canvas, gestures, frame, host, dataset } = fixture();
    const settled = vi.fn();
    host.addEventListener(APP_EVENTS.appCanvasZoomSettled, settled);
    gestures.update(0.3, canvas.center());
    frame();
    expect(canvas.scale).toBe(config.interactionMinimum);
    vi.advanceTimersByTime(config.settleDelayMs + config.snapDurationMs / 2);
    frame();
    expect(canvas.scale).toBeCloseTo(1 - (1 - config.interactionMinimum) / 8);
    vi.advanceTimersByTime(config.snapDurationMs / 2);
    frame();
    expect(canvas.transform).toEqual({ x: 0, y: 0, scale: 1 });
    expect(settled).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(settled).toHaveBeenCalledOnce();
    expect(dataset.appCanvasZooming).toBeUndefined();
  });

  it.each(["queued", "snapping"])("cancels a %s gesture before keyboard commands take over", (phase) => {
    const { canvas, gestures, frames, frame } = fixture();
    gestures.nativeInput(canvas.center(), 0.9);
    if (phase === "snapping") {
      frame();
      vi.advanceTimersByTime(config.settleDelayMs);
    }
    expect(frames.size).toBe(1);
    gestures.command("reset");
    expect(gestures.interacting).toBe(false);
    expect(gestures.suppressWheel).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(frames.size).toBe(0);
    gestures.rememberPointer({ x: 130, y: 210 });
    expect(gestures.command("in")).toBe(1.1);
    expect(canvas.transform.x).toBeCloseTo(-10);
    expect(canvas.transform.y).toBeCloseTo(-20);
  });

  it("restores a drifting scroller, then hands wheel deltas to it only at the canvas edge", () => {
    const { canvas, gestures, scroll, scroller, frame } = fixture();
    gestures.update(2, canvas.center());
    frame();
    scroller.scrollTop = 5;
    scroll.onScroll(scroller, gestures.interacting);
    expect(scroller.scrollTop).toBe(80);
    vi.runAllTimers();
    const wheel = { target: scroller, deltaX: 0, deltaY: 400 } as unknown as WheelEvent;
    scroll.pan(wheel);
    expect(canvas.transform.y).toBe(-600);
    expect(scroller.scrollTop).toBe(80);
    scroll.pan(wheel);
    expect(scroller.scrollTop).toBe(480);
    scroller.scrollTop = 100;
    scroll.onScroll(scroller, gestures.interacting);
    gestures.command("reset");
    expect(scroller.scrollTop).toBe(100);
    expect(scroll.count).toBe(0);
  });

  it("suppresses duplicate wheel input after native pinch and releases every event source", () => {
    const { canvas, gestures, scroll, host, frame, frames } = fixture();
    const unlisten = vi.fn();
    vi.mocked(subscribeNativePinch).mockReturnValue(unlisten);
    const unsubscribe = subscribeZoomInputs(canvas, scroll, gestures, vi.fn());
    const pinch = vi.mocked(subscribeNativePinch).mock.calls[0][0];
    const wheel = () => host.dispatchEvent(Object.assign(new Event("wheel", { cancelable: true }),
      { ctrlKey: true, deltaX: 0, deltaY: -200, clientX: 300, clientY: 200 }));
    pinch({ magnification: 0.1 });
    pinch({ delta: 0.1, phase: "ended" });
    expect(wheel()).toBe(false);
    frame();
    expect(canvas.scale).toBeCloseTo(Math.exp(0.1 * config.nativeDeltaSensitivity));
    vi.advanceTimersByTime(config.wheelSuppressionAfterNativeGestureMs);
    wheel();
    expect(gestures.baseScale).toBeCloseTo(canvas.scale * Math.exp(config.wheelDeltaLimit * config.wheelSensitivity));
    unsubscribe();
    gestures.dispose();
    expect(unlisten).toHaveBeenCalledOnce();
    expect(wheel()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(frames.size).toBe(0);
  });

  it("extends a backward selection from its original anchor and restores scroll after focus", () => {
    const { canvas, gestures, scroll, host, scroller } = fixture();
    gestures.command("in");
    const focus = vi.fn(() => { scroller.scrollTop = 0; });
    const editor = {
      dom: scroller, scrollDOM: scroller, state: { selection: { main: { from: 32, head: 32, anchor: 40 } } },
      contentDOM: { focus, getBoundingClientRect: () => ({ top: 100 }) },
      posAtCoords: vi.fn(() => 23), dispatch: vi.fn(),
    };
    const stop = subscribeZoomEditorPointer({ current: editor as unknown as EditorView }, canvas, scroll, () => gestures.interacting);
    const pointer = (type: string) => {
      const event = Object.assign(new Event(type, { cancelable: true }), { clientX: 20, clientY: 210, shiftKey: true });
      Object.defineProperty(event, "target", { value: scroller });
      return host.dispatchEvent(event);
    };
    expect(pointer("pointerdown")).toBe(false);
    expect(editor.posAtCoords).toHaveBeenCalledWith({ x: 20, y: 200 });
    expect(editor.dispatch).toHaveBeenCalledWith({ selection: { anchor: 40, head: 23 }, scrollIntoView: false });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(scroller.scrollTop).toBe(80);
    expect(pointer("mousedown")).toBe(false);
    expect(editor.dispatch).toHaveBeenCalledOnce();
    stop();
    expect(pointer("pointerdown")).toBe(true);
  });
});
