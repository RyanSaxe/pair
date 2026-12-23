/**
 * Claude-style hairline auto-growing composer shared across new notes, new
 * questions, edits, thread popovers, and inline Command Sheet replies.
 * Enter and Cmd/Ctrl+Enter submit via the inline return arrow; Shift+Enter
 * inserts newlines; Note/Ask toggle and Paperclip/Pencil utilities sit in one
 * quiet row below the hairline box.
 */
import type {
  ChangeEvent,
  ClipboardEvent,
  DragEvent,
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
  ReactNode,
  RefObject,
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
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { useTextareaAutosize } from "../hooks/useTextareaAutosize.ts";
import { attachmentUrl } from "../transport.ts";

export interface ComposerProps {
  mode: "note" | "ask";
  value: string;
  placeholder: string;
  submitLabel: string;
  attachments: readonly Attachment[];
  apiBase: string;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
  focusOnOpen?: boolean;
  fill?: boolean;
  includeInReview?: boolean;
  onModeChange?: (mode: "note" | "ask") => void;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onUploadImage?: (file: File) => void;
  onUploadFiles?: (files: readonly File[]) => void;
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

function ComposerAttachments(props: {
  attachments: readonly Attachment[];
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

function isShiftTabModeToggle(
  event: KeyboardEvent<HTMLTextAreaElement>,
): boolean {
  return (
    event.key === "Tab" &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  );
}

function preventModeMouseDown(event: ReactMouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

function ModeToggle(props: {
  mode: "note" | "ask";
  onModeChange: (mode: "note" | "ask") => void;
  onCaptureFocus?: () => void;
  onRestoreFocus?: () => void;
}): ReactElement {
  const handlePointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    props.onCaptureFocus?.();
    if (event.pointerType === "mouse") {
      event.preventDefault();
    }
  };
  const handleSelect = (next: "note" | "ask"): void => {
    props.onModeChange(next);
    props.onRestoreFocus?.();
  };
  return (
    <fieldset className="mode-inline" aria-label="Annotation mode">
      <button
        type="button"
        tabIndex={-1}
        className={props.mode === "note" ? "mode-pill on note" : "mode-pill"}
        aria-pressed={props.mode === "note"}
        data-tip={props.mode === "note" ? undefined : "Note · Shift+Tab"}
        onPointerDown={handlePointerDown}
        onMouseDown={preventModeMouseDown}
        onClick={() => handleSelect("note")}
      >
        <MessageSquare size={12} aria-hidden="true" />
        <span>Note</span>
      </button>
      <button
        type="button"
        tabIndex={-1}
        className={props.mode === "ask" ? "mode-pill on ask" : "mode-pill"}
        aria-pressed={props.mode === "ask"}
        data-tip={props.mode === "ask" ? undefined : "Ask · Shift+Tab"}
        onPointerDown={handlePointerDown}
        onMouseDown={preventModeMouseDown}
        onClick={() => handleSelect("ask")}
      >
        <Sparkles size={12} aria-hidden="true" />
        <span>Ask</span>
      </button>
    </fieldset>
  );
}

function isTextareaElementFocused(el: HTMLTextAreaElement | null): boolean {
  if (!el) return false;
  const root = el.getRootNode();
  const active =
    root instanceof ShadowRoot ? root.activeElement : document.activeElement;
  return active === el;
}

function ComposerSubmitButton(props: {
  canSubmit: boolean;
  useCheckIcon: boolean;
  label: string;
  onSubmit: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="enter"
      disabled={!props.canSubmit}
      data-ready={props.canSubmit ? "true" : undefined}
      data-tip={props.label}
      aria-label={props.label}
      onClick={props.onSubmit}
    >
      <span className="ic">
        {props.useCheckIcon ? (
          <Check size={15} strokeWidth={2.4} />
        ) : (
          <CornerDownLeft size={15} />
        )}
      </span>
    </button>
  );
}

function ComposerFooterMeta(props: {
  mode: "note" | "ask";
  onModeChange?: (mode: "note" | "ask") => void;
  onCaptureFocus: () => void;
  onRestoreFocus: () => void;
  includeInReview: boolean;
  onToggleIncludeInReview?: () => void;
}): ReactElement | null {
  if (props.onModeChange) {
    return (
      <div className="composer-meta">
        <ModeToggle
          mode={props.mode}
          onModeChange={props.onModeChange}
          onCaptureFocus={props.onCaptureFocus}
          onRestoreFocus={props.onRestoreFocus}
        />
      </div>
    );
  }
  if (!props.onToggleIncludeInReview) return null;
  return (
    <div className="composer-meta">
      <label
        className="check"
        data-checked={props.includeInReview ? "true" : "false"}
      >
        <input
          type="checkbox"
          checked={props.includeInReview}
          onChange={props.onToggleIncludeInReview}
          style={{ position: "absolute", opacity: 0, pointerEvents: "none" }}
        />
        <i>
          <Check size={10} strokeWidth={3} />
        </i>
        <span>Include in review</span>
      </label>
    </div>
  );
}

function extractPastedImages(data: DataTransfer | null): File[] {
  if (!data) return [];
  const fromFiles = extractImageFiles(data.files);
  if (fromFiles.length > 0) return fromFiles;
  const out: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (file) out.push(file);
  }
  return out;
}

function dispatchUploadedFiles(
  files: readonly File[],
  onUploadFiles?: (files: readonly File[]) => void,
  onUploadImage?: (file: File) => void,
): void {
  if (files.length === 0) return;
  if (onUploadFiles) {
    onUploadFiles(files);
    return;
  }
  if (!onUploadImage) return;
  for (const file of files) onUploadImage(file);
}

function ComposerTools(props: {
  readonly canUpload: boolean;
  readonly fileRef: RefObject<HTMLInputElement | null>;
  readonly onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onOpenDraw?: () => void;
}): ReactElement {
  return (
    <span className="strip-tools">
      {props.canUpload && (
        <>
          <input
            ref={props.fileRef}
            type="file"
            multiple
            hidden
            onChange={props.onFileChange}
          />
          <button
            type="button"
            className="icon-btn"
            data-tip="Attach file"
            aria-label="Attach file"
            onClick={() => props.fileRef.current?.click()}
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
}

function shouldUseCheckIcon(props: ComposerProps): boolean {
  return (
    props.mode === "note" &&
    !props.onModeChange &&
    !props.onToggleIncludeInReview
  );
}

export function Composer(props: ComposerProps): ReactElement {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = props.textareaRef ?? internalTextareaRef;
  const focusSnapshotRef = useRef<{
    focused: boolean;
    start: number | null;
    end: number | null;
  }>({ focused: false, start: null, end: null });
  const [draggingOver, setDraggingOver] = useState(false);
  const canUpload = Boolean(props.onUploadFiles ?? props.onUploadImage);
  useTextareaAutosize(textareaRef, props.value, {
    autoFocus: props.focusOnOpen !== false,
    fill: props.fill,
    maxHeight: 168,
  });

  const captureTextareaFocus = (): void => {
    const el = textareaRef.current;
    const focused = isTextareaElementFocused(el);
    focusSnapshotRef.current = {
      focused,
      start: focused ? (el?.selectionStart ?? null) : null,
      end: focused ? (el?.selectionEnd ?? null) : null,
    };
  };

  const restoreTextareaFocus = (): void => {
    const snap = focusSnapshotRef.current;
    focusSnapshotRef.current = { focused: false, start: null, end: null };
    const el = textareaRef.current;
    if (!snap.focused || !el || isTextareaElementFocused(el)) return;
    el.focus({ preventScroll: true });
    if (snap.start !== null && snap.end !== null) {
      try {
        el.setSelectionRange(snap.start, snap.end);
      } catch {
        // Ignore selection errors on unsupported environments
      }
    }
  };
  const canSubmit =
    !props.disabled &&
    (props.value.trim().length > 0 || props.attachments.length > 0);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (isShiftTabModeToggle(event) && props.onModeChange) {
      event.preventDefault();
      event.stopPropagation();
      props.onModeChange(props.mode === "note" ? "ask" : "note");
      return;
    }
    if (event.key !== "Enter") return;
    if (!event.shiftKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      if (canSubmit) props.onSubmit();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!canUpload) return;
    const files = extractPastedImages(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    dispatchUploadedFiles(files, props.onUploadFiles, props.onUploadImage);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDraggingOver(false);
    if (!canUpload) return;
    const files = props.onUploadFiles
      ? Array.from(event.dataTransfer?.files ?? [])
      : extractImageFiles(event.dataTransfer?.files);
    if (files.length === 0) return;
    dispatchUploadedFiles(files, props.onUploadFiles, props.onUploadImage);
    textareaRef.current?.focus({ preventScroll: true });
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) {
      return;
    }
    setDraggingOver(false);
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    dispatchUploadedFiles(files, props.onUploadFiles, props.onUploadImage);
    event.target.value = "";
    textareaRef.current?.focus({ preventScroll: true });
  };

  return (
    <div
      className="composer-wrap"
      data-mode={props.mode}
      data-fill={props.fill ? "true" : undefined}
      onDragOver={(event) => {
        if (!canUpload) return;
        event.preventDefault();
        setDraggingOver(true);
      }}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className={draggingOver ? "composer drop" : "composer"}>
        <div className="composer-scroll">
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
        <div className="composer-footer">
          {props.attachments.length > 0 && (
            <div className="composer-atts-shelf">
              <ComposerAttachments
                attachments={props.attachments}
                apiBase={props.apiBase}
                onPreviewAttachment={props.onPreviewAttachment}
                onEditDrawing={props.onEditDrawing}
                onRemoveAttachment={props.onRemoveAttachment}
              />
            </div>
          )}
          <div className="composer-bar">
            <ComposerTools
              canUpload={canUpload}
              fileRef={fileRef}
              onFileChange={handleFileChange}
              onOpenDraw={props.onOpenDraw}
            />
            <span className="grow" />
            {props.rightSlot}
            <ComposerSubmitButton
              canSubmit={canSubmit}
              useCheckIcon={shouldUseCheckIcon(props)}
              label={props.submitLabel}
              onSubmit={props.onSubmit}
            />
          </div>
        </div>
      </div>

      <ComposerFooterMeta
        mode={props.mode}
        onModeChange={props.onModeChange}
        onCaptureFocus={captureTextareaFocus}
        onRestoreFocus={restoreTextareaFocus}
        includeInReview={props.includeInReview === true}
        onToggleIncludeInReview={props.onToggleIncludeInReview}
      />
    </div>
  );
}
