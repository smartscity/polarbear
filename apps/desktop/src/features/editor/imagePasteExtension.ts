import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { ClipboardImage } from "./draftImages";
import { translateCurrent } from "../../shared/i18n/translate";

export type ImagePasteHandler = (
  image: File,
  insertMarkdown: (markdown: string) => void,
  onReadFailure: () => void,
) => void;

/**
 * Bridges a clipboard image to the workspace image writer while keeping the
 * resulting Markdown insertion in the active CodeMirror transaction.
 */
export function createImagePasteExtension(
  onImagePaste: ImagePasteHandler | undefined,
  onStatus: ((message: string) => void) | undefined,
  mode: "source" | "live",
) {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const data = event.clipboardData;
      if (event.defaultPrevented || !data || !onImagePaste) return false;

      // Some webviews clear the event's data store as soon as the handler returns.
      const files = Array.from(data.files ?? []);
      const imageItems = Array.from(data.items ?? []).filter((item) => item.type.startsWith("image/"));
      for (const item of imageItems) {
        const file = item.getAsFile();
        if (file) files.push(file.type ? file : new File([file], file.name, { type: item.type }));
      }
      const image = files.find((file) => imageFileExtension(file)) ?? files.find(isConvertibleRaster);
      const showReadError = () => onStatus?.(translateCurrent("status.imagePasteUnavailable"));
      if (!image) {
        if (imageItems.length || files.some((file) => file.type.startsWith("image/"))) showReadError();
        return false;
      }

      const { from, to } = view.state.selection.main;
      const documentAtPaste = view.state.doc;
      const fallbackText = data.getData("text/plain");
      event.preventDefault();
      event.stopPropagation();

      onImagePaste(image, (markdown) => {
        insertPastedImageMarkdown(view, markdown, from, to, mode);
      }, () => {
        if (fallbackText && view.dom.isConnected && view.state.doc === documentAtPaste) {
          view.dispatch({
            changes: { from, to, insert: fallbackText },
            selection: EditorSelection.cursor(from + view.state.toText(fallbackText).length),
            userEvent: "input.paste",
          });
        }
        showReadError();
      });

      return true;
    },
  });
}

function imageFileExtension(file: File): string | undefined {
  const extension = file.type
    ? /^image\/([\w+.-]+)$/.exec(file.type)?.[1]?.replace(/^svg\+xml$/, "svg")
    : /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  return extension && /^(png|jpe?g|gif|svg|webp)$/.test(extension) ? extension : undefined;
}

function isConvertibleRaster(file: File): boolean {
  return /^image\/(?:bmp|x-(?:ms-)?bmp|tiff|x-tiff)$/.test(file.type);
}

export function prepareClipboardImage(file: File): ClipboardImage | Promise<ClipboardImage> {
  const extension = imageFileExtension(file);
  if (!extension) return convertRasterToPng(file);
  const mime = extension === "svg" ? "image/svg+xml" : extension === "jpg" ? "image/jpeg" : `image/${extension}`;
  return { extension, blob: file.type === mime ? file : file.slice(0, file.size, mime) };
}

async function convertRasterToPng(file: File): Promise<ClipboardImage> {

  if (!isConvertibleRaster(file)) throw new Error("Unsupported clipboard image type.");
  const header = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const isBmp = header[0] === 0x42 && header[1] === 0x4d;
  const isTiff = (header[0] === 0x49 && header[1] === 0x49 && (header[2] === 42 || header[2] === 43) && header[3] === 0)
    || (header[0] === 0x4d && header[1] === 0x4d && header[2] === 0 && (header[3] === 42 || header[3] === 43));
  if (!(file.type.endsWith("bmp") ? isBmp : isTiff)) throw new Error("Invalid clipboard image.");

  const url = URL.createObjectURL(file.slice(0, file.size, isBmp ? "image/bmp" : "image/tiff"));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable.");
    context.drawImage(image, 0, 0);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("PNG encoding failed.");
    return { extension: "png", blob: png };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function insertPastedImageMarkdown(
  view: EditorView,
  markdown: string,
  from: number,
  to: number,
  mode: "source" | "live",
): void {
  const docLength = view.state.doc.length;
  const safeFrom = Math.max(0, Math.min(from, docLength));
  const safeTo = Math.max(safeFrom, Math.min(to, docLength));
  const insert = mode === "live" ? normalizePastedImageMarkdown(view, markdown, safeFrom) : markdown;
  const beforeScrollTop = view.scrollDOM.scrollTop;

  view.dispatch({
    changes: {
      from: safeFrom,
      to: safeTo,
      insert,
    },
    selection: EditorSelection.cursor(safeFrom + insert.length),
  });

  // Image decoding and widget replacement can change the viewport after the
  // transaction. Preserve the reader's position without altering document data.
  const restoreScrollAndFocus = (attempt: number): void => {
    view.scrollDOM.scrollTop = beforeScrollTop;
    view.focus();
    if (attempt < 3) {
      window.requestAnimationFrame(() => restoreScrollAndFocus(attempt + 1));
    }
  };

  window.requestAnimationFrame(() => restoreScrollAndFocus(0));
}

function normalizePastedImageMarkdown(
  view: EditorView,
  markdown: string,
  from: number,
): string {
  const trimmed = markdown.replace(/\s+$/g, "");
  const line = view.state.doc.lineAt(from);
  const beforeText = view.state.sliceDoc(line.from, from);
  const needsLeadingBreak = beforeText.trim().length > 0;

  return `${needsLeadingBreak ? "\n" : ""}${trimmed}\n`;
}
