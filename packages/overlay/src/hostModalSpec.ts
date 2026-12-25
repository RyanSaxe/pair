/** Host-described form modals: the spec, its parser, and starting values. */
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import {
  readEnum,
  readFiniteOr,
  readFirstString,
  readList,
  readNonEmptyValue,
  readOptionalFiniteNumber,
  readOptionalPositiveInt,
  readTrimmedString,
  toRecord,
} from "./lib/decode.ts";

type FieldValue = string | boolean;

interface FieldBase {
  readonly id: string;
  readonly label: string;
}
export interface HostModalTextField extends FieldBase {
  readonly kind: "text";
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly required?: boolean;
}
export interface HostModalComposerField extends FieldBase {
  readonly kind: "composer";
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly counterThreshold?: number;
  readonly allowAttach?: boolean;
  readonly accept?: string;
  readonly allowDraw?: boolean;
  readonly maxAttachments?: number;
}
export interface HostModalRadioCardsField extends FieldBase {
  readonly kind: "radio-cards";
  readonly options: ReadonlyArray<{
    readonly value: string;
    readonly title: string;
    readonly description?: string;
  }>;
}
export type HostModalField =
  | HostModalTextField
  | HostModalComposerField
  | HostModalRadioCardsField;
export interface HostModalAction {
  readonly id: string;
  readonly label: string;
  readonly primary?: boolean;
  readonly submit?: boolean;
}
export interface HostModalState {
  readonly values: Readonly<Record<string, FieldValue>>;
  readonly attachments: ReadonlyArray<Attachment & { readonly url?: string }>;
}
interface HostModalSubmitResult {
  readonly close?: boolean;
  readonly error?: string | null;
}
export interface HostModalSpec {
  readonly id: string;
  readonly title: string;
  readonly fields: readonly HostModalField[];
  readonly footerToggle?: { readonly id: string; readonly label: string };
  readonly actions: readonly HostModalAction[];
  readonly initialValues?: Readonly<Record<string, FieldValue>>;
  readonly initialAttachments?: readonly Attachment[];
  readonly restoreSelector?: string;
  readonly onDraftChange?: (state: HostModalState) => void;
  readonly onSubmit?: (
    actionId: string,
    state: HostModalState,
  ) => Promise<HostModalSubmitResult | void> | HostModalSubmitResult | void;
  readonly onClose?: () => void;
}

export const VALID_ATT_KINDS = new Set<Attachment["kind"]>([
  "image",
  "drawing",
  "file",
]);

/** Host callbacks are untyped; calling one must not leak its return value. */
export function wrapVoidFn(
  raw: unknown,
): ((...args: unknown[]) => void) | undefined {
  if (typeof raw !== "function") return undefined;
  return (...args) => {
    Reflect.apply(raw, undefined, args);
  };
}

export function readNamed(raw: unknown, labelKey = "label") {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readTrimmedString(rec.id);
  const label = readTrimmedString(rec[labelKey]);
  return id && label ? { rec, id, label } : null;
}

function parseRadioOption(raw: unknown) {
  const rec = toRecord(raw);
  const value = readTrimmedString(rec?.value);
  const title = readTrimmedString(rec?.title);
  return value && title
    ? { value, title, description: readNonEmptyValue(rec?.description) }
    : null;
}

function parseField(raw: unknown): HostModalField | null {
  const named = readNamed(raw);
  if (!named) return null;
  const { rec, id, label } = named;
  const placeholder = readNonEmptyValue(rec.placeholder);
  const maxLength = readOptionalPositiveInt(rec.maxLength);
  switch (rec.kind) {
    case "text":
      return {
        kind: "text",
        id,
        label,
        placeholder,
        maxLength,
        required: rec.required === true,
      };
    case "composer":
      return {
        kind: "composer",
        id,
        label,
        placeholder,
        maxLength,
        counterThreshold: readOptionalPositiveInt(rec.counterThreshold),
        allowAttach: rec.allowAttach === true,
        accept: readNonEmptyValue(rec.accept),
        allowDraw: rec.allowDraw === true,
        maxAttachments: readOptionalPositiveInt(rec.maxAttachments),
      };
    case "radio-cards": {
      const options = readList(rec.options, parseRadioOption);
      return options.length > 0
        ? { kind: "radio-cards", id, label, options }
        : null;
    }
    default:
      return null;
  }
}

