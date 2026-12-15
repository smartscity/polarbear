import type { EditorView } from "@codemirror/view";
import type { RefObject } from "react";
import {
  consumeAppZoomPointerEvent, isAppZoomPointerLikeEvent, shouldIgnoreAppZoomEditorPointerTarget,
  type AppZoomPointerLikeEvent,
} from "./appZoomRuntime";
import { resolveEditorPositionAtVisualPointer } from "./editorPointerPosition";
import type { ZoomCanvas } from "./zoomCanvas";
import type { ZoomScroll } from "./zoomScroll";

function placeCursor(event: AppZoomPointerLikeEvent, editor: EditorView, canvas: ZoomCanvas, scroll: ZoomScroll) {
  const { scrollDOM, contentDOM } = editor;
  const { scrollTop, scrollLeft } = scrollDOM;
  const transform = canvas.transform;
  const pos = resolveEditorPositionAtVisualPointer(editor, event.clientX, event.clientY, transform.scale);
  if (pos === null) return;

  consumeAppZoomPointerEvent(event);
  editor.dispatch({
    selection: event.shiftKey ? { anchor: editor.state.selection.main.anchor, head: pos } : { anchor: pos },
    scrollIntoView: false,
  });
  const when = Date.now();
  const { scrollLeft: afterDispatchScrollLeft, scrollTop: afterDispatchScrollTop } = scrollDOM;
  contentDOM.focus({ preventScroll: true });
  scroll.afterFocus(scrollDOM, {
    cursorPos: pos, eventType: event.type, when,
    pointer: { x: event.clientX, y: event.clientY },
    before: { left: scrollLeft, top: scrollTop },
    afterDispatch: { left: afterDispatchScrollLeft, top: afterDispatchScrollTop },
  });
  canvas.debug("cursor-place", {
    afterDispatchScrollLeft: Math.round(afterDispatchScrollLeft),
    afterDispatchScrollTop: Math.round(afterDispatchScrollTop),
    beforeScrollLeft: Math.round(scrollLeft), beforeScrollTop: Math.round(scrollTop),
    cursorPos: pos, rawClientX: Math.round(event.clientX), rawClientY: Math.round(event.clientY),
    adjustedClientX: Math.round(event.clientX), adjustedClientY: Math.round(event.clientY),
    viewportLeft: "n/a", viewportTop: "n/a",
  });
  return when;
}

const pointerEvents = ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "contextmenu"] as const;

export function subscribeZoomEditorPointer(
  editorViewRef: RefObject<EditorView | null>,
  canvas: ZoomCanvas,
  scroll: ZoomScroll,
  interacting: () => boolean,
) {
  let lastPlacement = 0;
  const capture = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (interacting()) {
      if (canvas.element?.contains(target)) {
        scroll.restore();
        consumeAppZoomPointerEvent(event);
      }
      return;
    }
    const editor = editorViewRef.current;
    if (!canvas.enlarged || !isAppZoomPointerLikeEvent(event) || !editor?.dom.contains(target)) return;
    // Suppress the compatibility mouse event only after a successful pointer placement.
    if (event.type === "mousedown" && Date.now() - lastPlacement < 120) {
      consumeAppZoomPointerEvent(event);
      return;
    }
    if (event.type !== "pointerdown" || (event.button ?? 0) !== 0 ||
        !canvas.element?.contains(target) || shouldIgnoreAppZoomEditorPointerTarget(target)) return;
    lastPlacement = placeCursor(event, editor, canvas, scroll) ?? lastPlacement;
  };

  for (const name of pointerEvents) window.addEventListener(name, capture, { capture: true, passive: false });
  return () => {
    for (const name of pointerEvents) window.removeEventListener(name, capture, { capture: true });
  };
}
