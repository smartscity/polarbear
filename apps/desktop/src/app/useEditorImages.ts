import type { RefObject } from "react";
import type { MarkdownEditorView } from "../features/editor/components/MarkdownEditor";
import { isUntitledDocument } from "../features/workspace/documentIdentity";
import { registerDraftImage, type ClipboardImage } from "../features/editor/draftImages";
import { prepareClipboardImage, type ImagePasteHandler } from "../features/editor/imagePasteExtension";
import { chooseImageFile, copyImageAsset, saveImageAsset } from "../features/workspace/tauriWorkspaceAdapter";
import type { DocumentSession } from "../features/workspace/useDocumentSession";
import { timestampForFileName } from "../features/workspace/workspacePaths";
import { useEventCallback } from "../shared/hooks/useEventCallback";
import { useI18n } from "../shared/i18n/I18nProvider";

type Target = Pick<DocumentSession,
  "activeFileId" | "activeDocumentRoot" | "activeRelativePath" | "activeEditor" | "workspaceRoot">;

type ImageOptions = {
  document: Target;
  editor: RefObject<MarkdownEditorView | null>;
  inWorkspace: boolean;
  insert: (markdown: string) => void;
  onStatus: (message: string) => void;
};

/** Native asset writes can finish after the editor that initiated them has closed. */
export function useEditorImages({ document, editor, inWorkspace, insert, onStatus }: ImageOptions) {
  const { t } = useI18n();
  const { activeFileId, activeDocumentRoot, activeRelativePath, activeEditor, workspaceRoot } = document;
  const isCurrent = useEventCallback((target: Target) => inWorkspace &&
    activeFileId === target.activeFileId && activeEditor === target.activeEditor &&
    activeDocumentRoot === target.activeDocumentRoot && activeRelativePath === target.activeRelativePath);

  const hasSavedTarget = () => {
    if (!activeFileId || isUntitledDocument(activeFileId)) {
      onStatus(t("status.saveBeforeImage"));
      return false;
    }
    if (!workspaceRoot) {
      onStatus(t("status.openWorkspaceBeforeImage"));
      return false;
    }
    return true;
  };

  const assetTarget = { workspaceRoot: activeDocumentRoot, markdownRelativePath: activeRelativePath };
  const finish = (
    asset: { assetRelativePath: string; markdownInsertText: string },
    canInsert: boolean,
    write: (text: string) => void,
  ) => {
    if (canInsert) write(`${asset.markdownInsertText}\n`);
    onStatus(t(canInsert ? "status.insertedPath" : "status.imageSavedWithoutLink", { path: asset.assetRelativePath }));
  };
  const failed = (error: unknown) => onStatus(error instanceof Error ? error.message : String(error));

  const copy = async (paths?: string[]) => {
    if (!hasSavedTarget()) return;
    const view = editor.current;
    let expected = view?.state;
    const sameSelection = () => view === editor.current && isCurrent(document) &&
      !!view && !!expected && view.state.doc === expected.doc && view.state.selection.eq(expected.selection);
    if (!paths) {
      try {
        const path = await chooseImageFile();
        if (!path) return;
        paths = [path];
      } catch (error) { return failed(error); }
    }
    // Each dropped asset advances the expected selection for the next one.
    for (const sourcePath of paths) {
      if (!sameSelection()) return onStatus(t("status.imagePasteTargetChanged"));
      try {
        const asset = await copyImageAsset({ ...assetTarget, sourcePath });
        const current = sameSelection();
        finish(asset, current, insert);
        if (!current) return;
        expected = view?.state;
      } catch (error) { failed(error); }
    }
  };

  const paste: ImagePasteHandler = useEventCallback(async (
    file: File,
    insertMarkdown: (markdown: string) => void,
    onReadFailure: () => void,
  ) => {
    const draft = isUntitledDocument(activeFileId);
    if (!draft && !hasSavedTarget()) return;
    const view = editor.current;
    const text = view?.state.doc;
    // Paste uses offsets captured by the editor extension, so the text must also be unchanged.
    const canInsert = () => !!view && editor.current === view && view.state.doc === text && isCurrent(document);
    let image: ClipboardImage;
    try {
      const prepared = prepareClipboardImage(file);
      image = prepared instanceof Promise ? await prepared : prepared;
    } catch {
      if (canInsert()) onReadFailure();
      else onStatus(t("status.imagePasteTargetChanged"));
      return;
    }
    if (!canInsert()) return onStatus(t("status.imagePasteTargetChanged"));
    if (draft) {
      const source = registerDraftImage(activeFileId, image);
      insertMarkdown(`![image](${source})\n`);
      onStatus(t("status.draftImageInserted"));
      return;
    }
    try {
      const bytes = new Uint8Array(await image.blob.arrayBuffer());
      if (!canInsert()) return onStatus(t("status.imagePasteTargetChanged"));
      const asset = await saveImageAsset({
        ...assetTarget, fileName: `image-${timestampForFileName()}.${image.extension}`,
        imageBytes: Array.from(bytes), extension: image.extension,
      });
      finish(asset, canInsert(), insertMarkdown);
    } catch (error) { failed(error); }
  });

  return {
    paste,
    drop: (paths: string[]) => void copy(paths),
    choose: () => void copy(),
  };
}
