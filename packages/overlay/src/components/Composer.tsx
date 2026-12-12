/**
 * Claude-style hairline auto-growing composer shared across new notes, new
 * questions, edits, thread popovers, and inline Command Sheet replies.
 * Enter submits via the inline return arrow; Shift+Enter and Cmd/Ctrl+Enter
 * insert newlines; Note/Ask toggle and Paperclip/Pencil utilities sit in one
 * quiet row below the hairline box.
 */
import type {
  ChangeEvent,
  ClipboardEvent,
  DragEvent,
  KeyboardEvent,
  ReactElement,
  ReactNode,
} from "react";
import { useRef, useState } from "react";
import {
  Check,
  CornerDownLeft,
  FileText,
  MessageSquare,
  Paperclip,
  Pencil,
  Sparkles,
  X,
} from "lucide-react";
import type { Attachment } from "@pair/protocol/overlay-types";
import { useTextareaAutosize } from "../hooks/useTextareaAutosize.ts";
import { attachmentUrl } from "../transport.ts";

export interface ComposerProps {
  mode: "note" | "ask";
  value: string;
  placeholder: string;
  submitLabel: string;
  attachments: Attachment[];
  apiBase: string;
  autoFocus?: boolean;
  includeInReview?: boolean;
  onModeChange?: (mode: "note" | "ask") => void;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onUploadImage?: (file: File) => void;
  onRemoveAttachment?: (attachmentId: string) => void;
  onPreviewAttachment?: (attachment: Attachment) => void;
  onEditDrawing?: (attachment: Attachment) => void;
  onOpenDraw?: () => void;
  onToggleIncludeInReview?: () => void;
  rightSlot?: ReactNode;
}

const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;

function extractImageFiles(files: FileList | null | undefined): File[] {
  if (!files) return [];
  const images: File[] = [];
  for (const file of Array.from(files)) {
    if (file.type.startsWith("image/") || IMAGE_FILE_EXT_RE.test(file.name)) {
      images.push(file);
    }
  }
  return images;
}

function insertNewlineAtCursor(
  el: HTMLTextAreaElement,
  value: string,
  onChange: (next: string) => void,
): void {
  const start = el.selectionStart ?? value.length;
  const end = el.selectionEnd ?? value.length;
  if (typeof el.setRangeText === "function") {
    el.setRangeText("\n", start, end, "end");
    onChange(el.value);
    return;
  }
  const next = `${value.slice(0, start)}\n${value.slice(end)}`;
  el.value = next;
  try {
    el.setSelectionRange(start + 1, start + 1);
  } catch {
    // Ignore selection range errors on unsupported inputs
  }
  onChange(next);
}

function ComposerAttachments(props: {
  attachments: Attachment[];
  apiBase: string;
  onPreviewAttachment?: (att: Attachment) => void;
  onEditDrawing?: (att: Attachment) => void;
  onRemoveAttachment?: (id: string) => void;
}): ReactElement | null {
  if (props.attachments.length === 0) return null;
  return (
    <div className="atts">
      {props.attachments.map((att) =>
        att.kind === "file" ? (
          <div key={att.id} className="att-file-chip">
            <FileText size={13} aria-hidden="true" />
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
        ) : (
          <div key={att.id} className="att">
            <button
              type="button"
              style={{ width: "100%", height: "100%", display: "block" }}
              aria-label="Preview attachment"
              onClick={() => props.onPreviewAttachment?.(att)}
            >
              <img
                src={attachmentUrl(att, props.apiBase)}
                alt={
                  att.kind === "drawing"
                    ? "Drawing"
                    : att.fileName || "Attachment"
                }
              />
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
        ),
      )}
    </div>
  );
}

function ModeToggle(props: {
  mode: "note" | "ask";
  onModeChange: (mode: "note" | "ask") => void;
}): ReactElement {
  return (
    <fieldset className="mode-inline" aria-label="Annotation mode">
      <button
        type="button"
        className={props.mode === "note" ? "mode-pill on note" : "mode-pill"}
        aria-pressed={props.mode === "note"}
        onClick={() => props.onModeChange("note")}
      >
        <MessageSquare size={12} aria-hidden="true" />
        <span>Note</span>
      </button>
      <button
        type="button"
        className={props.mode === "ask" ? "mode-pill on ask" : "mode-pill"}
        aria-pressed={props.mode === "ask"}
        onClick={() => props.onModeChange("ask")}
      >
        <Sparkles size={12} aria-hidden="true" />
        <span>Ask</span>
      </button>
    </fieldset>
  );
}

