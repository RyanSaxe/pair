/**
 * Workbench thread reply composer and message attachment renderer: supports
 * multi-file / image upload via Paperclip, clipboard image paste, Draw/Sketch
 * stage launch, editable drawing preview chips, and clickable message
 * attachments (Lightbox for images/drawings, download links for files).
 */
import type {
  ChangeEvent,
  ClipboardEvent,
  DragEvent,
  FormEvent,
  KeyboardEvent,
  ReactElement,
  RefObject,
} from "react";
import { useEffect, useRef, useState } from "react";
import { CornerDownLeft, FileText, Paperclip, Pencil, X } from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { useTextareaAutosize } from "../hooks/useTextareaAutosize.ts";
import { attachmentUrl } from "../transport.ts";

const REPLY_FILE_ACCEPT = "image/*,.pdf,.txt,.md,.json,.csv";
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;

export interface WorkbenchReplyFormProps {
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
  readonly draft: string;
  readonly attachments: readonly Attachment[];
  readonly targetApiBase: string;
  readonly uploading: boolean;
  readonly uploadError: string | null;
  readonly onDraftChange: (text: string) => void;
  readonly onUploadFiles: (files: readonly File[]) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  readonly onEditDrawing: (att: Attachment) => void;
  readonly onOpenDraw: () => void;
  readonly onSubmit: () => void;
}

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || IMAGE_EXT_RE.test(file.name);
}

function extractImagesFromItems(
  items: DataTransferItemList | undefined,
): File[] {
  const out: File[] = [];
  for (const item of Array.from(items ?? [])) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (file) out.push(file);
  }
  return out;
}

function extractPastedImages(data: DataTransfer | null): File[] {
  if (!data) return [];
  const fromFiles = Array.from(data.files ?? []).filter(isImageFile);
  if (fromFiles.length > 0) return fromFiles;
  return extractImagesFromItems(data.items);
}

