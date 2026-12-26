import type {
  Attachment,
  DockActionConfig,
  SettingsFieldConfig,
  SettingsSectionConfig,
  SettingsSelectOption,
  OverlayConfig,
  OverlayOutlineConfig,
  OverlayOutlinePage,
  OverlayRevisionEntry,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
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
  readOptionalList,
  readOptionalTrimmed,
  readRawString,
  parseJsonRecord,
  readBool,
  readOptionalString,
  readPositiveInt,
  readString,
  readStringArray,
} from "./lib/decode.ts";
import type { HighlightColorTokens } from "@ryansaxe/pair-protocol/user-theme";
import { parseOverlayPrefsFromConfigPayload } from "./state/overlayPrefs.ts";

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
function wrapVoidFn(raw: unknown): ((...args: unknown[]) => void) | undefined {
  if (typeof raw !== "function") return undefined;
  return (...args) => {
    Reflect.apply(raw, undefined, args);
  };
}

function readNamed(raw: unknown, labelKey = "label") {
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

export interface HostStatusMessage {
  key?: string;
  kind?: "state" | "activity" | "event";
  tone?: "neutral" | "accent" | "ok" | "warn" | "danger";
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  bypassSuppress?: boolean;
}

const VALID_ICONS = new Set<DockActionConfig["icon"]>([
  "sidebar",
  "menu",
  "home",
  "layers",
  "custom",
]);
const VALID_ACTION_TONES = new Set<"neutral" | "accent" | "danger">([
  "neutral",
  "accent",
  "danger",
]);
const VALID_STATUS_KINDS = new Set<NonNullable<HostStatusMessage["kind"]>>([
  "state",
  "activity",
  "event",
]);
const VALID_STATUS_TONES = new Set<NonNullable<HostStatusMessage["tone"]>>([
  "neutral",
  "accent",
  "ok",
  "warn",
  "danger",
]);
const VALID_POSITIONS = new Set<"start" | "end">(["start", "end"]);

export function parseSafeActionHref(raw: unknown): string | undefined {
  const href = readOptionalTrimmed(raw);
  const isSafe = href && (/^\/(?!\/)/.test(href) || /^https?:\/\//i.test(href));
  return isSafe ? href : undefined;
}

export function normalizeDockBadge(raw: unknown): string | number | undefined {
  if (typeof raw !== "number") return readOptionalTrimmed(raw);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : undefined;
}

export function parseDockActionConfig(raw: unknown): DockActionConfig | null {
  const named = readNamed(raw);
  if (!named) return null;
  const { rec, id, label } = named;
  return {
    id,
    label,
    icon: readEnum(rec.icon, VALID_ICONS) ?? "custom",
    svgPath: readRawString(rec.svgPath),
    position: readEnum(rec.position, VALID_POSITIONS),
    active: rec.active === true,
    eventName: readRawString(rec.eventName),
    href: parseSafeActionHref(rec.href),
    shortcut: readOptionalTrimmed(rec.shortcut),
    priority: readOptionalFiniteNumber(rec.priority),
    badge: normalizeDockBadge(rec.badge),
  };
}

function parseSelectOption(raw: unknown): SettingsSelectOption | null {
  const rec = toRecord(raw);
  const value = readRawString(rec?.value);
  const label = readTrimmedString(rec?.label);
  return value && label ? { value, label } : null;
}

function parseSelect(rec: Record<string, unknown>) {
  const options = readList(rec.options, parseSelectOption);
  const value = readRawString(rec.value) || options[0]?.value;
  return value && options.length > 0 ? { value, options } : null;
}

function parseSettingsField(raw: unknown): SettingsFieldConfig | null {
  const named = readNamed(raw);
  if (!named) return null;
  const { rec, id, label } = named;
  const info = { id, label, description: readRawString(rec.description) };
  const base = { ...info, disabled: rec.disabled === true };
  switch (rec.kind) {
    case "toggle":
      return { ...base, kind: "toggle", value: rec.value === true };
    case "select": {
      const select = parseSelect(rec);
      return select && { ...base, kind: "select", ...select };
    }
    case "action": {
      const actionLabel = readTrimmedString(rec.actionLabel);
      const tone = readEnum(rec.tone, VALID_ACTION_TONES);
      return actionLabel
        ? { ...base, kind: "action", actionLabel, tone }
        : null;
    }
    case "info":
      return { ...info, kind: "info", value: readRawString(rec.value) ?? "" };
    default:
      return null;
  }
}

export function parseSettingsSection(
  raw: unknown,
): SettingsSectionConfig | null {
  const named = readNamed(raw);
  if (!named || !Array.isArray(named.rec.fields)) return null;
  const { rec, id, label } = named;
  return {
    id,
    label,
    icon: readOptionalTrimmed(rec.icon),
    description: readOptionalTrimmed(rec.description),
    fields: readList(rec.fields, parseSettingsField),
    eventName: readOptionalTrimmed(rec.eventName),
  };
}

const parseSettingsSections = (
  raw: unknown,
): SettingsSectionConfig[] | undefined =>
  readOptionalList(raw, parseSettingsSection);

export function parseHostStatusMessage(raw: unknown): HostStatusMessage | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const key = readRawString(rec.key);
  const text = readTrimmedString(rec.text);
  if (rec.clear === true || !text) return key ? { key, text: "" } : null;
  return {
    key,
    kind: readEnum(rec.kind, VALID_STATUS_KINDS),
    tone: readEnum(rec.tone, VALID_STATUS_TONES),
    text,
    actionLabel: readRawString(rec.actionLabel),
    onAction: wrapVoidFn(rec.onAction),
    bypassSuppress: rec.bypassSuppress === true,
  };
}

const VALID_LIVENESS = new Set<"live" | "offline" | "archived">([
  "live",
  "offline",
  "archived",
]);

const VALID_EDGES = new Set<"left" | "right" | "top" | "bottom">([
  "left",
  "right",
  "top",
  "bottom",
]);

const VALID_OUTLINE_KINDS = new Set<"artifact" | "collection">([
  "artifact",
  "collection",
]);

function parseHighlightColors(raw: unknown): HighlightColorTokens | undefined {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  const colors: HighlightColorTokens = {
    lightAccent: readOptionalString(rec, "lightAccent"),
    darkAccent: readOptionalString(rec, "darkAccent"),
    lightNote: readOptionalString(rec, "lightNote"),
    darkNote: readOptionalString(rec, "darkNote"),
  };
  return Object.values(colors).some(Boolean) ? colors : undefined;
}

function parseSendIntentOption(raw: unknown): SendIntentOption | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readOptionalString(rec, "id");
  const label = readOptionalString(rec, "label");
  if (!id || !label) return null;
  return {
    id,
    label,
    description: readString(rec, "description") ?? "",
    isDefault: rec.isDefault === true,
  };
}

