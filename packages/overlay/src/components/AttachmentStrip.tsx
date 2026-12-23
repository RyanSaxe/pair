/**
 * Shared attachment strip for read-only message/note previews, editable
 * composer drafts, and compact send-row thumbnails.
 */
import type { ReactElement } from "react";
import { FileText, Pencil, X } from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { attachmentUrl } from "../transport.ts";

export interface AttachmentStripProps {
  readonly attachments: readonly Attachment[];
  readonly apiBase: string;
  readonly className?: string;
  readonly itemClassName?: string;
  readonly fileIconSize?: number;
  readonly variant?: "readonly" | "editable" | "compact";
  readonly onPreviewAttachment?: (att: Attachment) => void;
  readonly onEditDrawing?: (att: Attachment) => void;
  readonly onRemoveAttachment?: (id: string) => void;
}

function attachmentAlt(att: Attachment): string {
  if (att.kind === "drawing") return "Drawing";
  return att.fileName || "Attachment";
}

function EditableAttachmentItem(props: {
  readonly att: Attachment;
  readonly apiBase: string;
  readonly fileIconSize: number;
  readonly onPreviewAttachment?: (att: Attachment) => void;
  readonly onEditDrawing?: (att: Attachment) => void;
  readonly onRemoveAttachment?: (id: string) => void;
}): ReactElement {
  const { att } = props;
  if (att.kind === "file") {
    return (
      <div className="att-file-chip">
        <FileText size={props.fileIconSize} aria-hidden="true" />
        <span>{att.fileName}</span>
        {props.onRemoveAttachment && (
          <button
            type="button"
            className="att-file-rm"
            aria-label={`Remove ${att.fileName}`}
            onClick={() => props.onRemoveAttachment?.(att.id)}
          >
            <X size={10} />
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="att">
      <button
        type="button"
        style={{ width: "100%", height: "100%", display: "block" }}
        aria-label="Preview attachment"
        onClick={() => props.onPreviewAttachment?.(att)}
      >
        <img src={attachmentUrl(att, props.apiBase)} alt={attachmentAlt(att)} />
      </button>
      {att.kind === "drawing" && props.onEditDrawing && (
        <button
          type="button"
          className="ed"
          aria-label="Edit drawing"
          onClick={() => props.onEditDrawing?.(att)}
        >
          <Pencil size={10} />
        </button>
      )}
      {props.onRemoveAttachment && (
        <button
          type="button"
          className="rm"
          aria-label="Remove attachment"
          onClick={() => props.onRemoveAttachment?.(att.id)}
        >
          <X size={10} />
        </button>
      )}
    </div>
  );
}

function ReadOnlyAttachmentItem(props: {
  readonly att: Attachment;
  readonly apiBase: string;
  readonly itemClassName: string;
  readonly fileIconSize: number;
  readonly onPreviewAttachment?: (att: Attachment) => void;
}): ReactElement {
  const { att } = props;
  if (att.kind === "file") {
    return (
      <a
        href={attachmentUrl(att, props.apiBase)}
        target="_blank"
        rel="noopener noreferrer"
        className="att-file-chip"
      >
        <FileText size={props.fileIconSize} aria-hidden="true" />
        <span>{att.fileName}</span>
      </a>
    );
  }
  return (
    <button
      type="button"
      className={props.itemClassName}
      aria-label={`Preview ${att.fileName || "attachment"}`}
      onClick={() => props.onPreviewAttachment?.(att)}
    >
      <img src={attachmentUrl(att, props.apiBase)} alt={attachmentAlt(att)} />
    </button>
  );
}

export function AttachmentStrip(
  props: AttachmentStripProps,
): ReactElement | null {
  if (props.attachments.length === 0) return null;
  const variant = props.variant ?? "readonly";
  const fileIconSize = props.fileIconSize ?? 13;

  if (variant === "compact") {
    return (
      <span className={props.className ?? "send-row-thumbs"}>
        {props.attachments.map((att) =>
          att.kind === "file" ? (
            <span key={att.id} className="att-file-chip">
              <FileText size={props.fileIconSize ?? 12} aria-hidden="true" />
              <span>{att.fileName}</span>
            </span>
          ) : (
            <img
              key={att.id}
              className="send-row-thumb"
              src={attachmentUrl(att, props.apiBase)}
              alt={attachmentAlt(att)}
            />
          ),
        )}
      </span>
    );
  }

  const containerClass = props.className ?? "atts";
  const itemClass = props.itemClassName ?? "att";
  return (
    <div className={containerClass}>
      {props.attachments.map((att) =>
        variant === "editable" ? (
          <EditableAttachmentItem
            key={att.id}
            att={att}
            apiBase={props.apiBase}
            fileIconSize={fileIconSize}
            onPreviewAttachment={props.onPreviewAttachment}
            onEditDrawing={props.onEditDrawing}
            onRemoveAttachment={props.onRemoveAttachment}
          />
        ) : (
          <ReadOnlyAttachmentItem
            key={att.id}
            att={att}
            apiBase={props.apiBase}
            itemClassName={itemClass}
            fileIconSize={fileIconSize}
            onPreviewAttachment={props.onPreviewAttachment}
          />
        ),
      )}
    </div>
  );
}
