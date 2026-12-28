/**
 * Form modal a host page describes with a `HostModalSpec`: text, composer, and
 * radio-card fields with uploads and sketches, plus its own footer actions.
 */
import { useRef, useState, type FormEvent, type ReactElement } from "react";
import { launchBlankStage } from "../drawing/stageSession.ts";
import { useSurfaceInteraction } from "../hooks/surfaceDragResize.ts";
import { useKeepFocusedFieldInView } from "../hooks/useModalFocus.ts";
import { useFocusOnOpen } from "../hooks/useDomPrimitives.ts";
import { useHostModalDraftSync } from "../hooks/useOverlayEffects.ts";
import type {
  HostModalAction,
  HostModalComposerField,
  HostModalField,
  HostModalRadioCardsField,
  HostModalSpec,
  HostModalTextField,
} from "../overlayConfig.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import type { HostModalSurface } from "../store/overlayStore.ts";
import { isCoarsePointer, useSurfaceMode } from "../viewport.ts";
import { Composer } from "./Composer.tsx";
import { OverlayCheckbox } from "./OverlayControls.tsx";
import { OverlaySurface, SurfaceHeader } from "./OverlaySurface.tsx";

function TextFieldRow(props: {
  readonly modalId: string;
  readonly field: HostModalTextField;
  readonly value: string;
  readonly focusOnOpen: boolean;
  readonly onChange: (value: string) => void;
}): ReactElement {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const inputId = `ov-hm-${props.modalId}-${props.field.id}`;
  useFocusOnOpen(inputRef, props.focusOnOpen);
  return (
    <div className="ov-col ov-min0 ov-gap-6" data-hm-field-row="true">
      <label className="hm-label ov-fg-2" htmlFor={inputId}>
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

function CharacterCounter(props: {
  readonly field: HostModalComposerField;
  readonly length: number;
}): ReactElement | null {
  const { maxLength, counterThreshold } = props.field;
  if (maxLength === undefined) return null;
  if (props.length < (counterThreshold ?? Math.floor(maxLength * 0.75))) {
    return null;
  }
  return (
    <span className="hm-counter ov-num ov-fg-3" data-hm-counter="true">
      {props.length.toLocaleString()} / {maxLength.toLocaleString()}
    </span>
  );
}

function ComposerFieldRow(props: {
  readonly surface: HostModalSurface;
  readonly field: HostModalComposerField;
  readonly value: string;
  readonly uploading: boolean;
  readonly submitting: boolean;
  readonly onChange: (value: string) => void;
  readonly onUploadFiles: (files: readonly File[]) => void;
  readonly onSubmit: () => void;
}): ReactElement {
  const { surface, field, value } = props;
  const { actions, config, store } = useOverlayContext();
  const { attachments } = surface;
  const inputId = `ov-hm-${surface.spec.id}-${field.id}`;
  const atAttachCap =
    attachments.length >= (field.maxAttachments ?? Number.POSITIVE_INFINITY);
  return (
    <div className="ov-col ov-min0 ov-gap-6" data-hm-field-row="true">
      <div className="hm-label-row ov-gap-8">
        <label className="hm-label ov-fg-2" htmlFor={inputId}>
          {field.label}
        </label>
        <CharacterCounter field={field} length={value.length} />
      </div>
      <Composer
        variant="embedded"
        inputId={inputId}
        fieldId={field.id}
        rows={3}
        value={value}
        maxLength={field.maxLength}
        accept={field.accept ?? "image/*"}
        placeholder={field.placeholder ?? ""}
        attachments={attachments}
        apiBase={config.apiBase}
        uploading={props.uploading}
        attachDisabled={props.uploading || props.submitting || atAttachCap}
        submitOnCtrlEnterOnly
        onChange={props.onChange}
        onSubmit={props.onSubmit}
        onUploadFiles={field.allowAttach ? props.onUploadFiles : undefined}
        onOpenDraw={
          field.allowDraw
            ? (): void =>
                launchBlankStage(
                  { kind: "host-modal", modal: surface },
                  actions.stageEnv().dispatch,
                )
            : undefined
        }
        onPreviewAttachment={(att) =>
          actions.openLightbox(att, {
            kind: "host-modal",
            modal: surface,
            editable: att.kind === "drawing",
          })
        }
        onRemoveAttachment={(id) =>
          store.dispatch({
            type: "host_modal_edit",
            edit: { kind: "remove_attachment", id },
          })
        }
      />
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
    <fieldset
      className="ov-col ov-min0 ov-gap-6 hm-radios"
      data-hm-field={props.field.id}
    >
      <legend className="hm-label ov-fg-2">{props.field.label}</legend>
      <div className="hm-radio-grid ov-gap-8" data-cols={String(cols)}>
        {props.field.options.map((opt) => {
          const checked = props.value === opt.value;
          return (
            <label
              key={opt.value}
              className="hm-radio-card ov-min0 ov-gap-8"
              data-checked={checked ? "true" : undefined}
            >
              <input
                type="radio"
                name={`ov-hm-${props.modalId}-${props.field.id}`}
                value={opt.value}
                checked={checked}
                onChange={() => props.onChange(opt.value)}
              />
              <span className="ov-col ov-min0 ov-gap-2">
                <span className="hm-radio-title ov-fg">{opt.title}</span>
                {opt.description && (
                  <span className="hm-radio-desc ov-fg-2">
                    {opt.description}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function resolveToggleLabel(label: string): string {
  return label === "Plan it first" ? "Plan first" : label;
}

function resolveFooterActionLabel(
  action: HostModalAction,
  toggleChecked: boolean,
  toggleLabel: string,
): string {
  const customChecked: unknown = Reflect.get(action, "checkedLabel");
  if (toggleChecked && typeof customChecked === "string" && customChecked) {
    return customChecked;
  }
  if (
    toggleChecked &&
    action.primary &&
    action.label === "Start" &&
    /^Plan\b/i.test(toggleLabel)
  ) {
    return "Plan";
  }
  return action.label;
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
  const toggleLabel = toggle ? resolveToggleLabel(toggle.label) : "";
  const checked = toggle ? props.values[toggle.id] === true : false;
  return (
    <div className="hm-ft ov-split ov-fixed">
      {toggle ? (
        <OverlayCheckbox
          variant="host-modal"
          fieldId={toggle.id}
          label={toggleLabel}
          checked={checked}
          onChange={(next) => props.onToggle(toggle.id, next)}
        />
      ) : (
        <span />
      )}
      <div className="hm-actions ov-row ov-gap-8">
        {props.spec.actions.map((action) => (
          <button
            key={action.id}
            type={action.submit ? "submit" : "button"}
            className={action.primary ? "btn primary" : "btn"}
            data-hm-action={action.id}
            disabled={props.submitting || props.uploading}
            onMouseDown={(event) => event.preventDefault()}
            onClick={action.submit ? undefined : () => props.onAction(action)}
          >
            {resolveFooterActionLabel(action, checked, toggleLabel)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function HostModal(props: {
  readonly surface: HostModalSurface;
}): ReactElement {
  const { surface } = props;
  const { spec, values } = surface;
  const { actions, config, store } = useOverlayContext();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const surfaceMode = useSurfaceMode();
  useKeepFocusedFieldInView(bodyRef);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = (): void => {
    spec.onClose?.();
    actions.closeSurface();
  };
  const interaction = useSurfaceInteraction({
    key: "host-modal",
    surfaceRef: dialogRef,
  });
  const readState = useHostModalDraftSync(surface, config.apiBase);

  const busy = submitting || uploading;
  const runAction = async (
    action: HostModalAction | undefined,
  ): Promise<void> => {
    if (!action || busy) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await spec.onSubmit?.(action.id, readState());
      if (res?.error) setError(res.error);
      else if (res?.close !== false) close();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not complete.");
    } finally {
      setSubmitting(false);
    }
  };
  const primaryAction =
    spec.actions.find((a) => a.submit) ??
    spec.actions.find((a) => a.primary) ??
    spec.actions.at(-1);

  const uploadFiles = async (files: readonly File[]): Promise<void> => {
    if (uploading) return;
    setError(null);
    setUploading(true);
    try {
      for (const file of files) {
        const attachment = await actions.uploadFile(file);
        if (!attachment) continue;
        store.dispatch({
          type: "host_modal_edit",
          edit: { kind: "add_attachment", attachment },
        });
      }
    } catch {
      setError("Could not upload image. Check connection.");
    } finally {
      setUploading(false);
    }
  };
  const setValue = (fieldId: string, value: string | boolean): void =>
    store.dispatch({
      type: "host_modal_edit",
      edit: { kind: "set_value", fieldId, value },
    });

  const firstTextFieldId = spec.fields.find((f) => f.kind === "text")?.id;
  const renderField = (field: HostModalField): ReactElement => {
    const raw = values[field.id];
    const common = {
      value: typeof raw === "string" ? raw : "",
      onChange: (next: string): void => {
        setError(null);
        setValue(field.id, next);
      },
    };
    if (field.kind === "text") {
      return (
        <TextFieldRow
          key={field.id}
          {...common}
          modalId={spec.id}
          field={field}
          focusOnOpen={!isCoarsePointer() && field.id === firstTextFieldId}
        />
      );
    }
    if (field.kind === "composer") {
      return (
        <ComposerFieldRow
          key={field.id}
          {...common}
          surface={surface}
          field={field}
          uploading={uploading}
          submitting={submitting}
          onUploadFiles={(files) => void uploadFiles(files)}
          onSubmit={() => void runAction(primaryAction)}
        />
      );
    }
    return (
      <RadioCardsFieldRow
        key={field.id}
        {...common}
        modalId={spec.id}
        field={field}
      />
    );
  };

  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="hm-modal"
      stageClassName="hm-scrim"
      stageZIndex="var(--z-settings, 2147483032)"
      placement={surfaceMode === "sheet" ? "sheet-top" : "center"}
      scrim="always"
      ariaLabel={spec.title}
      ariaModal
      dialogAttrs={{
        "data-host-modal": spec.id,
        "data-tray-tall": "true",
      }}
      floatingStyle={{ ...interaction.size, outline: "none" }}
      interaction={interaction}
      modalFocus={{
        autoFocus: !isCoarsePointer() && !firstTextFieldId,
        focusContainer: true,
        restoreSelector: spec.restoreSelector,
      }}
      onDismiss={close}
    >
      <SurfaceHeader
        title={<span className="hm-title">{spec.title}</span>}
        closeLabel={`Close ${spec.title}`}
        onClose={close}
      />
      <form
        className="hm-form ov-col"
        noValidate
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          void runAction(primaryAction);
        }}
      >
        <div ref={bodyRef} className="hm-body ov-col ov-scroll">
          {spec.fields.map(renderField)}
          {error && (
            <p className="hm-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <HostModalFooter
          spec={spec}
          values={values}
          submitting={submitting}
          uploading={uploading}
          onToggle={setValue}
          onAction={(action) => void runAction(action)}
        />
      </form>
    </OverlaySurface>
  );
}