function parseRevisionEntry(raw: unknown): OverlayRevisionEntry | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const revision = readPositiveInt(rec.revision);
  const createdAt = readString(rec, "createdAt");
  const href = readOptionalString(rec, "href");
  if (revision === null || createdAt === null || !href) return null;
  return {
    revision,
    createdAt,
    href,
    summary: readOptionalString(rec, "summary"),
    round: readOptionalPositiveInt(rec.round),
    current: rec.current === true,
  };
}

function parseOutlinePage(raw: unknown): OverlayOutlinePage | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readOptionalString(rec, "id");
  const title = readString(rec, "title");
  const href = readOptionalString(rec, "href");
  const latestRevision = readPositiveInt(rec.latestRevision);
  const currentRevision = readPositiveInt(rec.currentRevision);
  if (
    !id ||
    title === null ||
    !href ||
    latestRevision === null ||
    currentRevision === null
  ) {
    return null;
  }
  return {
    id,
    title,
    href,
    latestRevision,
    currentRevision,
    revisions: readList(rec.revisions, parseRevisionEntry),
    current: rec.current === true,
  };
}

function parseOutlineConfig(raw: unknown): OverlayOutlineConfig | undefined {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  const kind = readEnum(rec.kind, VALID_OUTLINE_KINDS);
  const id = readOptionalString(rec, "id");
  const title = readString(rec, "title");
  const latestHref = readOptionalString(rec, "latestHref");
  const currentRevision = readPositiveInt(rec.currentRevision);
  const latestRevision = readPositiveInt(rec.latestRevision);
  if (
    !kind ||
    !id ||
    title === null ||
    !latestHref ||
    currentRevision === null ||
    latestRevision === null
  ) {
    return undefined;
  }
  const pages = readList(rec.pages, parseOutlinePage);
  if (pages.length === 0) return undefined;
  return {
    kind,
    id,
    title,
    currentRevision,
    latestRevision,
    latestHref,
    pages,
  };
}

export function parseOverlayConfig(raw: string): OverlayConfig | null {
  const rec = parseJsonRecord(raw);
  if (!rec) return null;
  const artifactId = readOptionalString(rec, "artifactId");
  const apiBase = readOptionalString(rec, "apiBase");
  if (!artifactId || !apiBase) return null;
  const frameEdges = readOptionalList(
    rec.frameEdges,
    (v) => readEnum(v, VALID_EDGES) ?? null,
  );
  return {
    artifactId,
    apiBase,
    title: readString(rec, "title") ?? "",
    revision: typeof rec.revision === "number" ? rec.revision : 1,
    hasPrevious: rec.hasPrevious === true,
    themeCss: readOptionalString(rec, "themeCss"),
    highlightColors: parseHighlightColors(rec.highlightColors),
    proxyOrigin: readOptionalString(rec, "proxyOrigin"),
    ignoreSelectors: readStringArray(rec.ignoreSelectors),
    dockActions: readOptionalList(rec.dockActions, parseDockActionConfig),
    settingsSections: parseSettingsSections(rec.settingsSections),
    sendIntents: readOptionalList(rec.sendIntents, parseSendIntentOption),
    liveness: readEnum(rec.liveness, VALID_LIVENESS),
    handoffPrompt: readOptionalString(rec, "handoffPrompt"),
    namespace: readOptionalString(rec, "namespace"),
    scopeLabel: readOptionalString(rec, "scopeLabel"),
    revisionLabel: readOptionalString(rec, "revisionLabel"),
    hubBase: readOptionalString(rec, "hubBase"),
    revisionHrefTemplate: readOptionalString(rec, "revisionHrefTemplate"),
    hideRevisionFooter: readBool(rec, "hideRevisionFooter"),
    readOnlyNotes: readBool(rec, "readOnlyNotes"),
    sendDisabledReason: readOptionalString(rec, "sendDisabledReason"),
    scopeCommentsByRevision: readBool(rec, "scopeCommentsByRevision"),
    suppressStatusPill: readBool(rec, "suppressStatusPill"),
    hostOwnsNavigation: readBool(rec, "hostOwnsNavigation"),
    frameSelector: readOptionalString(rec, "frameSelector"),
    frameEdges,
    outline: parseOutlineConfig(rec.outline),
    overlayPrefs:
      parseOverlayPrefsFromConfigPayload({ overlay: rec.overlayPrefs }) ??
      undefined,
  };
}
