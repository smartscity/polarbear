import { markdownLanguage } from "@codemirror/lang-markdown";
import { translateCurrent } from "../../shared/i18n/translate";
import { DRAFT_IMAGE_PREFIX, getDraftImage } from "../editor/draftImages";
import { saveImageAsset } from "./tauriWorkspaceAdapter";
import { fileNameOf } from "./workspacePaths";

const savedPaths = new WeakMap<Blob, Map<string, Promise<string>>>();
type DraftImageReference = { source: string; urlFrom: number; urlTo: number; imageFrom: number; imageTo: number };

function draftImageReferences(markdown: string): DraftImageReference[] {
  const references: DraftImageReference[] = [];
  if (!markdown.includes(DRAFT_IMAGE_PREFIX)) return references;
  markdownLanguage.parser.parse(markdown).iterate({ enter(node) {
    if (node.name !== "Image") return;
    const url = node.node.getChild("URL");
    if (!url) return;
    const wrapped = markdown[url.from] === "<";
    const urlFrom = url.from + Number(wrapped), urlTo = url.to - Number(wrapped);
    const source = markdown.slice(urlFrom, urlTo);
    if (source.startsWith(DRAFT_IMAGE_PREFIX)) {
      references.push({ source, urlFrom, urlTo, imageFrom: node.from, imageTo: node.to });
    }
  } });
  return references;
}

export function withoutDraftImagesForTitle(markdown: string): string {
  for (const image of draftImageReferences(markdown).reverse()) {
    markdown = markdown.slice(0, image.imageFrom) + markdown.slice(image.imageTo);
  }
  return markdown;
}

/** Materialize the save snapshot. A retry to the same directory reuses successful asset writes. */
export async function prepareDraftImages(content: string, workspaceRoot: string, markdownRelativePath: string) {
  const references = draftImageReferences(content);
  const replacements = new Map<string, string>();
  const target = JSON.stringify([workspaceRoot, markdownRelativePath.split("/").slice(0, -1).join("/")]);
  for (const { source } of references) {
    if (replacements.has(source)) continue;
    const image = getDraftImage(source);
    if (!image) throw new Error(translateCurrent("status.draftImageMissing"));
    let paths = savedPaths.get(image.blob);
    if (!paths) {
      paths = new Map();
      savedPaths.set(image.blob, paths);
    }
    let persisted = paths.get(target);
    if (!persisted) {
      const fileName = `image-${source.slice(DRAFT_IMAGE_PREFIX.length)}.${image.extension}`;
      persisted = image.blob.arrayBuffer().then((bytes) => saveImageAsset({
        workspaceRoot, markdownRelativePath, fileName,
        extension: image.extension, imageBytes: Array.from(new Uint8Array(bytes)),
      })).then((asset) => `./assets/${fileNameOf(asset.assetRelativePath)}`);
      paths.set(target, persisted);
    }
    try {
      replacements.set(source, await persisted);
    } catch (error) {
      paths.delete(target);
      throw error;
    }
  }

  // Apply only the saved snapshot's substitutions to the current buffer, preserving intervening edits.
  return (markdown: string) => {
    if (!replacements.size) return markdown;
    const current = markdown === content ? references : draftImageReferences(markdown);
    let result = "";
    let from = 0;
    for (const { source, urlFrom, urlTo } of current) {
      const path = replacements.get(source);
      if (!path) continue;
      result += markdown.slice(from, urlFrom) + path;
      from = urlTo;
    }
    return result + markdown.slice(from);
  };
}