function parseAction(raw: unknown): HostModalAction | null {
  const named = readNamed(raw);
  if (!named) return null;
  const { rec, id, label } = named;
  return {
    id,
    label,
    primary: rec.primary === true,
    submit: rec.submit === true,
  };
}

function parseInitialAttachment(raw: unknown): Attachment | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readTrimmedString(rec.id);
  const filePath = readFirstString(rec, ["filePath", "url"]);
  if (!id || !filePath) return null;
  return {
    id,
    kind: readEnum(rec.kind, VALID_ATT_KINDS) ?? "image",
    mimeType: readFirstString(rec, ["mimeType"], "image/png"),
    fileName: readFirstString(rec, ["fileName", "name"], "attachment"),
    filePath,
    width: readFiniteOr(rec.width, 0),
    height: readFiniteOr(rec.height, 0),
    bytes: readOptionalFiniteNumber(rec.bytes),
    scene: rec.scene,
  };
}

function parseSubmitResult(raw: unknown): HostModalSubmitResult | undefined {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  return {
    close: typeof rec.close === "boolean" ? rec.close : undefined,
    error: typeof rec.error === "string" ? rec.error : undefined,
  };
}

function parseSubmitCallback(raw: unknown): HostModalSpec["onSubmit"] {
  if (typeof raw !== "function") return undefined;
  return async (actionId, state) =>
    parseSubmitResult(await Reflect.apply(raw, undefined, [actionId, state]));
}

function parseInitialValues(raw: unknown): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {};
  for (const [key, value] of Object.entries(toRecord(raw) ?? {})) {
    if (typeof value === "string" || typeof value === "boolean") {
      values[key] = value;
    }
  }
  return values;
}

export function parseHostModalSpec(raw: unknown): HostModalSpec | null {
  const named = readNamed(raw, "title");
  if (!named) return null;
  const { rec, id, label: title } = named;
  const fields = readList(rec.fields, parseField);
  const actions = readList(rec.actions, parseAction);
  if (fields.length === 0 || actions.length === 0) return null;
  const toggle = readNamed(rec.footerToggle);
  return {
    id,
    title,
    fields,
    actions,
    footerToggle: toggle ? { id: toggle.id, label: toggle.label } : undefined,
    initialValues: parseInitialValues(rec.initialValues),
    initialAttachments: readList(
      rec.initialAttachments,
      parseInitialAttachment,
    ),
    restoreSelector: readNonEmptyValue(rec.restoreSelector),
    onDraftChange: wrapVoidFn(rec.onDraftChange),
    onSubmit: parseSubmitCallback(rec.onSubmit),
    onClose: wrapVoidFn(rec.onClose),
  };
}

function resolveInitialValue(
  field: HostModalField,
  raw: FieldValue | undefined,
): string {
  const text = typeof raw === "string" ? raw : "";
  if (field.kind !== "radio-cards") return text;
  const valid = field.options.some((o) => o.value === text);
  return valid ? text : (field.options[0]?.value ?? "");
}

export function createInitialHostModalValues(
  spec: HostModalSpec,
): Record<string, FieldValue> {
  const { footerToggle, initialValues = {} } = spec;
  const values: Record<string, FieldValue> = {};
  for (const field of spec.fields) {
    values[field.id] = resolveInitialValue(field, initialValues[field.id]);
  }
  if (footerToggle) {
    values[footerToggle.id] = initialValues[footerToggle.id] === true;
  }
  return values;
}
