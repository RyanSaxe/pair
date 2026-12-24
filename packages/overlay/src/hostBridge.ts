/**
 * Generic host-extensible overlay bridge (`window.__PAIR_OVERLAY_API__` +
 * `pair-overlay:*` CustomEvents): dock actions, Settings modal tabs, host
 * status messages, unified HostModal specs, and `useDockActionsState`.
 */
import { useCallback, useState, useSyncExternalStore } from "react";
import type {
  Attachment,
  DockActionConfig,
  SettingsFieldConfig,
  SettingsSectionConfig,
  SettingsSelectOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  readEnum,
  readFiniteOr,
  readFirstString,
  readList,
  readNonEmptyValue,
  readOptionalFiniteNumber,
  readOptionalList,
  readOptionalPositiveInt,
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
export type HostModalAttachment = Attachment & { readonly url?: string };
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
  readonly values: Readonly<Record<string, string | boolean>>;
  readonly attachments: readonly HostModalAttachment[];
}
export interface HostModalSpec {
  readonly id: string;
  readonly title: string;
  readonly fields: readonly HostModalField[];
  readonly footerToggle?: { readonly id: string; readonly label: string };
  readonly actions: readonly HostModalAction[];
  readonly initialValues?: Readonly<Record<string, string | boolean>>;
  readonly initialAttachments?: readonly Attachment[];
  readonly restoreSelector?: string;
  readonly onDraftChange?: (state: HostModalState) => void;
  readonly onSubmit?: (
    actionId: string,
    state: HostModalState,
  ) =>
    | Promise<{
        readonly close?: boolean;
        readonly error?: string | null;
      } | void>
    | { readonly close?: boolean; readonly error?: string | null }
    | void;
  readonly onClose?: () => void;
}
type HostModalCommand =
  | { readonly kind: "open"; readonly spec: HostModalSpec }
  | { readonly kind: "close"; readonly id?: string };

interface DockActionSnapshot {
  readonly actions: readonly DockActionConfig[];
  readonly settingsSections: readonly SettingsSectionConfig[];
  readonly dockHidden: boolean;
  readonly hostStatus: HostStatusMessage | null;
}
export interface DockActionRegistry {
  readonly registerDockAction: (
    action: DockActionConfig,
    onClick?: (id: string) => void,
  ) => void;
  readonly setDockActionActive: (id: string, active: boolean) => void;
  readonly setDockActionBadge: (
    id: string,
    badge: string | number | null | undefined,
  ) => void;
  readonly setDockHidden: (hidden: boolean) => void;
  readonly pushStatus: (msg: HostStatusMessage | null) => void;
  readonly registerSettingsSection: (
    section: SettingsSectionConfig,
    onChange?: (fieldId: string, value: unknown) => void,
  ) => void;
  readonly openModal: (spec: HostModalSpec) => void;
  readonly closeModal: (id?: string) => void;
  getSnapshot(): DockActionSnapshot;
  subscribe(listener: () => void): () => void;
  triggerAction(action: DockActionConfig): void;
  triggerSettingChange(
    section: SettingsSectionConfig,
    fieldId: string,
    value: unknown,
  ): void;
  subscribeModalCommands(listener: (cmd: HostModalCommand) => void): () => void;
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
const VALID_ATT_KINDS = new Set<Attachment["kind"]>([
  "image",
  "drawing",
  "file",
]);

function wrapVoidFn(raw: unknown): ((...args: unknown[]) => void) | undefined {
  return typeof raw === "function"
    ? (...args: unknown[]): void => {
        Reflect.apply(raw, undefined, args);
      }
    : undefined;
}

function readNamed(raw: unknown, labelKey = "label") {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readTrimmedString(rec.id);
  const label = readTrimmedString(rec[labelKey]);
  return id && label ? { rec, id, label } : null;
}

function parseSafeActionHref(raw: unknown): string | undefined {
  const v = readOptionalTrimmed(raw);
  if (!v) return undefined;
  return (v.startsWith("/") && !v.startsWith("//")) || /^https?:\/\//i.test(v)
    ? v
    : undefined;
}

function normalizeDockBadge(raw: unknown): string | number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : undefined;
  }
  return readOptionalTrimmed(raw);
}

