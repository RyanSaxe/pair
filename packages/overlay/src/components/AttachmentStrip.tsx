import { type ReactElement, useRef, useState } from "react";
import {
  useReplyFrame,
  useReplyFrameVisibility,
} from "../hooks/useLivePagePreview.ts";
import { resolveReplyBase, attachmentUrl } from "../transport.ts";
import { FileText, Pencil, X } from "lucide-react";
import type {
  Attachment,
  SourceRef,
  StepRef,
} from "@ryansaxe/pair-protocol/overlay-types";
import { isSafeLinkHref, renderInlineMarkdown } from "../lib/markdown.tsx";

function postReplyFrameInit(
  iframe: HTMLIFrameElement | null,
  theme: "light" | "dark",
): void {
  const win = iframe?.contentWindow;
  if (!win) return;
  win.postMessage({ type: "pair-reply-theme", theme }, "*");
  win.postMessage({ type: "pair-reply-measure" }, "*");
}

function buildReplyFrameSrc(props: {
  readonly apiBase: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly kind: "html" | "tsx";
  readonly theme: "light" | "dark";
  readonly frameId: string;
}): string {
  const params = new URLSearchParams({
    kind: props.kind,
    theme: props.theme,
    frameId: props.frameId,
  });
  return `${resolveReplyBase(props.apiBase)}/${encodeURIComponent(props.threadId)}/${encodeURIComponent(props.messageId)}?${params.toString()}`;
}

function buildReplyFrameAttrs(opts: {
  readonly frame: ReturnType<typeof useReplyFrame>;
  readonly visible: boolean;
  readonly hidden: boolean;
  readonly theme: "light" | "dark";
}) {
  const { frame, visible, hidden, theme } = opts;
  const inFlow = !hidden && frame.measured && frame.height > 0;
  const style = inFlow
    ? { height: `${frame.height}px`, touchAction: "pan-y", colorScheme: theme }
    : { touchAction: "pan-y", colorScheme: theme };
  return {
    "data-measured": String(frame.measured),
    "data-revealed": String(visible),
    "data-loading": inFlow ? undefined : "true",
    "data-animate-height": frame.animateHeight && visible ? "true" : undefined,
    "aria-hidden": !visible || undefined,
    tabIndex: visible ? undefined : -1,
    style,
  };
}

function resolveReplySlotStyle(
  nearViewport: boolean,
  measured: boolean,
  height: number,
): { readonly height?: string; readonly minHeight?: string } | undefined {
  if (!nearViewport) {
    return height > 0 ? { height: `${height}px` } : undefined;
  }
  if (!measured) {
    return { minHeight: `${height > 0 ? height : 88}px` };
  }
  return undefined;
}

function ReplyFrame(props: {
  readonly apiBase: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly kind: "html" | "tsx";
  readonly theme: "light" | "dark";
  readonly hidden?: boolean;
}): ReactElement {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const frameId = `${props.threadId}:${props.messageId}:${props.kind}`;
  const nearViewport = useReplyFrameVisibility(slotRef, frameId);
  const frame = useReplyFrame(iframeRef, frameId, {
    theme: props.theme,
    active: nearViewport,
  });
  const [initialTheme] = useState(() => props.theme);
  const src = buildReplyFrameSrc({ ...props, theme: initialTheme, frameId });
  const visible = frame.revealed && !props.hidden;
  const title =
    props.kind === "tsx" ? "Interactive component reply" : "Rich HTML reply";
  const slotStyle = resolveReplySlotStyle(
    nearViewport,
    frame.measured,
    frame.height,
  );
  return (
    <div ref={slotRef} className="reply-frame-slot ov-min0" style={slotStyle}>
      {frame.failed && !props.hidden && (
        <output className="reply-frame-fallback ov-fg-2">
          Could not load rich reply.
        </output>
      )}
      {nearViewport ? (
        <iframe
          ref={iframeRef}
          className="reply-frame ov-min0"
          data-reply-kind={props.kind}
          {...buildReplyFrameAttrs({
            frame,
            visible,
            hidden: Boolean(props.hidden),
            theme: props.theme,
          })}
          src={src}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          scrolling="no"
          title={title}
          onLoad={() => postReplyFrameInit(iframeRef.current, props.theme)}
        />
      ) : (
        !props.hidden && (
          <div className="reply-frame-placeholder" aria-hidden="true" />
        )
      )}
    </div>
  );
}

