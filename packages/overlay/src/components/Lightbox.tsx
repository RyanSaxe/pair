/**
 * Full-screen image and drawing lightbox with click-to-zoom (fit vs zoomed),
 * direct edit/annotate action for attachments, modal focus management, and
 * Escape / scrim dismissal.
 */
import type { ReactElement } from "react";
import { useRef } from "react";
import { Pencil, X, ZoomIn, ZoomOut } from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { isExcalidrawScene } from "../drawing/scene.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { useLightboxZoom } from "../hooks/useSurfaceLifecycle.ts";
import type { LightboxImage } from "../store/overlayStore.ts";
import { attachmentUrl } from "../transport.ts";

export interface LightboxProps {
  attachment?: Attachment;
  image?: LightboxImage;
  apiBase: string;
  onEdit?: (attachment: Attachment) => void;
  onClose: () => void;
}

function resolveLightboxMedia(props: LightboxProps) {
  const src = props.attachment
    ? attachmentUrl(props.attachment, props.apiBase)
    : (props.image?.src ?? "");
  const isDrawing =
    props.attachment?.kind === "drawing" &&
    isExcalidrawScene(props.attachment.scene);
  const alt =
    props.image?.alt ?? (isDrawing ? "Drawing" : "Screenshot preview");
  return { src, alt, caption: props.image?.caption, isDrawing };
}

function LightboxBar(props: {
  readonly zoomed: boolean;
  readonly isDrawing: boolean;
  readonly editAttachment?: Attachment;
  readonly onToggleZoom: () => void;
  readonly onEdit?: (attachment: Attachment) => void;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <div className="stage-bar ink">
      <button
        type="button"
        className="pill sm"
        onClick={props.onToggleZoom}
        aria-pressed={props.zoomed}
      >
        <span className="ic">
          {props.zoomed ? <ZoomOut size={14} /> : <ZoomIn size={14} />}
        </span>
        <span className="lb">{props.zoomed ? "Fit" : "Zoom"}</span>
      </button>
      {props.editAttachment && (
        <button
          type="button"
          className="pill sm"
          onClick={() =>
            props.editAttachment && props.onEdit?.(props.editAttachment)
          }
        >
          <span className="ic">
            <Pencil size={14} />
          </span>
          <span className="lb">
            {props.isDrawing ? "Edit drawing" : "Annotate"}
          </span>
        </button>
      )}
      <button type="button" className="pill sm" onClick={props.onClose}>
        <span className="ic">
          <X size={14} />
        </span>
        <span className="lb">Close</span>
      </button>
    </div>
  );
}

export function Lightbox(props: LightboxProps): ReactElement | null {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const scrimDownRef = useRef(false);
  const zoom = useLightboxZoom(imgRef);

  useModalFocus(dialogRef, {
    autoFocus: true,
    restoreSelector: '.popover .att-open, .sheet .att-open, [data-act="send"]',
  });

  const media = resolveLightboxMedia(props);
  if (!media.src) return null;
  const editAttachment = props.onEdit ? props.attachment : undefined;
  const zoomCls = zoom.zoomed ? "is-zoomed" : "";

  return (
    <div
      className="lightbox-scrim"
      role="presentation"
      onPointerDown={(event) => {
        scrimDownRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        const valid =
          scrimDownRef.current && event.target === event.currentTarget;
        scrimDownRef.current = false;
        if (valid) props.onClose();
      }}
    >
      <dialog
        ref={dialogRef}
        open
        className={`lightbox-box ${zoomCls}`.trim()}
        aria-modal="true"
        aria-label={media.isDrawing ? "Drawing preview" : "Image preview"}
        tabIndex={-1}
      >
        <div className="lightbox-viewport">
          <button
            type="button"
            className={`lightbox-img-btn ${zoomCls}`.trim()}
            onClick={zoom.toggle}
            aria-label={
              zoom.zoomed ? "Fit image to screen" : "Zoom image to full size"
            }
          >
            <img
              ref={imgRef}
              src={media.src}
              alt={media.alt}
              style={zoom.style}
              className={zoomCls || undefined}
            />
          </button>
        </div>
        {media.caption && (
          <div className="lightbox-caption">{media.caption}</div>
        )}
        <LightboxBar
          zoomed={zoom.zoomed}
          isDrawing={media.isDrawing}
          editAttachment={editAttachment}
          onToggleZoom={zoom.toggle}
          onEdit={props.onEdit}
          onClose={props.onClose}
        />
      </dialog>
    </div>
  );
}
