import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { EditorView } from "@codemirror/view";
import { useI18n } from "../../shared/i18n/I18nProvider";
import { useEventCallback } from "../../shared/hooks/useEventCallback";
import { STORAGE_KEYS } from "../../shared/constants/storageKeys";
import { APP_CANVAS_ZOOM_ENABLED, NORMAL_APP_ZOOM, readAppCanvasSize } from "./appZoomRuntime";
import { setNativeAppZoom } from "./tauriZoomAdapter";
import { ZoomCanvas } from "./zoomCanvas";
import { subscribeZoomEditorPointer } from "./zoomEditorPointer";
import { ZoomGestures, type ZoomCommand } from "./zoomGestures";
import { subscribeZoomInputs } from "./zoomInputs";
import { ZoomScroll } from "./zoomScroll";

type AppZoomOptions = {
  editorViewRef: RefObject<EditorView | null>;
  onStatus: Dispatch<SetStateAction<string>>;
};

const appZoomCanvasSizeStyle = { width: "100%", height: "100%" };

/** React owns the surface lifetime. Gesture frames update the canvas without re-rendering the editor. */
export function useAppZoom({ editorViewRef, onStatus }: AppZoomOptions) {
  const { t } = useI18n();
  const reportZoomError = useEventCallback(() => onStatus(t("status.zoomUnavailable")));
  const zoomViewportRef = useRef<HTMLDivElement>(null);
  const zoomCanvasSizeRef = useRef<HTMLDivElement>(null);
  const zoomCanvasRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(readAppCanvasSize);
  const [revision, setRevision] = useState(0);
  const requestCanvasViewportSync = useCallback(() => setRevision(value => value + 1), []);
  const [{ canvas, scroll, gestures }] = useState(() => {
    const canvas = new ZoomCanvas({ viewport: zoomViewportRef, spacer: zoomCanvasSizeRef, canvas: zoomCanvasRef }, size);
    const scroll = new ZoomScroll(canvas);
    return { canvas, scroll, gestures: new ZoomGestures(canvas, scroll) };
  });

  useLayoutEffect(() => {
    if (!APP_CANVAS_ZOOM_ENABLED) return;
    const sync = () => {
      if (gestures.animating) return;
      const next = readAppCanvasSize();
      setSize(previous => previous.width === next.width && previous.height === next.height ? previous : next);
      canvas.resize(next);
    };
    sync();
    window.addEventListener("resize", sync);
    window.visualViewport?.addEventListener("resize", sync);
    const observer = new ResizeObserver(sync);
    const child = canvas.element?.firstElementChild;
    if (child instanceof HTMLElement) observer.observe(child);
    return () => {
      window.removeEventListener("resize", sync);
      window.visualViewport?.removeEventListener("resize", sync);
      observer.disconnect();
    };
  }, [canvas, gestures, revision]);

  useEffect(() => {
    if (!APP_CANVAS_ZOOM_ENABLED) return;
    window.localStorage.removeItem(STORAGE_KEYS.appZoom);
    let disposed = false;
    void setNativeAppZoom(NORMAL_APP_ZOOM).catch(() => {
      if (!disposed) reportZoomError();
    });
    return () => { disposed = true; };
  }, [reportZoomError]);

  useEffect(() => {
    if (!APP_CANVAS_ZOOM_ENABLED) return;
    const unsubscribe = subscribeZoomInputs(canvas, scroll, gestures, reportZoomError);
    return () => {
      unsubscribe();
      gestures.dispose();
    };
  }, [canvas, gestures, reportZoomError, scroll]);

  useEffect(() => {
    if (!APP_CANVAS_ZOOM_ENABLED) return;
    return subscribeZoomEditorPointer(editorViewRef, canvas, scroll, () => gestures.interacting);
  }, [canvas, editorViewRef, gestures, scroll]);

  const runAppZoomCommand = useCallback((action: ZoomCommand) => {
    const zoom = gestures.command(action);
    onStatus(t("status.zoomPercent", { percent: Math.round(zoom * 100) }));
  }, [gestures, onStatus, t]);

  return {
    zoomViewportRef, zoomCanvasSizeRef, zoomCanvasRef, appZoomCanvasSizeStyle,
    appZoomCanvasStyle: canvas.renderStyle(size), requestCanvasViewportSync, runAppZoomCommand,
  };
}