export function parseDockActionConfig(raw: unknown): DockActionConfig | null {
  const named = readNamed(raw);
  if (!named) return null;
  const { rec, id, label } = named;
  const out: DockActionConfig = {
    id,
    label,
    icon: readEnum(rec.icon, VALID_ICONS) ?? "custom",
    svgPath: readRawString(rec.svgPath),
    position: readEnum(rec.position, VALID_POSITIONS),
    active: rec.active === true,
    eventName: readRawString(rec.eventName),
  };
  const href = parseSafeActionHref(rec.href);
  const shortcut = readOptionalTrimmed(rec.shortcut);
  const priority = readOptionalFiniteNumber(rec.priority);
  const badge = normalizeDockBadge(rec.badge);
  if (href) out.href = href;
  if (shortcut) out.shortcut = shortcut;
  if (priority !== undefined) out.priority = priority;
  if (badge !== undefined) out.badge = badge;
  return out;
}

function parseSelectOption(raw: unknown): SettingsSelectOption | null {
  const rec = toRecord(raw);
  const value = rec ? readRawString(rec.value) : undefined;
  const label = rec ? readTrimmedString(rec.label) : "";
  return value && label ? { value, label } : null;
}

function parseSelectField(
  base: { id: string; label: string; description?: string; disabled?: boolean },
  rec: Record<string, unknown>,
): SettingsFieldConfig | null {
  const options = readList(rec.options, parseSelectOption);
  if (options.length === 0) return null;
  return {
    ...base,
    kind: "select",
    value: readRawString(rec.value) || (options[0]?.value ?? ""),
    options,
  };
}

function parseSettingsFieldByKind(
  base: { id: string; label: string; description?: string; disabled?: boolean },
  rec: Record<string, unknown>,
): SettingsFieldConfig | null {
  if (rec.kind === "toggle") {
    return { ...base, kind: "toggle", value: rec.value === true };
  }
  if (rec.kind === "select") return parseSelectField(base, rec);
  if (rec.kind === "action") {
    const actionLabel = readTrimmedString(rec.actionLabel);
    if (!actionLabel) return null;
    const tone = readEnum(rec.tone, VALID_ACTION_TONES);
    return { ...base, kind: "action", actionLabel, ...(tone ? { tone } : {}) };
  }
  if (rec.kind === "info") {
    const { disabled: _d, ...infoBase } = base;
    return { ...infoBase, kind: "info", value: readRawString(rec.value) ?? "" };
  }
  return null;
}

function parseSettingsField(raw: unknown): SettingsFieldConfig | null {
  const named = readNamed(raw);
  if (!named) return null;
  const { rec, id, label } = named;
  const description = readRawString(rec.description);
  return parseSettingsFieldByKind(
    {
      id,
      label,
      ...(description ? { description } : {}),
      ...(rec.disabled === true ? { disabled: true } : {}),
    },
    rec,
  );
}

function parseSettingsSection(raw: unknown): SettingsSectionConfig | null {
  const named = readNamed(raw);
  if (!named || !Array.isArray(named.rec.fields)) return null;
  const { rec, id, label } = named;
  const icon = readOptionalTrimmed(rec.icon);
  const description = readOptionalTrimmed(rec.description);
  const eventName = readOptionalTrimmed(rec.eventName);
  return {
    id,
    label,
    ...(icon ? { icon } : {}),
    ...(description ? { description } : {}),
    fields: readList(rec.fields, parseSettingsField),
    ...(eventName ? { eventName } : {}),
  };
}

export function parseSettingsSections(
  raw: unknown,
): SettingsSectionConfig[] | undefined {
  return readOptionalList(raw, parseSettingsSection);
}

function parseHostStatusMessage(raw: unknown): HostStatusMessage | null {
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
    ...(rec.bypassSuppress === true ? { bypassSuppress: true } : {}),
  };
}

function parseComposerModalField(
  rec: Record<string, unknown>,
  id: string,
  label: string,
): HostModalComposerField {
  const placeholder = readNonEmptyValue(rec.placeholder);
  const maxLength = readOptionalPositiveInt(rec.maxLength);
  const counterThreshold = readOptionalPositiveInt(rec.counterThreshold);
  const accept = readNonEmptyValue(rec.accept);
  const maxAttachments = readOptionalPositiveInt(rec.maxAttachments);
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
  const named = readNamed(raw);
  if (!named) return null;
  const { rec, id, label } = named;
  if (rec.kind === "text") {
    const placeholder = readNonEmptyValue(rec.placeholder);
    const maxLength = readOptionalPositiveInt(rec.maxLength);
    return {
      kind: "text",
      id,
      label,
      ...(placeholder ? { placeholder } : {}),
      ...(maxLength === undefined ? {} : { maxLength }),
      ...(rec.required === true ? { required: true } : {}),
    };
  }
  if (rec.kind === "composer") return parseComposerModalField(rec, id, label);
  if (rec.kind === "radio-cards") {
    const options = readList(rec.options, (item) => {
      const r = toRecord(item);
      const value = r ? readTrimmedString(r.value) : "";
      const title = r ? readTrimmedString(r.title) : "";
      if (!r || !value || !title) return null;
      const description = readNonEmptyValue(r.description);
      return { value, title, ...(description ? { description } : {}) };
    });
    return options.length > 0
      ? { kind: "radio-cards", id, label, options }
      : null;
  }
  return null;
}

