/**
 * Generic host-extensible form modal rendered through the unified
 * `OverlaySurface` dialog/sheet shell (desktop header drag + 8-edge resize +
 * double-click reset, mobile bottom-sheet slide-up + swipe dismiss, native
 * file upload, and native `DrawingStage` sketching).
 */
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { Check, Paperclip, Pencil, X } from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import {
  surfaceSizeKey,
  useDraggableSurface,
} from "../hooks/useDraggableSurface.ts";
import { useResizableSurface } from "../hooks/useResizableSurface.ts";
import { useSheetResize } from "../hooks/useSheetResize.ts";
import { useTextareaAutosize } from "../hooks/useTextareaAutosize.ts";
import type {
  HostModalAction,
  HostModalAttachment,
  HostModalComposerField,
  HostModalField,
  HostModalRadioCardsField,
  HostModalSpec,
  HostModalState,
  HostModalTextField,
} from "../hostModalTypes.ts";
import type { HostModalEdit } from "../state/surface.ts";
import { attachmentUrl } from "../transport.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import { OverlaySurface } from "./OverlaySurface.tsx";
import { SurfaceHeader } from "./SurfaceHeader.tsx";

export interface HostModalProps {
  readonly spec: HostModalSpec;
  readonly values: Readonly<Record<string, string | boolean>>;
  readonly attachments: readonly Attachment[];
  readonly apiBase: string;
  readonly onEdit: (edit: HostModalEdit) => void;
  readonly onUploadFiles: (files: readonly File[]) => Promise<void>;
  readonly onOpenDraw: () => void;
  readonly onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  readonly onClose: () => void;
}

const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

function decorateAttachments(
  attachments: readonly Attachment[],
  apiBase: string,
): HostModalAttachment[] {
  return attachments.map((att) => ({
    ...att,
    url: attachmentUrl(att, apiBase),
  }));
}

function readStringValue(
  values: Readonly<Record<string, string | boolean>>,
  id: string,
): string {
  const raw = values[id];
  return typeof raw === "string" ? raw : "";
}

function TextFieldRow(props: {
  readonly modalId: string;
  readonly field: HostModalTextField;
  readonly value: string;
  readonly focusOnOpen: boolean;
  readonly onChange: (value: string) => void;
}): ReactElement {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const inputId = `ov-hm-${props.modalId}-${props.field.id}`;

  useEffect(() => {
    if (!props.focusOnOpen) return undefined;
    const rafId = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return (): void => window.cancelAnimationFrame(rafId);
  }, [props.focusOnOpen]);

  return (
    <div className="hm-field">
      <label className="hm-label" htmlFor={inputId}>
        {props.field.label}
      </label>
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        className="hm-input"
        data-hm-field={props.field.id}
        value={props.value}
        maxLength={props.field.maxLength}
        required={props.field.required}
        autoComplete="off"
        placeholder={props.field.placeholder}
        onInput={(e) => props.onChange(e.currentTarget.value)}
      />
    </div>
  );
}

