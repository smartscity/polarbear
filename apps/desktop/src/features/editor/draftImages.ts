import { randomId } from "../../shared/platform/randomId";
export const DRAFT_IMAGE_PREFIX = "polarbear-draft-image:";

export type ClipboardImage = { extension: string; blob: Blob };
type DraftImage = ClipboardImage & { owners: Set<string>; url: string };

const images = new Map<string, DraftImage>();

/** Keep draft Markdown short and own object URLs for the lifetime of the tab. */
export function registerDraftImage(documentId: string, image: ClipboardImage): string {
  const source = DRAFT_IMAGE_PREFIX + randomId();
  images.set(source, { ...image, owners: new Set([documentId]), url: URL.createObjectURL(image.blob) });
  return source;
}

export function getDraftImage(source: string): DraftImage | undefined {
  return images.get(source);
}

/** Keep references copied between tabs available for subsequent edits and undo. */
export function retainDraftImages(documentId: string, content: string): void {
  if (!images.size || !content.includes(DRAFT_IMAGE_PREFIX)) return;
  for (const [source, image] of images) {
    if (!image.owners.has(documentId) && content.includes(source)) image.owners.add(documentId);
  }
}

export function transferDraftImages(fromDocumentId: string, toDocumentId: string): void {
  for (const image of images.values()) {
    if (image.owners.delete(fromDocumentId)) image.owners.add(toDocumentId);
  }
}

export function releaseDraftImages(documentId: string): void {
  for (const [source, image] of images) {
    if (!image.owners.delete(documentId) || image.owners.size) continue;
    URL.revokeObjectURL(image.url);
    images.delete(source);
  }
}

/** Persist image data, never temporary URLs or the tab ownership registry. */
export function snapshotDraftImages(content: string) {
  if (!content.includes(DRAFT_IMAGE_PREFIX)) return [];
  return Array.from(images, ([source, { extension, blob }]) => ({ source, extension, blob }))
    .filter(({ source }) => content.includes(source));
}
