import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  resolveMarkdownAsset,
  type ResolveMarkdownAssetResponse
} from "../../workspace/tauriWorkspaceAdapter";
import { useI18n } from "../../../shared/i18n/I18nProvider";
import { errorMessage } from "../../../shared/tauri/invokeTauri";
import { getDraftImage } from "../draftImages";
import { ImageViewer } from "./ImageViewer";

type MarkdownImageProps = {
  activeFileId: string;
  alt: string;
  markdown: string;
  src: string;
  title?: string;
  workspaceRoot: string;
  onDelete?: (markdown: string) => void;
  inline?: boolean;
};

type ImageState =
  | { status: "loading" }
  | { status: "ready"; src: string; mimeType?: string | null }
  | { status: "error"; message: string };

export function MarkdownImage({
  activeFileId,
  alt,
  markdown,
  src,
  title,
  workspaceRoot,
  onDelete,
  inline = false,
}: MarkdownImageProps) {
  const { t } = useI18n();
  const Container = inline ? "span" : "figure";
  const Caption = inline ? "span" : "figcaption";
  const [imageState, setImageState] = useState<ImageState>({ status: "loading" });
  const [isSelected, setIsSelected] = useState(false);
  const [isViewerOpen, setIsViewerOpen] = useState(false);
  const directSource = useMemo(() => isDirectImageSource(src), [src]);

  useEffect(() => {
    let isMounted = true;

    async function resolveImage() {
      if (!src.trim()) {
        setImageState({ status: "error", message: t("diagram.imageSourceMissing") });
        return;
      }

      const draft = getDraftImage(src);
      if (draft || directSource) {
        setImageState({ status: "ready", src: draft?.url ?? src });
        return;
      }

      if (!workspaceRoot || !activeFileId) {
        setImageState({
          status: "error",
          message: t("diagram.imageNeedsSavedFile", { source: src }),
        });
        return;
      }

      setImageState({ status: "loading" });

      try {
        const response: ResolveMarkdownAssetResponse = await resolveMarkdownAsset({
          workspaceRef: workspaceRoot,
          markdownRelativePath: activeFileId,
          assetSrc: src
        });

        if (!isMounted) {
          return;
        }

        if (!response.exists || !response.assetUrl) {
          setImageState({
            status: "error",
            message: response.error ?? t("diagram.imageNotFound", { source: src })
          });
          return;
        }

        setImageState({
          status: "ready",
          src: response.assetUrl,
          mimeType: response.mimeType
        });
      } catch (error) {
        if (isMounted) {
          setImageState({
            status: "error",
            message: errorMessage(error)
          });
        }
      }
    }

    void resolveImage();

    return () => {
      isMounted = false;
    };
  }, [activeFileId, directSource, src, t, workspaceRoot]);

  if (imageState.status === "loading") {
    return (
      <Container className="markdown-image-card markdown-image-loading">
        <span>{t("diagram.imageLoading", { source: src })}</span>
      </Container>
    );
  }

  if (imageState.status === "error") {
    return (
      <Container className="markdown-image-card markdown-image-error">
        <strong>{imageState.message}</strong>
        <code>{src}</code>
      </Container>
    );
  }

  return (
    <Container
      className={`markdown-image-card ${isSelected ? "selected" : ""}`}
      tabIndex={onDelete ? 0 : undefined}
      onBlur={() => setIsSelected(false)}
      onClick={(event) => {
        if (onDelete) {
          event.currentTarget.focus();
          setIsSelected(true);
          return;
        }

        setIsViewerOpen(true);
      }}
      onDoubleClick={() => setIsViewerOpen(true)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          setIsViewerOpen(true);
          return;
        }

        if (!onDelete || !isSelected) {
          return;
        }

        if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          onDelete(markdown);
        }
      }}
    >
      <img src={imageState.src} alt={alt} title={title} />
      {alt ? <Caption className="markdown-image-caption">{alt}</Caption> : null}
      {onDelete ? (
        <button
          type="button"
          className="markdown-image-delete"
          onClick={() => onDelete(markdown)}
        >
          {t("image.deleteReference")}
        </button>
      ) : null}
      {isViewerOpen ? createPortal(
        <ImageViewer
          alt={alt}
          src={imageState.src}
          title={title}
          onClose={() => setIsViewerOpen(false)}
        />, document.body
      ) : null}
    </Container>
  );
}

function isDirectImageSource(src: string): boolean {
  return (
    src.startsWith("http://") ||
    src.startsWith("https://") ||
    src.startsWith("data:")
  );
}
