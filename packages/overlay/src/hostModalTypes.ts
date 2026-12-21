/**
 * Generic host-modal specification types and runtime parser for the
 * `window.__PAIR_OVERLAY_API__.openModal(...)` bridge. Keeps `@ryansaxe/pair-overlay`
 * decoupled from any specific host application while ensuring all host modals
 * render through the unified `OverlaySurface` dialog/sheet shell.
 */
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";

export type HostModalAttachment = Attachment & { readonly url?: string };

export interface HostModalRadioOption {
  readonly value: string;
  readonly title: string;
  readonly description?: string;
}

export interface HostModalTextField {
  readonly kind: "text";
  readonly id: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly required?: boolean;
}

export interface HostModalComposerField {
  readonly kind: "composer";
  readonly id: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly counterThreshold?: number;
  readonly allowAttach?: boolean;
  readonly accept?: string;
  readonly allowDraw?: boolean;
  readonly maxAttachments?: number;
}

export interface HostModalRadioCardsField {
  readonly kind: "radio-cards";
  readonly id: string;
  readonly label: string;
  readonly options: readonly HostModalRadioOption[];
}

export type HostModalField =
  | HostModalTextField
  | HostModalComposerField
  | HostModalRadioCardsField;

export interface HostModalToggle {
  readonly id: string;
  readonly label: string;
}

export interface HostModalAction {
  readonly id: string;
  readonly label: string;
  readonly primary?: boolean;
  readonly submit?: boolean;
}

export interface HostModalState {
  readonly values: Readonly<Record<string, string | boolean>>;
  readonly attachments: readonly HostModalAttachment[];
}

export interface HostModalSubmitResult {
  readonly close?: boolean;
  readonly error?: string | null;
}

export interface HostModalSpec {
  readonly id: string;
  readonly title: string;
  readonly fields: readonly HostModalField[];
  readonly footerToggle?: HostModalToggle;
  readonly actions: readonly HostModalAction[];
  readonly initialValues?: Readonly<Record<string, string | boolean>>;
  readonly initialAttachments?: readonly Attachment[];
  readonly restoreSelector?: string;
  readonly onDraftChange?: (state: HostModalState) => void;
  readonly onSubmit?: (
    actionId: string,
    state: HostModalState,
  ) => Promise<HostModalSubmitResult | void> | HostModalSubmitResult | void;
  readonly onClose?: () => void;
}

export type HostModalCommand =
  | { readonly kind: "open"; readonly spec: HostModalSpec }
  | { readonly kind: "close"; readonly id?: string };

function toRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return { ...raw };
}

