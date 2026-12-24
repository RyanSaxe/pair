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
  MessageSquare,
  Paperclip,
  Pencil,
  Sparkles,
} from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { useTextareaAutosize } from "../hooks/useTextareaAutosize.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { OverlayCheckbox } from "./OverlayControls.tsx";

export interface ComposerProps {
  variant?: "default" | "embedded";
  mode?: "note" | "ask";
  value: string;
  placeholder: string;
  submitLabel?: string;
  inputId?: string;
  fieldId?: string;
  maxLength?: number;
  accept?: string;
  rows?: number;
  uploading?: boolean;
  attachDisabled?: boolean;
  submitOnCtrlEnterOnly?: boolean;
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
      onMouseDown={(event) => event.preventDefault()}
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
      <OverlayCheckbox
        label="Include in review"
        checked={props.includeInReview ?? false}
        onChange={() => props.onToggleIncludeInReview?.()}
      />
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
  readonly embedded: boolean;
  readonly accept?: string;
  readonly disabled?: boolean;
  readonly fileRef: RefObject<HTMLInputElement | null>;
  readonly onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onOpenDraw?: () => void;
}): ReactElement {
  const btnClass = props.embedded ? "icon-btn hm-tool-btn" : "icon-btn";
  const attachTip = props.embedded ? "Attach image" : "Attach file";
  return (
    <span className="strip-tools">
      {props.canUpload && (
        <>
          <input
            ref={props.fileRef}
            type="file"
            accept={props.accept}
            multiple
            hidden
            onChange={props.onFileChange}
          />
          <button
            type="button"
            className={btnClass}
            data-hm-tool={props.embedded ? "attach" : undefined}
            data-tip={attachTip}
            aria-label={attachTip}
            disabled={props.disabled}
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
          className={btnClass}
          data-hm-tool={props.embedded ? "draw" : undefined}
          data-tip="Draw"
          aria-label="Draw"
          disabled={props.disabled}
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
    (props.mode ?? "note") === "note" &&
    !props.onModeChange &&
    !props.onToggleIncludeInReview
  );
}

function ComposerAttachmentsShelf(props: {
  readonly attachments: readonly Attachment[];
  readonly apiBase: string;
  readonly embedded: boolean;
  readonly onPreviewAttachment?: (att: Attachment) => void;
  readonly onEditDrawing?: (att: Attachment) => void;
  readonly onRemoveAttachment?: (id: string) => void;
}): ReactElement | null {
  if (props.attachments.length === 0) return null;
  return (
    <div className="composer-atts-shelf">
      <AttachmentStrip
        variant="editable"
        attachments={props.attachments}
        apiBase={props.apiBase}
        itemDataAttr={props.embedded ? "hm" : undefined}
        onPreviewAttachment={props.onPreviewAttachment}
        onEditDrawing={props.onEditDrawing}
        onRemoveAttachment={props.onRemoveAttachment}
      />
    </div>
  );
}

function isCtrlEnterKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  return (event.metaKey || event.ctrlKey) && event.key === "Enter";
}

function isPlainEnterKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.altKey;
}

function handleComposerKeyDown(
  event: KeyboardEvent<HTMLTextAreaElement>,
  opts: {
    readonly submitOnCtrlEnterOnly?: boolean;
    readonly mode: "note" | "ask";
    readonly canSubmit: boolean;
    readonly onModeChange?: (mode: "note" | "ask") => void;
    readonly onSubmit: () => void;
  },
): void {
  if (event.nativeEvent.isComposing) return;
  if (opts.submitOnCtrlEnterOnly) {
    if (isCtrlEnterKey(event)) {
      event.preventDefault();
      opts.onSubmit();
    }
    return;
  }
  if (isShiftTabModeToggle(event) && opts.onModeChange) {
    event.preventDefault();
    event.stopPropagation();
    opts.onModeChange(opts.mode === "note" ? "ask" : "note");
    return;
  }
  if (isPlainEnterKey(event)) {
    event.preventDefault();
    event.stopPropagation();
    if (opts.canSubmit) opts.onSubmit();
  }
}