function parseInitialAttachment(raw: unknown): Attachment | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readTrimmedString(rec.id);
  const filePath = readFirstString(rec, ["filePath", "url"]);
  if (!id || !filePath) return null;
  const out: Attachment = {
    id,
    kind: readEnum(rec.kind, VALID_ATT_KINDS) ?? "image",
    mimeType: readFirstString(rec, ["mimeType"], "image/png"),
    fileName: readFirstString(rec, ["fileName", "name"], "attachment"),
    filePath,
    width: readFiniteOr(rec.width, 0),
    height: readFiniteOr(rec.height, 0),
  };
  const bytes = readOptionalFiniteNumber(rec.bytes);
  if (bytes !== undefined) out.bytes = bytes;
  if (rec.scene !== undefined) out.scene = rec.scene;
  return out;
}

function parseSubmitResult(raw: unknown) {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  const out: { close?: boolean; error?: string | null } = {};
  if (typeof rec.close === "boolean") out.close = rec.close;
  if (typeof rec.error === "string" || rec.error === null) {
    out.error = rec.error;
  }
  return out;
}

function parseModalCallbacks(rec: Record<string, unknown>) {
  const toggle = readNamed(rec.footerToggle);
  const restoreSelector = readNonEmptyValue(rec.restoreSelector);
  const onDraftChange = wrapVoidFn(rec.onDraftChange);
  const onClose = wrapVoidFn(rec.onClose);
  const rawSubmit = rec.onSubmit;
  return {
    ...(toggle ? { footerToggle: { id: toggle.id, label: toggle.label } } : {}),
    ...(restoreSelector ? { restoreSelector } : {}),
    ...(onDraftChange ? { onDraftChange } : {}),
    ...(onClose ? { onClose } : {}),
    ...(typeof rawSubmit === "function"
      ? {
          onSubmit: async (actionId: string, state: HostModalState) =>
            parseSubmitResult(
              await Reflect.apply(rawSubmit, undefined, [actionId, state]),
            ),
        }
      : {}),
  };
}

function parseHostModalSpec(raw: unknown): HostModalSpec | null {
  const named = readNamed(raw, "title");
  if (!named || !Array.isArray(named.rec.fields)) return null;
  const { rec, id, label: title } = named;
  const fields = readList(rec.fields, parseHostModalField);
  const actions = readList(rec.actions, (item) => {
    const n = readNamed(item);
    return n
      ? {
          id: n.id,
          label: n.label,
          ...(n.rec.primary === true ? { primary: true } : {}),
          ...(n.rec.submit === true ? { submit: true } : {}),
        }
      : null;
  });
  if (fields.length === 0 || actions.length === 0) return null;
  const initialValues: Record<string, string | boolean> = {};
  const initRec = toRecord(rec.initialValues);
  if (initRec) {
    for (const [k, v] of Object.entries(initRec)) {
      if (typeof v === "string" || typeof v === "boolean") initialValues[k] = v;
    }
  }
  return {
    id,
    title,
    fields,
    actions,
    initialValues,
    initialAttachments: readList(
      rec.initialAttachments,
      parseInitialAttachment,
    ),
    ...parseModalCallbacks(rec),
  };
}

