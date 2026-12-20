/**
 * Full-screen image and drawing lightbox with direct edit/annotate action
 * for both Excalidraw drawings and uploaded screenshots, modal focus
 * management, and Escape dismissal.
 */
import type { ReactElement } from "react";
import { useRef } from "react";
import { Pencil, X } from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { isExcalidrawScene } from "../drawing/scene.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { attachmentUrl } from "../transport.ts";

export interface LightboxProps {
  attachment: Attachment;
  apiBase: string;
  onEdit?: (attachment: Attachment) => void;
  onClose: () => void;
}

export function Lightbox(props: LightboxProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const scrimDownRef = useRef(false);
  useModalFocus(dialogRef, {
    autoFocus: true,
    restoreSelector: '.popover .att-open, .sheet .att-open, [data-act="send"]',
  });
  const isDrawing =
    props.attachment.kind === "drawing" &&
    isExcalidrawScene(props.attachment.scene);
  const canEdit = props.onEdit !== undefined;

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
        className="lightbox-box"
        aria-modal="true"
        aria-label={isDrawing ? "Drawing preview" : "Screenshot preview"}
        tabIndex={-1}
      >
        <img
          src={attachmentUrl(props.attachment, props.apiBase)}
          alt={isDrawing ? "Drawing" : "Screenshot"}
        />
        <div className="stage-bar ink">
          {canEdit && (
            <button
              type="button"
              className="pill sm"
              onClick={() => props.onEdit?.(props.attachment)}
            >
              <span className="ic">
                <Pencil size={14} />
              </span>
              <span className="lb">
                {isDrawing ? "Edit drawing" : "Annotate"}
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
      </dialog>
    </div>
  );
}