function useTextareaFocusSnapshot(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
): {
  readonly capture: () => void;
  readonly restore: () => void;
} {
  const snapRef = useRef<{
    focused: boolean;
    start: number | null;
    end: number | null;
  }>({ focused: false, start: null, end: null });

  const capture = (): void => {
    const el = textareaRef.current;
    const focused = isTextareaElementFocused(el);
    snapRef.current = {
      focused,
      start: focused ? (el?.selectionStart ?? null) : null,
      end: focused ? (el?.selectionEnd ?? null) : null,
    };
  };

  const restore = (): void => {
    const snap = snapRef.current;
    snapRef.current = { focused: false, start: null, end: null };
    const el = textareaRef.current;
    if (!snap.focused || !el || isTextareaElementFocused(el)) return;
    el.focus({ preventScroll: true });
    if (snap.start === null || snap.end === null) return;
    try {
      el.setSelectionRange(snap.start, snap.end);
    } catch {
      // Ignore selection errors on unsupported environments
    }
  };

  return { capture, restore };
}

function ComposerFooterBox(props: {
  readonly embedded: boolean;
  readonly canUpload: boolean;
  readonly canSubmit: boolean;
  readonly composerProps: ComposerProps;
  readonly fileRef: RefObject<HTMLInputElement | null>;
  readonly onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
}): ReactElement | null {
  const { composerProps: p, embedded, canUpload } = props;
  const hasBar =
    !embedded || canUpload || Boolean(p.onOpenDraw) || Boolean(p.uploading);
  if (p.attachments.length === 0 && !hasBar) return null;
  return (
    <div className="composer-footer">
      <ComposerAttachmentsShelf
        attachments={p.attachments}
        apiBase={p.apiBase}
        embedded={embedded}
        onPreviewAttachment={p.onPreviewAttachment}
        onEditDrawing={p.onEditDrawing}
        onRemoveAttachment={p.onRemoveAttachment}
      />
      {hasBar && (
        <div className="composer-bar">
          <ComposerTools
            canUpload={canUpload}
            embedded={embedded}
            accept={p.accept}
            disabled={p.attachDisabled}
            fileRef={props.fileRef}
            onFileChange={props.onFileChange}
            onOpenDraw={p.onOpenDraw}
          />
          {p.uploading && <span className="hm-upload-status">Uploading…</span>}
          {!embedded && (
            <>
              <span className="grow" />
              {p.rightSlot}
              <ComposerSubmitButton
                canSubmit={props.canSubmit}
                useCheckIcon={shouldUseCheckIcon(p)}
                label={p.submitLabel ?? "Send"}
                onSubmit={p.onSubmit}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function resolveDroppedFiles(
  data: DataTransfer | null,
  acceptsAnyFile: boolean,
): File[] {
  return acceptsAnyFile
    ? Array.from(data?.files ?? [])
    : extractImageFiles(data?.files);
}

function ComposerTextarea(props: {
  readonly embedded: boolean;
  readonly mode: "note" | "ask";
  readonly canSubmit: boolean;
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly composerProps: ComposerProps;
  readonly onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
}): ReactElement {
  const { composerProps: p, embedded } = props;
  return (
    <div
      className={
        embedded ? "composer-scroll hm-composer-scroll" : "composer-scroll"
      }
    >
      <textarea
        ref={props.textareaRef}
        id={p.inputId}
        className={embedded ? "hm-textarea" : undefined}
        data-hm-field={p.fieldId}
        rows={p.rows ?? 1}
        value={p.value}
        maxLength={p.maxLength}
        placeholder={p.placeholder}
        aria-label={p.inputId ? undefined : p.placeholder}
        onChange={(event) => p.onChange(event.target.value)}
        onKeyDown={(event) =>
          handleComposerKeyDown(event, {
            submitOnCtrlEnterOnly: p.submitOnCtrlEnterOnly,
            mode: props.mode,
            canSubmit: props.canSubmit,
            onModeChange: p.onModeChange,
            onSubmit: p.onSubmit,
          })
        }
        onPaste={props.onPaste}
      />
    </div>
  );
}

function useComposerFileDrop(opts: {
  readonly uploadEnabled: boolean;
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly onUploadFiles?: (files: readonly File[]) => void;
  readonly onUploadImage?: (file: File) => void;
}): {
  readonly draggingOver: boolean;
  readonly onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDragLeave: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLDivElement>) => void;
  readonly onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  readonly onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
} {
  const [draggingOver, setDraggingOver] = useState(false);

  const onDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!opts.uploadEnabled) return;
    event.preventDefault();
    setDraggingOver(true);
  };

  const onDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) {
      return;
    }
    setDraggingOver(false);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDraggingOver(false);
    if (!opts.uploadEnabled) return;
    const files = resolveDroppedFiles(
      event.dataTransfer,
      Boolean(opts.onUploadFiles),
    );
    if (files.length === 0) return;
    dispatchUploadedFiles(files, opts.onUploadFiles, opts.onUploadImage);
    opts.textareaRef.current?.focus({ preventScroll: true });
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!opts.uploadEnabled) return;
    const files = extractPastedImages(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    dispatchUploadedFiles(files, opts.onUploadFiles, opts.onUploadImage);
  };

  const onFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    dispatchUploadedFiles(files, opts.onUploadFiles, opts.onUploadImage);
    event.target.value = "";
    opts.textareaRef.current?.focus({ preventScroll: true });
  };

  return {
    draggingOver,
    onDragOver,
    onDragLeave,
    onDrop,
    onPaste,
    onFileChange,
  };
}