export function WorkbenchMessageAttachments(props: {
  readonly attachments: readonly Attachment[];
  readonly targetApiBase: string;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement | null {
  if (props.attachments.length === 0) return null;
  return (
    <div className="atts cw-msg-atts">
      {props.attachments.map((att) =>
        att.kind === "file" ? (
          <a
            key={att.id}
            href={attachmentUrl(att, props.targetApiBase)}
            target="_blank"
            rel="noopener noreferrer"
            className="att-file-chip"
          >
            <FileText size={12} aria-hidden="true" />
            <span>{att.fileName}</span>
          </a>
        ) : (
          <button
            key={att.id}
            type="button"
            className="att att-open"
            aria-label={`Preview ${att.fileName || "attachment"}`}
            onClick={() => props.onPreviewAttachment(att)}
          >
            <img
              src={attachmentUrl(att, props.targetApiBase)}
              alt={
                att.kind === "drawing"
                  ? "Drawing"
                  : att.fileName || "Attachment"
              }
            />
          </button>
        ),
      )}
    </div>
  );
}

function PendingAttachmentChips(props: {
  readonly attachments: readonly Attachment[];
  readonly targetApiBase: string;
  readonly onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  readonly onEditDrawing: (att: Attachment) => void;
  readonly onRemoveAttachment: (id: string) => void;
}): ReactElement | null {
  if (props.attachments.length === 0) return null;
  return (
    <div className="atts cw-reply-atts">
      {props.attachments.map((att) =>
        att.kind === "file" ? (
          <div key={att.id} className="att-file-chip">
            <FileText size={12} aria-hidden="true" />
            <span>{att.fileName}</span>
            <button
              type="button"
              className="att-file-rm"
              aria-label={`Remove ${att.fileName}`}
              onClick={() => props.onRemoveAttachment(att.id)}
            >
              <X size={10} />
            </button>
          </div>
        ) : (
          <div key={att.id} className="att">
            <button
              type="button"
              className="att-open cw-att-thumb"
              aria-label={`Preview ${att.fileName || "attachment"}`}
              onClick={() => props.onPreviewAttachment(att, true)}
            >
              <img
                src={attachmentUrl(att, props.targetApiBase)}
                alt={
                  att.kind === "drawing"
                    ? "Drawing"
                    : att.fileName || "Attachment"
                }
              />
            </button>
            {att.kind === "drawing" && (
              <button
                type="button"
                className="ed"
                aria-label="Edit drawing"
                onClick={() => props.onEditDrawing(att)}
              >
                <Pencil size={10} />
              </button>
            )}
            <button
              type="button"
              className="rm"
              aria-label={`Remove ${att.fileName || "attachment"}`}
              onClick={() => props.onRemoveAttachment(att.id)}
            >
              <X size={10} />
            </button>
          </div>
        ),
      )}
    </div>
  );
}

function isTextareaWrapped(el: HTMLTextAreaElement): boolean {
  const cs = window.getComputedStyle(el);
  const lineH = Number.parseFloat(cs.lineHeight) || 20;
  const padY =
    (Number.parseFloat(cs.paddingTop) || 0) +
    (Number.parseFloat(cs.paddingBottom) || 0);
  return el.scrollHeight > Math.ceil(lineH + padY) + 4;
}

function useReplyWrapped(
  composerRef: RefObject<HTMLTextAreaElement | null>,
  draft: string,
): {
  readonly wrapped: boolean;
  readonly checkWrapped: (el: HTMLTextAreaElement) => void;
  readonly resetWrapped: () => void;
} {
  const [wrappedDraft, setWrappedDraft] = useState(false);

  useEffect(() => {
    const el = composerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    let rafId: number | null = null;
    const ro = new ResizeObserver(() => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (el.value.length === 0) {
          setWrappedDraft(false);
        } else if (isTextareaWrapped(el)) {
          setWrappedDraft(true);
        }
      });
    });
    ro.observe(el);
    return (): void => {
      ro.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [composerRef]);

  const checkWrapped = (el: HTMLTextAreaElement): void => {
    if (el.value.length === 0) {
      setWrappedDraft(false);
    } else if (el.value.includes("\n") || isTextareaWrapped(el)) {
      setWrappedDraft(true);
    }
  };

  const resetWrapped = (): void => {
    setWrappedDraft(false);
  };

  const wrapped = draft.length > 0 && (draft.includes("\n") || wrappedDraft);
  return { wrapped, checkWrapped, resetWrapped };
}

function ReplyUploadStatus(props: {
  readonly uploading: boolean;
  readonly uploadError: string | null;
}): ReactElement | null {
  if (!props.uploading && !props.uploadError) return null;
  return (
    <div
      className={
        props.uploadError ? "cw-reply-status is-err" : "cw-reply-status"
      }
    >
      {props.uploadError ?? "Uploading…"}
    </div>
  );
}

export function WorkbenchReplyForm(
  props: WorkbenchReplyFormProps,
): ReactElement {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  const { composerRef, draft } = props;
  const canSend =
    !props.uploading &&
    (draft.trim().length > 0 || props.attachments.length > 0);

  useTextareaAutosize(composerRef, draft, {
    autoFocus: false,
    maxHeight: 168,
  });

  const { wrapped, checkWrapped, resetWrapped } = useReplyWrapped(
    composerRef,
    draft,
  );
  const isCompact = props.attachments.length === 0 && !wrapped;

  const handleSubmit = (ev: FormEvent<HTMLFormElement>): void => {
    ev.preventDefault();
    if (canSend) {
      resetWrapped();
      props.onSubmit();
    }
  };

  const handleKeyDown = (ev: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (ev.nativeEvent.isComposing) return;
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      if (canSend) props.onSubmit();
    }
  };

  const handlePaste = (ev: ClipboardEvent<HTMLTextAreaElement>): void => {
    const images = extractPastedImages(ev.clipboardData);
    if (images.length === 0) return;
    ev.preventDefault();
    props.onUploadFiles(images);
  };

  const handleDragOver = (ev: DragEvent<HTMLDivElement>): void => {
    if (!ev.dataTransfer?.types.includes("Files")) return;
    ev.preventDefault();
    setDraggingOver(true);
  };

  const handleDragLeave = (ev: DragEvent<HTMLDivElement>): void => {
    const related = ev.relatedTarget;
    if (related instanceof Node && ev.currentTarget.contains(related)) return;
    setDraggingOver(false);
  };

  const handleDrop = (ev: DragEvent<HTMLDivElement>): void => {
    const files = Array.from(ev.dataTransfer?.files ?? []);
    if (files.length === 0) {
      setDraggingOver(false);
      return;
    }
    ev.preventDefault();
    setDraggingOver(false);
    props.onUploadFiles(files);
    composerRef.current?.focus({ preventScroll: true });
  };

  const handleFileChange = (ev: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(ev.target.files ?? []);
    if (files.length > 0) props.onUploadFiles(files);
    ev.target.value = "";
  };

  return (
    <form className="cw-reply" data-mode="ask" onSubmit={handleSubmit}>
      <ReplyUploadStatus
        uploading={props.uploading}
        uploadError={props.uploadError}
      />
      <div
        className={
          draggingOver
            ? "composer cw-reply-card drop"
            : "composer cw-reply-card"
        }
        data-compact={isCompact ? "true" : undefined}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <div className="composer-scroll cw-reply-scroll">
          <textarea
            ref={props.composerRef}
            rows={1}
            placeholder="Reply…"
            aria-label="Reply"
            value={props.draft}
            onChange={(ev) => {
              checkWrapped(ev.currentTarget);
              props.onDraftChange(ev.currentTarget.value);
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />
        </div>
        <div className="composer-footer">
          {props.attachments.length > 0 && (
            <div className="composer-atts-shelf">
              <PendingAttachmentChips
                attachments={props.attachments}
                targetApiBase={props.targetApiBase}
                onPreviewAttachment={props.onPreviewAttachment}
                onEditDrawing={props.onEditDrawing}
                onRemoveAttachment={props.onRemoveAttachment}
              />
            </div>
          )}
          <div className="composer-bar cw-reply-bar">
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={REPLY_FILE_ACCEPT}
              hidden
              onChange={handleFileChange}
            />
            <span className="strip-tools">
              <button
                type="button"
                className="icon-btn cw-reply-tool"
                aria-label="Attach image or file"
                data-tip="Attach"
                onClick={() => fileRef.current?.click()}
              >
                <Paperclip size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn cw-reply-tool"
                aria-label="Draw or sketch"
                data-tip="Draw"
                onClick={props.onOpenDraw}
              >
                <Pencil size={15} aria-hidden="true" />
              </button>
            </span>
            <span className="grow" />
            <button
              type="submit"
              className="enter cw-send"
              data-ready={canSend ? "" : undefined}
              disabled={!canSend}
              aria-label="Send reply"
            >
              <CornerDownLeft size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