const STEP_META: Readonly<
  Record<StepRef["status"], { dotClass: string; label: string }>
> = {
  done: { dotClass: "status-dot is-ok", label: "Done" },
  running: {
    dotClass: "status-dot is-accent is-pulse",
    label: "Running",
  },
  error: { dotClass: "status-dot is-red", label: "Error" },
  pending: { dotClass: "status-dot", label: "Pending" },
};

function firstStringField(obj: object, keys: readonly string[]): string {
  for (const key of keys) {
    const val: unknown = Reflect.get(obj, key);
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return "";
}

function resolveStepMeta(status: string): { dotClass: string; label: string } {
  if (status === "active") return STEP_META.running;
  if (status === "done" || status === "running" || status === "error") {
    return STEP_META[status];
  }
  return STEP_META.pending;
}

function renderSourceChip(src: SourceRef, idx: number): ReactElement | null {
  const label = firstStringField(src, ["label", "title", "path", "url"]);
  if (!label) return null;
  const hint = firstStringField(src, ["path", "excerpt"]);
  const tooltip = hint && hint !== label ? hint : undefined;
  const href = firstStringField(src, ["url"]);
  if (href && isSafeLinkHref(href)) {
    return (
      <a
        key={`${idx}:${label}`}
        className="source-chip ov-fg-2"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={tooltip}
      >
        {label}
      </a>
    );
  }
  return (
    <span
      key={`${idx}:${label}`}
      className="source-chip ov-fg-2"
      title={tooltip}
    >
      {label}
    </span>
  );
}

function renderStepRow(step: StepRef, idx: number): ReactElement | null {
  const text = firstStringField(step, ["title", "label", "detail"]);
  if (!text) return null;
  const meta = resolveStepMeta(firstStringField(step, ["status"]));
  const detail = firstStringField(step, ["detail"]);
  const fullText = detail && detail !== text ? `${text} — ${detail}` : text;
  return (
    <div key={`${idx}:${text}`} className="step-item ov-gap-6">
      <span className={meta.dotClass} aria-hidden="true" />
      <span className="step-label ov-fixed ov-fg">{meta.label}</span>
      <span className="ov-fg-2">{renderInlineMarkdown(fullText)}</span>
    </div>
  );
}

export function MessageSourcesAndSteps(props: {
  readonly sources?: readonly SourceRef[];
  readonly steps?: readonly StepRef[];
}): ReactElement | null {
  const sourceChips = (props.sources ?? [])
    .map((src, idx) => renderSourceChip(src, idx))
    .filter((el): el is ReactElement => el !== null);
  const stepRows = (props.steps ?? [])
    .map((step, idx) => renderStepRow(step, idx))
    .filter((el): el is ReactElement => el !== null);
  if (sourceChips.length === 0 && stepRows.length === 0) return null;
  return (
    <>
      {sourceChips.length > 0 && (
        <div className="reply-sources ov-gap-6">{sourceChips}</div>
      )}
      {stepRows.length > 0 && (
        <div className="steps-list ov-fg-2 ov-gap-4">{stepRows}</div>
      )}
    </>
  );
}

export function MessageRichFrames(props: {
  readonly apiBase: string;
  readonly threadId?: string;
  readonly messageId?: string;
  readonly html?: string;
  readonly tsx?: string;
  readonly theme: "light" | "dark";
  readonly hidden?: boolean;
}): ReactElement | null {
  const { apiBase, threadId, messageId, theme, hidden } = props;
  if (!threadId || !messageId) return null;
  const kinds = (["tsx", "html"] as const).filter((kind) =>
    props[kind]?.trim(),
  );
  return (
    <>
      {kinds.map((kind) => (
        <ReplyFrame
          key={kind}
          apiBase={apiBase}
          threadId={threadId}
          messageId={messageId}
          kind={kind}
          theme={theme}
          hidden={hidden}
        />
      ))}
    </>
  );
}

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

const imgDims = (att: Attachment) => ({
  width: att.width > 0 ? att.width : undefined,
  height: att.height > 0 ? att.height : undefined,
  decoding: "async" as const,
});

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
          <img src={src} alt={label} {...imgDims(att)} />
        </button>
      ) : (
        <img src={src} alt={label} title={title} {...imgDims(att)} />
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
              {...imgDims(att)}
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
              {...imgDims(att)}
            />
          </button>
        );
      })}
    </div>
  );
}