export function Composer(props: ComposerProps): ReactElement {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  useTextareaAutosize(textareaRef, props.value, props.autoFocus !== false);
  const canSubmit =
    props.value.trim().length > 0 || props.attachments.length > 0;

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key !== "Enter") return;
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      insertNewlineAtCursor(event.currentTarget, props.value, props.onChange);
      return;
    }
    if (!event.shiftKey && !event.altKey) {
      event.preventDefault();
      if (canSubmit) props.onSubmit();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = extractImageFiles(event.clipboardData?.files);
    if (files.length > 0 && props.onUploadImage) {
      event.preventDefault();
      for (const file of files) props.onUploadImage(file);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDraggingOver(false);
    const files = extractImageFiles(event.dataTransfer?.files);
    if (files.length > 0 && props.onUploadImage) {
      for (const file of files) props.onUploadImage(file);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) {
      return;
    }
    setDraggingOver(false);
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file && props.onUploadImage) props.onUploadImage(file);
    event.target.value = "";
  };

  const tools = (
    <span className="strip-tools">
      {props.onUploadImage && (
        <>
          <input ref={fileRef} type="file" hidden onChange={handleFileChange} />
          <button
            type="button"
            className="icon-btn"
            data-tip="Attach file"
            aria-label="Attach file"
            onClick={() => fileRef.current?.click()}
          >
            <span className="ic">
              <Paperclip size={15} />
            </span>
          </button>
        </>
      )}
      {props.onOpenDraw && (
        <button
          type="button"
          className="icon-btn"
          data-tip="Draw"
          aria-label="Draw"
          onClick={props.onOpenDraw}
        >
          <span className="ic">
            <Pencil size={15} />
          </span>
        </button>
      )}
    </span>
  );

  return (
    <div
      className="composer-wrap"
      data-mode={props.mode}
      onDragOver={(event) => {
        if (!props.onUploadImage) return;
        event.preventDefault();
        setDraggingOver(true);
      }}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className={draggingOver ? "composer drop" : "composer"}>
        <ComposerAttachments
          attachments={props.attachments}
          apiBase={props.apiBase}
          onPreviewAttachment={props.onPreviewAttachment}
          onEditDrawing={props.onEditDrawing}
          onRemoveAttachment={props.onRemoveAttachment}
        />
        <div className="field">
          <textarea
            ref={textareaRef}
            rows={1}
            value={props.value}
            placeholder={props.placeholder}
            aria-label={props.placeholder}
            onChange={(event) => props.onChange(event.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />
        </div>
      </div>

      <div className="strip">
        {props.onModeChange ? (
          <>
            <ModeToggle mode={props.mode} onModeChange={props.onModeChange} />
            <span className="grow" />
            {tools}
            <button
              type="button"
              className="enter"
              disabled={!canSubmit}
              aria-label={props.submitLabel}
              onClick={props.onSubmit}
            >
              <span>{props.submitLabel}</span>
              <CornerDownLeft size={12} aria-hidden="true" />
            </button>
          </>
        ) : (
          <>
            {tools}
            <span className="grow" />
            {props.rightSlot}
            {props.onToggleIncludeInReview && (
              <label
                className="check"
                data-checked={props.includeInReview === true ? "true" : "false"}
              >
                <input
                  type="checkbox"
                  checked={props.includeInReview === true}
                  onChange={props.onToggleIncludeInReview}
                  style={{
                    position: "absolute",
                    opacity: 0,
                    pointerEvents: "none",
                  }}
                />
                <i>
                  <Check size={10} strokeWidth={3} />
                </i>
                <span>Include in review</span>
              </label>
            )}
            <button
              type="button"
              className="enter"
              disabled={!canSubmit}
              aria-label={props.submitLabel}
              onClick={props.onSubmit}
            >
              <span>{props.submitLabel}</span>
              <CornerDownLeft size={12} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