function resolveInitialFieldValue(
  field: HostModalField,
  raw: string | boolean | undefined,
): string {
  if (field.kind !== "radio-cards") return typeof raw === "string" ? raw : "";
  const valid =
    typeof raw === "string" && field.options.some((o) => o.value === raw);
  return valid ? raw : (field.options[0]?.value ?? "");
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

function upsertById<T extends { readonly id: string }>(
  list: readonly T[],
  item: T,
): T[] {
  const idx = list.findIndex((x) => x.id === item.id);
  return idx >= 0
    ? list.map((x, i) => (i === idx ? item : x))
    : [...list, item];
}

function applyOptimisticFieldValue(
  fields: readonly SettingsFieldConfig[],
  fieldId: string,
  value: unknown,
): readonly SettingsFieldConfig[] {
  let changed = false;
  const next: SettingsFieldConfig[] = [];
  for (const f of fields) {
    if (f.id === fieldId && f.kind === "toggle" && typeof value === "boolean") {
      changed = true;
      next.push({ ...f, value });
    } else if (
      f.id === fieldId &&
      f.kind === "select" &&
      typeof value === "string"
    ) {
      changed = true;
      next.push({ ...f, value });
    } else {
      next.push(f);
    }
  }
  return changed ? next : fields;
}

export function createDockActionRegistry(
  initial?: readonly DockActionConfig[],
  initialSettings?: readonly SettingsSectionConfig[],
): DockActionRegistry {
  let actions: DockActionConfig[] = initial ? [...initial] : [];
  let settingsSections: SettingsSectionConfig[] = initialSettings
    ? initialSettings.map((s) => ({ ...s, fields: [...s.fields] }))
    : [];
  let dockHidden = false;
  let hostStatus: HostStatusMessage | null = null;
  let snapshot: DockActionSnapshot = {
    actions,
    settingsSections,
    dockHidden,
    hostStatus,
  };
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  const callbacks = new Map<string, (id: string) => void>();
  const settingCallbacks = new Map<
    string,
    (fieldId: string, value: unknown) => void
  >();
  const listeners = new Set<() => void>();
  const modalListeners = new Set<(cmd: HostModalCommand) => void>();

  const emit = (): void => {
    snapshot = { actions, settingsSections, dockHidden, hostStatus };
    for (const l of listeners) l();
  };
  const clearTimer = (): void => {
    if (statusTimer !== null) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
  };
  const clearStatusIfMatch = (key: string | undefined): void => {
    if (hostStatus === null || (key && hostStatus.key !== key)) return;
    clearTimer();
    hostStatus = null;
    emit();
  };
  const patchAction = (
    id: string,
    update: (item: DockActionConfig) => DockActionConfig | null,
  ): void => {
    let changed = false;
    const next: DockActionConfig[] = [];
    for (const item of actions) {
      const updated = item.id === id ? update(item) : null;
      if (updated) {
        changed = true;
        next.push(updated);
      } else {
        next.push(item);
      }
    }
    if (changed) {
      actions = next;
      emit();
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    registerDockAction(action, onClick) {
      actions = upsertById(actions, { ...action });
      if (onClick) callbacks.set(action.id, onClick);
      emit();
    },
    setDockActionActive(id, active) {
      patchAction(id, (it) =>
        it.active === active ? null : { ...it, active },
      );
    },
    setDockActionBadge(id, rawBadge) {
      const badge = normalizeDockBadge(rawBadge);
      patchAction(id, (it) => {
        if (it.badge === badge) return null;
        if (badge !== undefined) return { ...it, badge };
        const copy = { ...it };
        delete copy.badge;
        return copy;
      });
    },
    setDockHidden(hidden) {
      if (dockHidden !== hidden) {
        dockHidden = hidden;
        emit();
      }
    },
    pushStatus(msg) {
      const text = msg?.text.trim() ?? "";
      if (!msg || !text) {
        clearStatusIfMatch(msg?.key);
        return;
      }
      clearTimer();
      const next: HostStatusMessage = { ...msg, text };
      hostStatus = next;
      emit();
      if ((next.kind ?? "event") === "event") {
        statusTimer = setTimeout(() => {
          statusTimer = null;
          if (hostStatus === next) {
            hostStatus = null;
            emit();
          }
        }, 3500);
      }
    },
    triggerAction(action) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent(action.eventName ?? "pair-overlay:action", {
            detail: { id: action.id },
          }),
        );
      }
      callbacks.get(action.id)?.(action.id);
      const safeHref = parseSafeActionHref(action.href);
      if (safeHref && typeof window !== "undefined") {
        window.location.assign(safeHref);
      }
    },
    registerSettingsSection(section, onChange) {
      settingsSections = upsertById(settingsSections, {
        ...section,
        fields: [...section.fields],
      });
      if (onChange) settingCallbacks.set(section.id, onChange);
      emit();
    },
    triggerSettingChange(section, fieldId, value) {
      let updated = false;
      const nextSections: SettingsSectionConfig[] = [];
      for (const item of settingsSections) {
        const nextFields =
          item.id === section.id
            ? applyOptimisticFieldValue(item.fields, fieldId, value)
            : item.fields;
        if (nextFields === item.fields) {
          nextSections.push(item);
        } else {
          updated = true;
          nextSections.push({ ...item, fields: nextFields });
        }
      }
      if (updated) {
        settingsSections = nextSections;
        emit();
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent(section.eventName ?? "pair-overlay:setting-change", {
            detail: { sectionId: section.id, fieldId, value },
          }),
        );
      }
      settingCallbacks.get(section.id)?.(fieldId, value);
    },
    openModal(spec) {
      const parsed = parseHostModalSpec(spec);
      if (parsed) {
        for (const l of modalListeners) l({ kind: "open", spec: parsed });
      }
    },
    closeModal(id) {
      const cmd: HostModalCommand = { kind: "close", ...(id ? { id } : {}) };
      for (const l of modalListeners) l(cmd);
    },
    subscribeModalCommands(listener) {
      modalListeners.add(listener);
      return (): void => {
        modalListeners.delete(listener);
      };
    },
  };
}

