/**
 * Zero-effect hairline auto-growing composer shared across new notes, new
 * questions, edits, thread popovers, host modals, and inline Workbench replies.
 * Preserves Bug 5 mobile keyboard Send tap (`onMouseDown` preventDefault).
 */
import {
  type ChangeEvent,
  type ClipboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type RefObject,
  useRef,
} from "react";
import {
  Check,
  CornerDownLeft,
  MessageSquare,
  Paperclip,
  Pencil,
  Sparkles,
} from "lucide-react";
import { useTextareaAutosize } from "../hooks/useTextareaAutosize.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import {
  type ComposerProps,
  handleComposerKeyDown,
  useComposerFileDrop,
  useTextareaFocusSnapshot,
} from "./composerModel.ts";
import { OverlayCheckbox } from "./OverlayControls.tsx";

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

function ComposerFooterBar(props: {
  readonly p: ComposerProps;
  readonly embedded: boolean;
  readonly canUpload: boolean;
  readonly canSubmit: boolean;
  readonly fileRef: RefObject<HTMLInputElement | null>;
  readonly onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
}): ReactElement | null {
  const { p, embedded, canUpload } = props;
  const hasBar = hasFooterBar(p, embedded, canUpload);
  if (p.attachments.length === 0 && !hasBar) return null;
  return (
    <div className="composer-footer ov-col">
      {p.attachments.length > 0 && (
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
      {hasBar && (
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
              <span className="grow" />
              {p.rightSlot}
              <ComposerSubmitButton p={p} canSubmit={props.canSubmit} />
            </>
          )}
        </div>
      )}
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
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
}): ReactElement {
  const { p, embedded, mode, canSubmit } = props;
  return (
    <div
      className={`composer-scroll ov-col ov-gap-8${embedded ? " hm-composer-scroll" : ""}`}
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
  return {
    embedded,
    mode: props.mode ?? "note",
    canUpload,
    uploadEnabled: canUpload && !props.attachDisabled,
    canSubmit:
      !props.disabled &&
      (props.value.trim().length > 0 || props.attachments.length > 0),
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
  const files = useComposerFileDrop(props, flags.uploadEnabled, textareaRef);

  useTextareaAutosize(textareaRef, props.value, {
    autoFocus: flags.autoFocus,
    fill: props.fill,
    maxHeight: flags.maxHeight,
  });

  const composerBox = (
    <div
      className={
        files.draggingOver ? "composer ov-col drop" : "composer ov-col"
      }
      onDragOver={files.onDragOver}
      onDragLeave={files.onDragLeave}
      onDrop={files.onDrop}
    >
      <ComposerTextarea
        p={props}
        embedded={flags.embedded}
        mode={flags.mode}
        canSubmit={flags.canSubmit}
        textareaRef={textareaRef}
        onPaste={files.onPaste}
      />
      <ComposerFooterBar
        p={props}
        embedded={flags.embedded}
        canUpload={flags.canUpload}
        canSubmit={flags.canSubmit}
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
