import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import {
  Check,
  CornerDownLeft,
  MessageSquare,
  Paperclip,
  Pencil,
  Sparkles,
} from "lucide-react";
import { useTextareaAutosize } from "../hooks/useDomPrimitives.ts";
import {
  isCoarsePointer,
  lockTapGeometry,
  useVisualViewportSelect,
} from "../viewport.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { OverlayCheckbox } from "./OverlayControls.tsx";

interface ComposerProps {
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
  return Array.from(files).filter(
    (f) => f.type.startsWith("image/") || IMAGE_FILE_EXT_RE.test(f.name),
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

function isTextareaFocused(el: HTMLTextAreaElement | null): boolean {
  if (!el) return false;
  const root = el.getRootNode();
  return (
    (root instanceof ShadowRoot
      ? root.activeElement
      : document.activeElement) === el
  );
}

const isShiftTabKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean =>
  event.key === "Tab" &&
  event.shiftKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.altKey;

const isCtrlEnterKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean =>
  (event.metaKey || event.ctrlKey) && event.key === "Enter";

const isPlainEnterKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean =>
  event.key === "Enter" && !event.shiftKey && !event.altKey;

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
  if (isShiftTabKey(event) && opts.onModeChange) {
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

function useComposerFileDrop(
  props: ComposerProps,
  uploadEnabled: boolean,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
) {
  const [draggingOver, setDraggingOver] = useState(false);
  return {
    draggingOver,
    onDragOver: (event: DragEvent<HTMLDivElement>): void => {
      if (!uploadEnabled) return;
      event.preventDefault();
      setDraggingOver(true);
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>): void => {
      if (
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget)
      ) {
        return;
      }
      setDraggingOver(false);
    },
    onDrop: (event: DragEvent<HTMLDivElement>): void => {
      event.preventDefault();
      setDraggingOver(false);
      if (!uploadEnabled) return;
      const files = props.onUploadFiles
        ? Array.from(event.dataTransfer?.files ?? [])
        : extractImageFiles(event.dataTransfer?.files);
      if (files.length === 0) return;
      dispatchUploadedFiles(files, props.onUploadFiles, props.onUploadImage);
      textareaRef.current?.focus({ preventScroll: true });
    },
    onPaste: (event: ClipboardEvent<HTMLTextAreaElement>): void => {
      if (!uploadEnabled) return;
      const files = extractPastedImages(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      dispatchUploadedFiles(files, props.onUploadFiles, props.onUploadImage);
    },
    onFileChange: (event: ChangeEvent<HTMLInputElement>): void => {
      const files = event.target.files ? Array.from(event.target.files) : [];
      dispatchUploadedFiles(files, props.onUploadFiles, props.onUploadImage);
      event.target.value = "";
      textareaRef.current?.focus({ preventScroll: true });
    },
  };
}

function useTextareaFocusSnapshot(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
): { capture: () => void; restore: () => void } {
  const snapRef = useRef<{
    focused: boolean;
    start: number | null;
    end: number | null;
  }>({ focused: false, start: null, end: null });
  return {
    capture: () => {
      const el = textareaRef.current;
      const focused = isTextareaFocused(el);
      snapRef.current = {
        focused,
        start: focused ? (el?.selectionStart ?? null) : null,
        end: focused ? (el?.selectionEnd ?? null) : null,
      };
    },
    restore: () => {
      const snap = snapRef.current;
      snapRef.current = { focused: false, start: null, end: null };
      const el = textareaRef.current;
      if (!snap.focused || !el || isTextareaFocused(el)) return;
      el.focus({ preventScroll: true });
      if (snap.start === null || snap.end === null) return;
      try {
        el.setSelectionRange(snap.start, snap.end);
      } catch {
        // Ignore selection errors on unsupported environments
      }
    },
  };
}

const MODES = [
  { mode: "note", label: "Note", Icon: MessageSquare },
  { mode: "ask", label: "Ask", Icon: Sparkles },
] as const;

function ModeToggle(props: {
  mode: "note" | "ask";
  onModeChange: (mode: "note" | "ask") => void;
  onCaptureFocus: () => void;
  onRestoreFocus: () => void;
}): ReactElement {
  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    props.onCaptureFocus();
    if (event.pointerType === "mouse") event.preventDefault();
  };
  return (
    <fieldset className="mode-inline ov-inline" aria-label="Annotation mode">
      {MODES.map(({ mode, label, Icon }) => {
        const active = props.mode === mode;
        return (
          <button
            key={mode}
            type="button"
            tabIndex={-1}
            className={
              active
                ? `mode-pill ov-inline ov-fg-3 ov-gap-5 on ${mode}`
                : "mode-pill ov-inline ov-fg-3 ov-gap-5"
            }
            aria-pressed={active}
            data-tip={active ? undefined : `${label} · Shift+Tab`}
            onPointerDown={onPointerDown}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              props.onModeChange(mode);
              props.onRestoreFocus();
            }}
          >
            <Icon size={12} aria-hidden="true" />
            <span>{label}</span>
          </button>
        );
      })}
    </fieldset>
  );
}

