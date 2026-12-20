/**
 * Workbench thread reply composer and message attachment renderer: supports
 * multi-file / image upload via Paperclip, clipboard image paste, Draw/Sketch
 * stage launch, editable drawing preview chips, and clickable message
 * attachments (Lightbox for images/drawings, download links for files).
 */
import type {
  ChangeEvent,
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
  ReactElement,
  RefObject,
} from "react";
import { useLayoutEffect, useRef } from "react";
import { CornerDownLeft, FileText, Paperclip, Pencil, X } from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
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

function syncComposerHeight(
  el: HTMLTextAreaElement | null,
  draft: string,
  shrank: boolean,
): void {
  if (!el) return;
  const currentHeight = Number.parseFloat(el.style.height) || 0;
  if (draft.length === 0) {
    if (el.style.height !== "") el.style.height = "";
    return;
  }
  if (shrank && currentHeight > 28) {
    el.style.height = "auto";
  }
  const nextCss = `${Math.min(84, Math.max(28, el.scrollHeight))}px`;
  if (el.style.height !== nextCss) {
    el.style.height = nextCss;
  }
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

export function WorkbenchReplyForm(
  props: WorkbenchReplyFormProps,
): ReactElement {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const prevDraftLenRef = useRef(props.draft.length);
  const { composerRef, draft } = props;
  const canSend =
    !props.uploading &&
    (draft.trim().length > 0 || props.attachments.length > 0);

  useLayoutEffect(() => {
    const shrank = draft.length < prevDraftLenRef.current;
    prevDraftLenRef.current = draft.length;
    syncComposerHeight(composerRef.current, draft, shrank);
  }, [composerRef, draft]);

  const handleSubmit = (ev: FormEvent<HTMLFormElement>): void => {
    ev.preventDefault();
    if (canSend) props.onSubmit();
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

  const handleFileChange = (ev: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(ev.target.files ?? []);
    if (files.length > 0) props.onUploadFiles(files);
    ev.target.value = "";
  };

  return (
    <form className="cw-reply" onSubmit={handleSubmit}>
      <PendingAttachmentChips
        attachments={props.attachments}
        targetApiBase={props.targetApiBase}
        onPreviewAttachment={props.onPreviewAttachment}
        onEditDrawing={props.onEditDrawing}
        onRemoveAttachment={props.onRemoveAttachment}
      />
      {(props.uploading || props.uploadError) && (
        <div
          className={
            props.uploadError ? "cw-reply-status is-err" : "cw-reply-status"
          }
        >
          {props.uploadError ?? "Uploading…"}
        </div>
      )}
      <div className="cw-reply-bar">
        <textarea
          ref={props.composerRef}
          rows={1}
          placeholder="Reply…"
          aria-label="Reply"
          value={props.draft}
          onChange={(ev) => props.onDraftChange(ev.currentTarget.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        />
        <input
          ref={fileRef}
          type="file"
          multiple
          accept={REPLY_FILE_ACCEPT}
          hidden
          onChange={handleFileChange}
        />
        <div className="cw-reply-tools">
          <button
            type="button"
            className="icon-btn cw-reply-tool"
            aria-label="Attach image or file"
            data-tip="Attach"
            onClick={() => fileRef.current?.click()}
          >
            <Paperclip size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn cw-reply-tool"
            aria-label="Draw or sketch"
            data-tip="Draw"
            onClick={props.onOpenDraw}
          >
            <Pencil size={14} aria-hidden="true" />
          </button>
          <button
            type="submit"
            className="cw-send"
            data-ready={canSend ? "" : undefined}
            disabled={!canSend}
            aria-label="Send reply"
          >
            <CornerDownLeft size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    </form>
  );
}
