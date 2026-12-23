/**
 * Shared attachment strip for read-only message/note previews, editable
 * composer/send/host-modal drafts, and compact send-row thumbnails.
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
  readonly ariaLabel?: string;
  readonly fileIconSize?: number;
  readonly showBytes?: boolean;
  readonly itemDataAttr?: "hm";
  readonly variant?: "readonly" | "editable" | "compact";
  readonly onPreviewAttachment?: (att: Attachment) => void;
  readonly onEditDrawing?: (att: Attachment) => void;
  readonly onRemoveAttachment?: (id: string) => void;
}

function attachmentAlt(att: Attachment): string {
  if (att.kind === "drawing") return "Drawing";
  return att.fileName || "Attachment";
}

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isVisualAttachment(att: Attachment): boolean {
  return (
    att.kind === "image" ||
    att.kind === "drawing" ||
    att.mimeType.startsWith("image/")
  );
}

function EditableFileChip(props: {
  readonly att: Attachment;
  readonly fileIconSize: number;
  readonly showBytes?: boolean;
  readonly onRemoveAttachment?: (id: string) => void;
}): ReactElement {
  const { att } = props;
  const label = att.fileName || "Attachment";
  const sizeText = props.showBytes ? formatBytes(att.bytes) : "";
  return (
    <div className="att-file-chip">
      <FileText size={props.fileIconSize} aria-hidden="true" />
      <span>
        {label}
        {sizeText ? ` · ${sizeText}` : ""}
      </span>
      {props.onRemoveAttachment && (
        <button
          type="button"
          className="att-file-rm"
          aria-label={`Remove ${label}`}
          onClick={() => props.onRemoveAttachment?.(att.id)}
        >
          <X size={10} />
        </button>
      )}
    </div>
  );
}

function resolveEditablePreview(
  att: Attachment,
  onPreviewAttachment?: (att: Attachment) => void,
  onEditDrawing?: (att: Attachment) => void,
): { readonly onClick: () => void; readonly ariaLabel: string } | null {
  const label = attachmentAlt(att);
  if (onPreviewAttachment) {
    return {
      onClick: () => onPreviewAttachment(att),
      ariaLabel: `Preview ${label}`,
    };
  }
  if (att.kind === "drawing" && onEditDrawing) {
    return {
      onClick: () => onEditDrawing(att),
      ariaLabel: `Edit ${label}`,
    };
  }
  return null;
}

function EditableAttachmentItem(props: {
  readonly att: Attachment;
  readonly apiBase: string;
  readonly fileIconSize: number;
  readonly showBytes?: boolean;
  readonly itemDataAttr?: "hm";
  readonly onPreviewAttachment?: (att: Attachment) => void;
  readonly onEditDrawing?: (att: Attachment) => void;
  readonly onRemoveAttachment?: (id: string) => void;
}): ReactElement {
  const { att } = props;
  if (!isVisualAttachment(att)) {
    return (
      <EditableFileChip
        att={att}
        fileIconSize={props.fileIconSize}
        showBytes={props.showBytes}
        onRemoveAttachment={props.onRemoveAttachment}
      />
    );
  }
  const src = attachmentUrl(att, props.apiBase);
  const label = attachmentAlt(att);
  const sizeText = props.showBytes ? formatBytes(att.bytes) : "";
  const title = sizeText ? `${label} (${sizeText})` : undefined;
  const preview = resolveEditablePreview(
    att,
    props.onPreviewAttachment,
    props.onEditDrawing,
  );
  return (
    <div
      className="att"
      data-hm-attachment={props.itemDataAttr === "hm" ? att.id : undefined}
    >
      {preview ? (
        <button
          type="button"
          style={{ width: "100%", height: "100%", display: "block" }}
          aria-label={preview.ariaLabel}
          title={title}
          onClick={preview.onClick}
        >
          <img src={src} alt={label} />
        </button>
      ) : (
        <img src={src} alt={label} title={title} />
      )}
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
          aria-label={`Remove ${label}`}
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
    <div className={containerClass} aria-label={props.ariaLabel}>
      {props.attachments.map((att) =>
        variant === "editable" ? (
          <EditableAttachmentItem
            key={att.id}
            att={att}
            apiBase={props.apiBase}
            fileIconSize={fileIconSize}
            showBytes={props.showBytes}
            itemDataAttr={props.itemDataAttr}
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