function keepComposerTapAlive(
  event: ReactPointerEvent<HTMLButtonElement>,
): void {
  if (event.pointerType === "touch") lockTapGeometry();
  if (event.pointerType === "mouse") event.preventDefault();
}

function ComposerTools(props: {
  readonly p: ComposerProps;
  readonly embedded: boolean;
  readonly canUpload: boolean;
  readonly fileRef: RefObject<HTMLInputElement | null>;
  readonly onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
}): ReactElement {
  const { p, embedded, canUpload } = props;
  const btnClass = embedded ? "icon-btn hm-tool-btn" : "icon-btn";
  const attachTip = embedded ? "Attach image" : "Attach file";
  return (
    <span className="ov-inline ov-gap-2">
      {canUpload && (
        <>
          <input
            ref={props.fileRef}
            type="file"
            accept={p.accept}
            multiple
            hidden
            onChange={props.onFileChange}
          />
          <button
            type="button"
            className={btnClass}
            data-hm-tool={embedded ? "attach" : undefined}
            data-tip={attachTip}
            aria-label={attachTip}
            disabled={p.attachDisabled}
            onPointerDown={keepComposerTapAlive}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => props.fileRef.current?.click()}
          >
            <span className="ic">
              <Paperclip size={15} />
            </span>
          </button>
        </>
      )}
      {p.onOpenDraw && (
        <button
          type="button"
          className={btnClass}
          data-hm-tool={embedded ? "draw" : undefined}
          data-tip="Draw"
          aria-label="Draw"
          disabled={p.attachDisabled}
          onPointerDown={keepComposerTapAlive}
          onMouseDown={(event) => event.preventDefault()}
          onClick={p.onOpenDraw}
        >
          <span className="ic">
            <Pencil size={15} />
          </span>
        </button>
      )}
    </span>
  );
}

function ComposerSubmitButton(props: {
  readonly p: ComposerProps;
  readonly canSubmit: boolean;
}): ReactElement {
  const { p, canSubmit } = props;
  const useCheckIcon =
    (p.mode ?? "note") === "note" &&
    !p.onModeChange &&
    !p.onToggleIncludeInReview;
  const label = p.submitLabel ?? "Send";
  return (
    <button
      type="button"
      className="enter ov-fixed"
      disabled={!canSubmit}
      data-ready={canSubmit ? "true" : undefined}
      data-tip={label}
      aria-label={label}
      onPointerDown={keepComposerTapAlive}
      onMouseDown={(event) => event.preventDefault()}
      onClick={p.onSubmit}
    >
      <span className="ic">
        {useCheckIcon ? (
          <Check size={15} strokeWidth={2.4} />
        ) : (
          <CornerDownLeft size={15} />
        )}
      </span>
    </button>
  );
}

function hasFooterBar(
  p: ComposerProps,
  embedded: boolean,
  canUpload: boolean,
): boolean {
  return (
    !embedded || canUpload || Boolean(p.onOpenDraw) || Boolean(p.uploading)
  );
}

const COMPOSER_INTERACTIVE_SELECTOR =
  'textarea, input, button, a, label, select, [role="button"], .composer-atts-shelf, .composer-bar-atts';

const isComposerInteractiveTarget = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest(COMPOSER_INTERACTIVE_SELECTOR) !== null;

function ComposerFooterBar(props: {
  readonly p: ComposerProps;
  readonly embedded: boolean;
  readonly canUpload: boolean;
  readonly canSubmit: boolean;
  readonly inlineAttachments: boolean;
  readonly fileRef: RefObject<HTMLInputElement | null>;
  readonly onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
}): ReactElement | null {
  const { p, embedded, canUpload } = props;
  if (!hasFooterBar(p, embedded, canUpload)) return null;
  return (
    <div className="composer-footer ov-col">
      <div className="composer-bar ov-row ov-gap-4">
        <ComposerTools
          p={p}
          embedded={embedded}
          canUpload={canUpload}
          fileRef={props.fileRef}
          onFileChange={props.onFileChange}
        />
        {p.uploading && (
          <span className="hm-upload-status ov-fg-3">Uploading…</span>
        )}
        {!embedded && (
          <>
            {props.inlineAttachments ? (
              <div className="composer-bar-atts ov-fill ov-min0">
                <AttachmentStrip
                  variant="editable"
                  attachments={p.attachments}
                  apiBase={p.apiBase}
                  onPreviewAttachment={p.onPreviewAttachment}
                  onEditDrawing={p.onEditDrawing}
                  onRemoveAttachment={p.onRemoveAttachment}
                />
              </div>
            ) : (
              <span className="grow" />
            )}
            {p.rightSlot}
            <ComposerSubmitButton p={p} canSubmit={props.canSubmit} />
          </>
        )}
      </div>
    </div>
  );
}

