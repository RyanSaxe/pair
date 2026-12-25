/** Validates dock actions, Settings sections, and status sent by a host page. */
import type {
  DockActionConfig,
  SettingsFieldConfig,
  SettingsSectionConfig,
  SettingsSelectOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { readNamed, wrapVoidFn } from "./hostModalSpec.ts";
import {
  readEnum,
  readList,
  readOptionalFiniteNumber,
  readOptionalList,
  readOptionalTrimmed,
  readRawString,
  readTrimmedString,
  toRecord,
} from "./lib/decode.ts";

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

export const parseSettingsSections = (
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