function AttachmentThumbStrip(props: {
  readonly attachments: readonly Attachment[];
  readonly apiBase: string;
  readonly onPreview: (att: Attachment, editable: boolean) => void;
  readonly onRemove: (id: string) => void;
}): ReactElement | null {
  if (props.attachments.length === 0) return null;
  return (
    <div className="hm-thumbs">
      {props.attachments.map((att) => {
        const href = attachmentUrl(att, props.apiBase);
        const editable = att.kind === "drawing";
        return (
          <div key={att.id} className="hm-thumb" data-hm-attachment={att.id}>
            <button
              type="button"
              className="hm-thumb-preview"
              aria-label={`Preview ${att.fileName}`}
              onClick={() => props.onPreview(att, editable)}
            >
              <img src={href} alt={att.fileName} />
            </button>
            <button
              type="button"
              className="hm-thumb-remove"
              aria-label={`Remove ${att.fileName}`}
              onClick={() => props.onRemove(att.id)}
            >
              <X size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

function ComposerToolbar(props: {
  readonly field: HostModalComposerField;
  readonly uploading: boolean;
  readonly disabled: boolean;
  readonly onUploadFiles: (files: readonly File[]) => void;
  readonly onOpenDraw: () => void;
}): ReactElement | null {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  if (!props.field.allowAttach && !props.field.allowDraw && !props.uploading) {
    return null;
  }
  const handleFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    if (files.length > 0) props.onUploadFiles(files);
    event.target.value = "";
  };
  return (
    <div className="composer-bar hm-composer-bar">
      {props.field.allowAttach && (
        <>
          <input
            ref={fileInputRef}
            type="file"
            accept={props.field.accept ?? "image/*"}
            multiple
            hidden
            onChange={handleFileChange}
          />
          <button
            type="button"
            className="icon-btn hm-tool-btn"
            data-hm-tool="attach"
            data-tip="Attach image"
            aria-label="Attach image"
            disabled={props.disabled}
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip size={15} />
          </button>
        </>
      )}
      {props.field.allowDraw && (
        <button
          type="button"
          className="icon-btn hm-tool-btn"
          data-hm-tool="draw"
          data-tip="Draw"
          aria-label="Draw"
          disabled={props.disabled}
          onClick={props.onOpenDraw}
        >
          <Pencil size={15} />
        </button>
      )}
      {props.uploading && <span className="hm-upload-status">Uploading…</span>}
    </div>
  );
}

function shouldShowCounter(
  field: HostModalComposerField,
  len: number,
): boolean {
  if (field.maxLength === undefined) return false;
  const threshold =
    field.counterThreshold ?? Math.floor(field.maxLength * 0.75);
  return len >= threshold;
}

function ComposerFieldFooter(props: {
  readonly field: HostModalComposerField;
  readonly attachments: readonly Attachment[];
  readonly apiBase: string;
  readonly uploading: boolean;
  readonly disabled: boolean;
  readonly onUploadFiles: (files: readonly File[]) => void;
  readonly onOpenDraw: () => void;
  readonly onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  readonly onRemoveAttachment: (id: string) => void;
}): ReactElement | null {
  const hasToolbar =
    Boolean(props.field.allowAttach) ||
    Boolean(props.field.allowDraw) ||
    props.uploading;
  if (props.attachments.length === 0 && !hasToolbar) return null;
  return (
    <div className="composer-footer">
      {props.attachments.length > 0 && (
        <div className="composer-atts-shelf">
          <AttachmentThumbStrip
            attachments={props.attachments}
            apiBase={props.apiBase}
            onPreview={props.onPreviewAttachment}
            onRemove={props.onRemoveAttachment}
          />
        </div>
      )}
      <ComposerToolbar
        field={props.field}
        uploading={props.uploading}
        disabled={props.disabled}
        onUploadFiles={props.onUploadFiles}
        onOpenDraw={props.onOpenDraw}
      />
    </div>
  );
}

function ComposerFieldRow(props: {
  readonly modalId: string;
  readonly field: HostModalComposerField;
  readonly value: string;
  readonly attachments: readonly Attachment[];
  readonly apiBase: string;
  readonly uploading: boolean;
  readonly submitting: boolean;
  readonly onChange: (value: string) => void;
  readonly onUploadFiles: (files: readonly File[]) => void;
  readonly onOpenDraw: () => void;
  readonly onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly onSubmitShortcut: () => void;
}): ReactElement {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inputId = `ov-hm-${props.modalId}-${props.field.id}`;
  useTextareaAutosize(textareaRef, props.value, { autoFocus: false });

  const maxLen = props.field.maxLength;
  const showCounter = shouldShowCounter(props.field, props.value.length);
  const atAttachCap =
    props.field.maxAttachments !== undefined &&
    props.attachments.length >= props.field.maxAttachments;

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      props.onSubmitShortcut();
    }
  };

  return (
    <div className="hm-field">
      <div className="hm-label-row">
        <label className="hm-label" htmlFor={inputId}>
          {props.field.label}
        </label>
        {showCounter && maxLen !== undefined && (
          <span className="hm-counter" data-hm-counter="true">
            {props.value.length.toLocaleString()} / {maxLen.toLocaleString()}
          </span>
        )}
      </div>
      <div className="composer hm-composer">
        <div className="composer-scroll hm-composer-scroll">
          <textarea
            ref={textareaRef}
            id={inputId}
            className="hm-textarea"
            data-hm-field={props.field.id}
            rows={3}
            value={props.value}
            maxLength={maxLen}
            placeholder={props.field.placeholder}
            onInput={(e) => props.onChange(e.currentTarget.value)}
            onKeyDown={handleKeyDown}
          />
        </div>
        <ComposerFieldFooter
          field={props.field}
          attachments={props.attachments}
          apiBase={props.apiBase}
          uploading={props.uploading}
          disabled={props.uploading || props.submitting || atAttachCap}
          onUploadFiles={props.onUploadFiles}
          onOpenDraw={props.onOpenDraw}
          onPreviewAttachment={props.onPreviewAttachment}
          onRemoveAttachment={props.onRemoveAttachment}
        />
      </div>
    </div>
  );
}

function RadioCardsFieldRow(props: {
  readonly modalId: string;
  readonly field: HostModalRadioCardsField;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactElement {
  const cols = Math.min(3, Math.max(1, props.field.options.length));
  return (
    <fieldset className="hm-field hm-radios" data-hm-field={props.field.id}>
      <legend className="hm-label">{props.field.label}</legend>
      <div className="hm-radio-grid" data-cols={String(cols)}>
        {props.field.options.map((opt) => {
          const checked = props.value === opt.value;
          return (
            <label
              key={opt.value}
              className="hm-radio-card"
              data-checked={checked ? "true" : undefined}
            >
              <input
                type="radio"
                name={`ov-hm-${props.modalId}-${props.field.id}`}
                value={opt.value}
                checked={checked}
                onChange={() => props.onChange(opt.value)}
              />
              <span className="hm-radio-body">
                <span className="hm-radio-title">{opt.title}</span>
                {opt.description && (
                  <span className="hm-radio-desc">{opt.description}</span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function HostModalFooter(props: {
  readonly spec: HostModalSpec;
  readonly values: Readonly<Record<string, string | boolean>>;
  readonly submitting: boolean;
  readonly uploading: boolean;
  readonly onToggle: (id: string, checked: boolean) => void;
  readonly onAction: (action: HostModalAction) => void;
}): ReactElement {
  const toggle = props.spec.footerToggle;
  const checked = toggle ? props.values[toggle.id] === true : false;
  return (
    <div className="hm-ft">
      {toggle ? (
        <label className="hm-check">
          <input
            type="checkbox"
            checked={checked}
            data-hm-field={toggle.id}
            onChange={(e) => props.onToggle(toggle.id, e.currentTarget.checked)}
          />
          <span className="hm-check-box" aria-hidden="true">
            {checked && <Check size={11} strokeWidth={3} />}
          </span>
          <span className="hm-check-label">{toggle.label}</span>
        </label>
      ) : (
        <span />
      )}
      <div className="hm-actions">
        {props.spec.actions.map((action) => (
          <button
            key={action.id}
            type={action.submit ? "submit" : "button"}
            className={action.primary ? "btn lg primary" : "btn lg"}
            data-hm-action={action.id}
            disabled={props.submitting || props.uploading}
            onClick={action.submit ? undefined : () => props.onAction(action)}
          >
            {action.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function HostModal(props: HostModalProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resize = useResizableSurface("host-modal");
  const drag = useDraggableSurface({
    surfaceRef: dialogRef,
    clampKey: surfaceSizeKey(resize.size),
    pauseClamp: resize.resizing,
  });
  const sheetResize = useSheetResize({
    key: "host-modal",
    tall: true,
    onCollapse: props.onClose,
  });

  const draftSyncRef = useRef(props.spec.onDraftChange);
  useEffect(() => {
    draftSyncRef.current = props.spec.onDraftChange;
  }, [props.spec.onDraftChange]);
  const didMountRef = useRef(false);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    draftSyncRef.current?.({
      values: props.values,
      attachments: decorateAttachments(props.attachments, props.apiBase),
    });
  }, [props.values, props.attachments, props.apiBase]);

  const buildCurrentState = (): HostModalState => ({
    values: props.values,
    attachments: decorateAttachments(props.attachments, props.apiBase),
  });

  const runAction = (action: HostModalAction): void => {
    if (submitting || uploading) return;
    setError(null);
    if (!props.spec.onSubmit) {
      props.onClose();
      return;
    }
    setSubmitting(true);
    void Promise.resolve(props.spec.onSubmit(action.id, buildCurrentState()))
      .then((res) => {
        if (res?.error) {
          setError(res.error);
          return;
        }
        if (res?.close !== false) props.onClose();
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Could not complete.");
      })
      .finally(() => {
        setSubmitting(false);
      });
  };

  const primaryAction =
    props.spec.actions.find((a) => a.submit) ??
    props.spec.actions.find((a) => a.primary) ??
    props.spec.actions.at(-1);

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (primaryAction) runAction(primaryAction);
  };

  const handleUpload = (files: readonly File[]): void => {
    if (uploading) return;
    setError(null);
    setUploading(true);
    void props
      .onUploadFiles(files)
      .catch(() => {
        setError("Could not upload image. Check connection.");
      })
      .finally(() => {
        setUploading(false);
      });
  };

  const firstTextFieldId = props.spec.fields.find((f) => f.kind === "text")?.id;

  const renderField = (field: HostModalField): ReactElement => {
    if (field.kind === "text") {
      return (
        <TextFieldRow
          key={field.id}
          modalId={props.spec.id}
          field={field}
          value={readStringValue(props.values, field.id)}
          focusOnOpen={!isCoarsePointer() && field.id === firstTextFieldId}
          onChange={(value) => {
            if (error) setError(null);
            props.onEdit({ kind: "set_value", fieldId: field.id, value });
          }}
        />
      );
    }
    if (field.kind === "composer") {
      return (
        <ComposerFieldRow
          key={field.id}
          modalId={props.spec.id}
          field={field}
          value={readStringValue(props.values, field.id)}
          attachments={props.attachments}
          apiBase={props.apiBase}
          uploading={uploading}
          submitting={submitting}
          onChange={(value) => {
            if (error) setError(null);
            props.onEdit({ kind: "set_value", fieldId: field.id, value });
          }}
          onUploadFiles={handleUpload}
          onOpenDraw={props.onOpenDraw}
          onPreviewAttachment={props.onPreviewAttachment}
          onRemoveAttachment={(id) =>
            props.onEdit({ kind: "remove_attachment", id })
          }
          onSubmitShortcut={() => {
            if (primaryAction) runAction(primaryAction);
          }}
        />
      );
    }
    return (
      <RadioCardsFieldRow
        key={field.id}
        modalId={props.spec.id}
        field={field}
        value={readStringValue(props.values, field.id)}
        onChange={(value) =>
          props.onEdit({ kind: "set_value", fieldId: field.id, value })
        }
      />
    );
  };

  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="hm-modal"
      stageClassName="hm-scrim"
      stageZIndex="var(--z-settings, 2147483032)"
      placement={surfaceMode === "sheet" ? "sheet-bottom" : "center"}
      scrim="always"
      ariaLabel={props.spec.title}
      ariaModal
      dialogAttrs={{
        "data-host-modal": props.spec.id,
        "data-tray-tall": "true",
      }}
      floatingStyle={{ ...resize.size, outline: "none" }}
      sheetStyle={sheetResize.style}
      drag={drag}
      resizeShift={resize.shift}
      resizeHandles={resize.handles}
      resizing={resize.resizing || sheetResize.dragging}
      modalFocus={{
        autoFocus: !isCoarsePointer() && !firstTextFieldId,
        focusContainer: true,
        restoreSelector: props.spec.restoreSelector,
      }}
      onDismiss={props.onClose}
    >
      <SurfaceHeader
        className="hm-hd"
        title={<span className="hm-title">{props.spec.title}</span>}
        closeLabel={`Close ${props.spec.title}`}
        dragHandleProps={drag.handleProps}
        sheetHandle={sheetResize.handle}
        onClose={props.onClose}
      />
      <form className="hm-form" noValidate onSubmit={handleFormSubmit}>
        <div className="hm-body">
          {props.spec.fields.map(renderField)}
          {error && (
            <p className="hm-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <HostModalFooter
          spec={props.spec}
          values={props.values}
          submitting={submitting}
          uploading={uploading}
          onToggle={(id, checked) =>
            props.onEdit({ kind: "set_value", fieldId: id, value: checked })
          }
          onAction={runAction}
        />
      </form>
    </OverlaySurface>
  );
}