export function installOverlayApi(registry: DockActionRegistry): () => void {
  Object.defineProperty(window, "__PAIR_OVERLAY_API__", {
    value: {
      registerDockAction: registry.registerDockAction,
      setDockActionActive: registry.setDockActionActive,
      setDockActionBadge: registry.setDockActionBadge,
      setDockHidden: registry.setDockHidden,
      pushStatus: registry.pushStatus,
      registerSettingsSection: registry.registerSettingsSection,
      openModal: registry.openModal,
      closeModal: registry.closeModal,
    },
    configurable: true,
    writable: true,
  });
  window.dispatchEvent(new CustomEvent("pair-overlay:ready"));
  const handlers: Readonly<Record<string, (detail: unknown) => void>> = {
    "pair-overlay:set-dock-action": (detail) => {
      const rec = toRecord(detail);
      if (!rec) return;
      const parsed = parseDockActionConfig(rec.action ?? rec);
      if (parsed && typeof rec.label === "string") {
        registry.registerDockAction(parsed);
        return;
      }
      const id = typeof rec.id === "string" ? rec.id : "";
      if (!id) return;
      if (typeof rec.active === "boolean") {
        registry.setDockActionActive(id, rec.active);
      }
      if ("badge" in rec) {
        registry.setDockActionBadge(id, normalizeDockBadge(rec.badge));
      }
    },
    "pair-overlay:set-dock-hidden": (detail) => {
      const rec = toRecord(detail);
      if (rec && typeof rec.hidden === "boolean") {
        registry.setDockHidden(rec.hidden);
      }
    },
    "pair-overlay:push-status": (detail) =>
      registry.pushStatus(
        detail === null || detail === undefined
          ? null
          : parseHostStatusMessage(detail),
      ),
    "pair-overlay:register-settings-section": (detail) => {
      const parsed = parseSettingsSection(detail);
      if (parsed) registry.registerSettingsSection(parsed);
    },
    "pair-overlay:open-modal": (detail) => {
      const parsed = parseHostModalSpec(detail);
      if (parsed) registry.openModal(parsed);
    },
    "pair-overlay:close-modal": (detail) => {
      const rec = toRecord(detail);
      registry.closeModal(rec ? readOptionalTrimmed(rec.id) : undefined);
    },
  };
  const bound = Object.entries(handlers).map(([name, fn]) => {
    const listener = (ev: Event): void => {
      if (ev instanceof CustomEvent) fn(ev.detail);
    };
    window.addEventListener(name, listener);
    return [name, listener] as const;
  });
  return (): void => {
    for (const [name, listener] of bound) {
      window.removeEventListener(name, listener);
    }
  };
}

const EMPTY_SNAP: DockActionSnapshot = {
  actions: [],
  settingsSections: [],
  dockHidden: false,
  hostStatus: null,
};
const NOOP_UNSUB = (): (() => void) => () => {};

export function useDockActionsState(
  configActions: readonly DockActionConfig[] | undefined,
  configSettings: readonly SettingsSectionConfig[] | undefined,
  externalRegistry?: DockActionRegistry,
) {
  const [fallback] = useState(() =>
    externalRegistry
      ? null
      : createDockActionRegistry(configActions, configSettings),
  );
  const registry = externalRegistry ?? fallback;
  const subscribe = useCallback(
    (onChange: () => void) =>
      registry ? registry.subscribe(onChange) : NOOP_UNSUB(),
    [registry],
  );
  const getSnapshot = useCallback(
    () => (registry ? registry.getSnapshot() : EMPTY_SNAP),
    [registry],
  );
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const trigger = useCallback(
    (action: DockActionConfig) => registry?.triggerAction(action),
    [registry],
  );
  const triggerSettingChange = useCallback(
    (section: SettingsSectionConfig, fieldId: string, value: unknown) =>
      registry?.triggerSettingChange(section, fieldId, value),
    [registry],
  );
  return { ...snap, trigger, triggerSettingChange };
}