function deriveComposerFlags(props: ComposerProps): {
  readonly embedded: boolean;
  readonly mode: "note" | "ask";
  readonly canUpload: boolean;
  readonly uploadEnabled: boolean;
  readonly canSubmit: boolean;
  readonly autoFocus: boolean;
  readonly maxHeight: number | undefined;
} {
  const embedded = props.variant === "embedded";
  const canUpload = Boolean(props.onUploadFiles ?? props.onUploadImage);
  const hasContent =
    props.value.trim().length > 0 || props.attachments.length > 0;
  return {
    embedded,
    mode: props.mode ?? "note",
    canUpload,
    uploadEnabled: canUpload && !props.attachDisabled,
    canSubmit: !props.disabled && hasContent,
    autoFocus: !embedded && props.focusOnOpen !== false,
    maxHeight: embedded ? undefined : 168,
  };
}

export function Composer(props: ComposerProps): ReactElement {
  const flags = deriveComposerFlags(props);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = props.textareaRef ?? internalTextareaRef;
  const focusSnap = useTextareaFocusSnapshot(textareaRef);
  const files = useComposerFileDrop({
    uploadEnabled: flags.uploadEnabled,
    textareaRef,
    onUploadFiles: props.onUploadFiles,
    onUploadImage: props.onUploadImage,
  });
  useTextareaAutosize(textareaRef, props.value, {
    autoFocus: flags.autoFocus,
    fill: props.fill,
    maxHeight: flags.maxHeight,
  });

  const composerBox = (
    <div
      className={files.draggingOver ? "composer drop" : "composer"}
      onDragOver={files.onDragOver}
      onDragLeave={files.onDragLeave}
      onDrop={files.onDrop}
    >
      <ComposerTextarea
        embedded={flags.embedded}
        mode={flags.mode}
        canSubmit={flags.canSubmit}
        textareaRef={textareaRef}
        composerProps={props}
        onPaste={files.onPaste}
      />
      <ComposerFooterBox
        embedded={flags.embedded}
        canUpload={flags.canUpload}
        canSubmit={flags.canSubmit}
        composerProps={props}
        fileRef={fileRef}
        onFileChange={files.onFileChange}
      />
    </div>
  );

  if (flags.embedded) return composerBox;
  return (
    <div
      className="composer-wrap"
      data-mode={flags.mode}
      data-fill={props.fill ? "true" : undefined}
    >
      {composerBox}
      <ComposerFooterMeta
        mode={flags.mode}
        onModeChange={props.onModeChange}
        onCaptureFocus={focusSnap.capture}
        onRestoreFocus={focusSnap.restore}
        includeInReview={props.includeInReview === true}
        onToggleIncludeInReview={props.onToggleIncludeInReview}
      />
    </div>
  );
}
