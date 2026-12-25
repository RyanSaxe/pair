/**
 * Shared attachment strip for read-only message/note previews, editable
 * composer/send/host-modal drafts, and compact send-row thumbnails.
 */
import type { ReactElement } from "react";
import { FileText, Pencil, X } from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { attachmentUrl } from "../transport.ts";

interface AttachmentStripProps {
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

const attachmentAlt = (att: Attachment): string =>
  att.kind === "drawing" ? "Drawing" : att.fileName || "Attachment";

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const isVisualAttachment = (att: Attachment): boolean =>
  att.kind === "image" ||
  att.kind === "drawing" ||
  att.mimeType.startsWith("image/");

function resolvePreviewAction(
  att: Attachment,
  strip: AttachmentStripProps,
  label: string,
): { fn: () => void; aria: string } | null {
  if (strip.onPreviewAttachment) {
    return {
      fn: () => strip.onPreviewAttachment?.(att),
      aria: `Preview ${label}`,
    };
  }
  if (att.kind === "drawing" && strip.onEditDrawing) {
    return { fn: () => strip.onEditDrawing?.(att), aria: `Edit ${label}` };
  }
  return null;
}

function EditableFileChip(props: {
  readonly att: Attachment;
  readonly strip: AttachmentStripProps;
  readonly fileIconSize: number;
  readonly sizeText: string;
}): ReactElement {
  const { att, strip, fileIconSize, sizeText } = props;
  const fileLabel = att.fileName || "Attachment";
  return (
    <div className="att-file-chip ov-inline ov-fg ov-gap-5">
      <FileText size={fileIconSize} aria-hidden="true" />
      <span>
        {fileLabel}
        {sizeText ? ` · ${sizeText}` : ""}
      </span>
      {strip.onRemoveAttachment && (
        <button
          type="button"
          className="att-file-rm ov-fg-3"
          aria-label={`Remove ${fileLabel}`}
          onClick={() => strip.onRemoveAttachment?.(att.id)}
        >
          <X size={10} />
        </button>
      )}
    </div>
  );
}

function EditableItem(props: {
  readonly att: Attachment;
  readonly strip: AttachmentStripProps;
  readonly fileIconSize: number;
}): ReactElement {
  const { att, strip, fileIconSize } = props;
  const label = attachmentAlt(att);
  const sizeText = strip.showBytes ? formatBytes(att.bytes) : "";
  if (!isVisualAttachment(att)) {
    return (
      <EditableFileChip
        att={att}
        strip={strip}
        fileIconSize={fileIconSize}
        sizeText={sizeText}
      />
    );
  }
  const src = attachmentUrl(att, strip.apiBase);
  const title = sizeText ? `${label} (${sizeText})` : undefined;
  const preview = resolvePreviewAction(att, strip, label);
  return (
    <div
      className="att ov-fixed"
      data-hm-attachment={strip.itemDataAttr === "hm" ? att.id : undefined}
    >
      {preview ? (
        <button
          type="button"
          style={{ width: "100%", height: "100%", display: "block" }}
          aria-label={preview.aria}
          title={title}
          onClick={preview.fn}
        >
          <img src={src} alt={label} />
        </button>
      ) : (
        <img src={src} alt={label} title={title} />
      )}
      {att.kind === "drawing" && strip.onEditDrawing && (
        <button
          type="button"
          className="ed"
          aria-label="Edit drawing"
          onClick={() => strip.onEditDrawing?.(att)}
        >
          <Pencil size={10} />
        </button>
      )}
      {strip.onRemoveAttachment && (
        <button
          type="button"
          className="rm"
          aria-label={`Remove ${label}`}
          onClick={() => strip.onRemoveAttachment?.(att.id)}
        >
          <X size={10} />
        </button>
      )}
    </div>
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
      <span className={props.className ?? "send-row-thumbs ov-gap-4"}>
        {props.attachments.map((att) =>
          att.kind === "file" ? (
            <span
              key={att.id}
              className="att-file-chip ov-inline ov-fg ov-gap-5"
            >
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

  const itemClass = props.itemClassName ?? "att ov-fixed";
  return (
    <div
      className={props.className ?? "atts ov-row ov-gap-8"}
      aria-label={props.ariaLabel}
    >
      {props.attachments.map((att) => {
        if (variant === "editable") {
          return (
            <EditableItem
              key={att.id}
              att={att}
              strip={props}
              fileIconSize={fileIconSize}
            />
          );
        }
        if (att.kind === "file") {
          return (
            <a
              key={att.id}
              href={attachmentUrl(att, props.apiBase)}
              target="_blank"
              rel="noopener noreferrer"
              className="att-file-chip ov-inline ov-fg ov-gap-5"
            >
              <FileText size={fileIconSize} aria-hidden="true" />
              <span>{att.fileName}</span>
            </a>
          );
        }
        return (
          <button
            key={att.id}
            type="button"
            className={itemClass}
            aria-label={`Preview ${att.fileName || "attachment"}`}
            onClick={() => props.onPreviewAttachment?.(att)}
          >
            <img
              src={attachmentUrl(att, props.apiBase)}
              alt={attachmentAlt(att)}
            />
          </button>
        );
      })}
    </div>
  );
}