function trimmedString(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

function optionalString(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function optionalPositiveInt(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0
    ? raw
    : undefined;
}

function optionalFiniteNumber(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

function parseRadioOptions(raw: unknown): HostModalRadioOption[] {
  if (!Array.isArray(raw)) return [];
  const out: HostModalRadioOption[] = [];
  for (const item of raw) {
    const rec = toRecord(item);
    if (!rec) continue;
    const value = trimmedString(rec.value);
    const title = trimmedString(rec.title);
    if (!value || !title) continue;
    const description = optionalString(rec.description);
    out.push({ value, title, ...(description ? { description } : {}) });
  }
  return out;
}

function parseTextField(
  rec: Record<string, unknown>,
  id: string,
  label: string,
): HostModalTextField {
  const placeholder = optionalString(rec.placeholder);
  const maxLength = optionalPositiveInt(rec.maxLength);
  return {
    kind: "text",
    id,
    label,
    ...(placeholder ? { placeholder } : {}),
    ...(maxLength === undefined ? {} : { maxLength }),
    ...(rec.required === true ? { required: true } : {}),
  };
}

function parseComposerField(
  rec: Record<string, unknown>,
  id: string,
  label: string,
): HostModalComposerField {
  const placeholder = optionalString(rec.placeholder);
  const maxLength = optionalPositiveInt(rec.maxLength);
  const counterThreshold = optionalPositiveInt(rec.counterThreshold);
  const accept = optionalString(rec.accept);
  const maxAttachments = optionalPositiveInt(rec.maxAttachments);
  return {
    kind: "composer",
    id,
    label,
    ...(placeholder ? { placeholder } : {}),
    ...(maxLength === undefined ? {} : { maxLength }),
    ...(counterThreshold === undefined ? {} : { counterThreshold }),
    ...(rec.allowAttach === true ? { allowAttach: true } : {}),
    ...(accept ? { accept } : {}),
    ...(rec.allowDraw === true ? { allowDraw: true } : {}),
    ...(maxAttachments === undefined ? {} : { maxAttachments }),
  };
}

function parseHostModalField(raw: unknown): HostModalField | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = trimmedString(rec.id);
  const label = trimmedString(rec.label);
  if (!id || !label) return null;
  if (rec.kind === "text") return parseTextField(rec, id, label);
  if (rec.kind === "composer") return parseComposerField(rec, id, label);
  if (rec.kind === "radio-cards") {
    const options = parseRadioOptions(rec.options);
    if (options.length === 0) return null;
    return { kind: "radio-cards", id, label, options };
  }
  return null;
}

function parseHostModalActions(raw: unknown): HostModalAction[] {
  if (!Array.isArray(raw)) return [];
  const out: HostModalAction[] = [];
  for (const item of raw) {
    const rec = toRecord(item);
    if (!rec) continue;
    const id = trimmedString(rec.id);
    const label = trimmedString(rec.label);
    if (!id || !label) continue;
    out.push({
      id,
      label,
      ...(rec.primary === true ? { primary: true } : {}),
      ...(rec.submit === true ? { submit: true } : {}),
    });
  }
  return out;
}

function parseHostModalToggle(raw: unknown): HostModalToggle | undefined {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  const id = trimmedString(rec.id);
  const label = trimmedString(rec.label);
  return id && label ? { id, label } : undefined;
}

function parseInitialValues(raw: unknown): Record<string, string | boolean> {
  const rec = toRecord(raw);
  if (!rec) return {};
  const out: Record<string, string | boolean> = {};
  for (const [key, val] of Object.entries(rec)) {
    if (typeof val === "string" || typeof val === "boolean") {
      out[key] = val;
    }
  }
  return out;
}

function parseAttachmentKind(raw: unknown): Attachment["kind"] {
  if (raw === "drawing" || raw === "file") return raw;
  return "image";
}

function buildAttachmentObject(
  rec: Record<string, unknown>,
  id: string,
  filePath: string,
): Attachment {
  const bytes = optionalFiniteNumber(rec.bytes);
  const base: Attachment = {
    id,
    kind: parseAttachmentKind(rec.kind),
    mimeType: optionalString(rec.mimeType) ?? "image/png",
    fileName:
      optionalString(rec.fileName) ?? optionalString(rec.name) ?? "attachment",
    filePath,
    width: optionalFiniteNumber(rec.width) ?? 0,
    height: optionalFiniteNumber(rec.height) ?? 0,
  };
  if (bytes !== undefined) base.bytes = bytes;
  if (rec.scene !== undefined) base.scene = rec.scene;
  return base;
}

function parseInitialAttachment(raw: unknown): Attachment | null {
  const rec = toRecord(raw);
  const id = rec ? trimmedString(rec.id) : "";
  const filePath = rec
    ? (optionalString(rec.filePath) ?? optionalString(rec.url) ?? "")
    : "";
  if (!rec || !id || !filePath) return null;
  return buildAttachmentObject(rec, id, filePath);
}

function parseInitialAttachments(raw: unknown): Attachment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(parseInitialAttachment)
    .filter((item): item is Attachment => item !== null);
}

function wrapDraftChangeCallback(
  raw: unknown,
): ((state: HostModalState) => void) | undefined {
  if (typeof raw !== "function") return undefined;
  return (state: HostModalState): void => {
    Reflect.apply(raw, undefined, [state]);
  };
}

function wrapCloseCallback(raw: unknown): (() => void) | undefined {
  if (typeof raw !== "function") return undefined;
  return (): void => {
    Reflect.apply(raw, undefined, []);
  };
}

function parseSubmitResult(raw: unknown): HostModalSubmitResult | undefined {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  const out: HostModalSubmitResult = {};
  if (typeof rec.close === "boolean") {
    return {
      close: rec.close,
      ...(typeof rec.error === "string" || rec.error === null
        ? { error: rec.error }
        : {}),
    };
  }
  if (typeof rec.error === "string" || rec.error === null) {
    return { error: rec.error };
  }
  return out;
}

function wrapSubmitCallback(raw: unknown): HostModalSpec["onSubmit"] {
  if (typeof raw !== "function") return undefined;
  return async (
    actionId: string,
    state: HostModalState,
  ): Promise<HostModalSubmitResult | void> => {
    const res: unknown = await Reflect.apply(raw, undefined, [actionId, state]);
    return parseSubmitResult(res);
  };
}

function parseOptionalSpecCallbacks(
  rec: Record<string, unknown>,
): Pick<
  HostModalSpec,
  "footerToggle" | "restoreSelector" | "onDraftChange" | "onSubmit" | "onClose"
> {
  const footerToggle = parseHostModalToggle(rec.footerToggle);
  const restoreSelector = optionalString(rec.restoreSelector);
  const onDraftChange = wrapDraftChangeCallback(rec.onDraftChange);
  const onSubmit = wrapSubmitCallback(rec.onSubmit);
  const onClose = wrapCloseCallback(rec.onClose);
  return {
    ...(footerToggle ? { footerToggle } : {}),
    ...(restoreSelector ? { restoreSelector } : {}),
    ...(onDraftChange ? { onDraftChange } : {}),
    ...(onSubmit ? { onSubmit } : {}),
    ...(onClose ? { onClose } : {}),
  };
}

export function parseHostModalSpec(raw: unknown): HostModalSpec | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = trimmedString(rec.id);
  const title = trimmedString(rec.title);
  if (!id || !title || !Array.isArray(rec.fields)) return null;
  const fields = rec.fields
    .map(parseHostModalField)
    .filter((f): f is HostModalField => f !== null);
  const actions = parseHostModalActions(rec.actions);
  if (fields.length === 0 || actions.length === 0) return null;
  return {
    id,
    title,
    fields,
    actions,
    initialValues: parseInitialValues(rec.initialValues),
    initialAttachments: parseInitialAttachments(rec.initialAttachments),
    ...parseOptionalSpecCallbacks(rec),
  };
}

function resolveInitialFieldValue(
  field: HostModalField,
  raw: string | boolean | undefined,
): string {
  if (field.kind === "radio-cards") {
    const valid =
      typeof raw === "string" && field.options.some((opt) => opt.value === raw);
    return valid ? raw : (field.options[0]?.value ?? "");
  }
  return typeof raw === "string" ? raw : "";
}

export function createInitialHostModalValues(
  spec: HostModalSpec,
): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const field of spec.fields) {
    values[field.id] = resolveInitialFieldValue(
      field,
      spec.initialValues?.[field.id],
    );
  }
  if (spec.footerToggle) {
    values[spec.footerToggle.id] =
      spec.initialValues?.[spec.footerToggle.id] === true;
  }
  return values;
}