function ComposerMetaRow(props: {
  readonly p: ComposerProps;
  readonly mode: "note" | "ask";
  readonly onCaptureFocus: () => void;
  readonly onRestoreFocus: () => void;
}): ReactElement | null {
  const { p, mode } = props;
  if (p.onModeChange) {
    return (
      <div className="composer-meta ov-row">
        <ModeToggle
          mode={mode}
          onModeChange={p.onModeChange}
          onCaptureFocus={props.onCaptureFocus}
          onRestoreFocus={props.onRestoreFocus}
        />
      </div>
    );
  }
  if (!p.onToggleIncludeInReview) return null;
  return (
    <div className="composer-meta ov-row">
      <OverlayCheckbox
        label="Include in review"
        checked={p.includeInReview === true}
        onChange={() => p.onToggleIncludeInReview?.()}
      />
    </div>
  );
}

function ComposerTextarea(props: {
  readonly p: ComposerProps;
  readonly embedded: boolean;
  readonly mode: "note" | "ask";
  readonly canSubmit: boolean;
  readonly showAttachments: boolean;
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
}): ReactElement {
  const { p, embedded, mode, canSubmit } = props;
  return (
    <div
      className={`composer-scroll ov-col${embedded ? " hm-composer-scroll" : ""}`}
    >
      {props.showAttachments && (
        <div className="composer-atts-shelf ov-fixed">
          <AttachmentStrip
            variant="editable"
            attachments={p.attachments}
            apiBase={p.apiBase}
            itemDataAttr={embedded ? "hm" : undefined}
            onPreviewAttachment={p.onPreviewAttachment}
            onEditDrawing={p.onEditDrawing}
            onRemoveAttachment={p.onRemoveAttachment}
          />
        </div>
      )}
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
            mode,
            canSubmit,
            onModeChange: p.onModeChange,
            onSubmit: p.onSubmit,
          })
        }
        onPaste={props.onPaste}
      />
    </div>
  );
}

function deriveComposerFlags(props: ComposerProps) {
  const embedded = props.variant === "embedded";
  const canUpload = Boolean(props.onUploadFiles ?? props.onUploadImage);
  const maxTextareaHeight = isCoarsePointer() ? 196 : 180;
  return {
    embedded,
    mode: props.mode ?? "note",
    canUpload,
    uploadEnabled: canUpload && !props.attachDisabled,
    canSubmit:
      !props.disabled &&
      (props.value.trim().length > 0 || props.attachments.length > 0),
    autoFocus: !embedded && props.focusOnOpen !== false,
    maxHeight: embedded ? undefined : maxTextareaHeight,
  };
}

export function Composer(props: ComposerProps): ReactElement {
  const flags = deriveComposerFlags(props);
  const compactAttachments = useVisualViewportSelect(
    (snap) => snap.short || snap.keyboardOpen,
  );
  const inlineAttachments =
    !flags.embedded && compactAttachments && props.attachments.length > 0;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = props.textareaRef ?? internalTextareaRef;
  const focusSnap = useTextareaFocusSnapshot(textareaRef);
  const files = useComposerFileDrop(props, flags.uploadEnabled, textareaRef);

  useTextareaAutosize(textareaRef, props.value, {
    autoFocus: flags.autoFocus,
    fill: props.fill,
    maxHeight: flags.maxHeight,
  });

  const composerBox = (
    <div
      role="presentation"
      className={
        files.draggingOver ? "composer ov-col drop" : "composer ov-col"
      }
      onMouseDown={(event) => {
        if (event.button === 0 && !isComposerInteractiveTarget(event.target)) {
          event.preventDefault();
        }
      }}
      onClick={(event) => {
        if (isComposerInteractiveTarget(event.target)) return;
        const el = textareaRef.current;
        if (el && !el.disabled) el.focus({ preventScroll: true });
      }}
      onDragOver={files.onDragOver}
      onDragLeave={files.onDragLeave}
      onDrop={files.onDrop}
    >
      <ComposerTextarea
        p={props}
        embedded={flags.embedded}
        mode={flags.mode}
        canSubmit={flags.canSubmit}
        showAttachments={props.attachments.length > 0 && !inlineAttachments}
        textareaRef={textareaRef}
        onPaste={files.onPaste}
      />
      <ComposerFooterBar
        p={props}
        embedded={flags.embedded}
        canUpload={flags.canUpload}
        canSubmit={flags.canSubmit}
        inlineAttachments={inlineAttachments}
        fileRef={fileRef}
        onFileChange={files.onFileChange}
      />
    </div>
  );

  if (flags.embedded) return composerBox;
  return (
    <div
      className="composer-wrap ov-col"
      data-mode={flags.mode}
      data-fill={props.fill ? "true" : undefined}
    >
      {composerBox}
      <ComposerMetaRow
        p={props}
        mode={flags.mode}
        onCaptureFocus={focusSnap.capture}
        onRestoreFocus={focusSnap.restore}
      />
    </div>
  );
}
